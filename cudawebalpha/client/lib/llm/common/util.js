import { jsonrepair } from 'jsonrepair';

/**
 * Extract a substring that looks like a JSON array or object (first [ or { to last ] or }).
 * Handles LLM output wrapped in single quotes, prefixes, or trailing text.
 */
function extractJsonSubstring(str) {
  const s = typeof str === 'string' ? str : '';
  const startArr = s.indexOf('[');
  const startObj = s.indexOf('{');
  const start = startArr === -1 ? startObj : startObj === -1 ? startArr : Math.min(startArr, startObj);
  if (start === -1) return s;
  const endArr = s.lastIndexOf(']');
  const endObj = s.lastIndexOf('}');
  const end = endArr === -1 ? endObj : endObj === -1 ? endArr : Math.max(endArr, endObj);
  if (end === -1 || end < start) return s;
  return s.slice(start, end + 1);
}

const THINK_START_TAGS = ['<think>', '<thinking>'];
const THINK_END_TAGS = ['</think>', '</thinking>'];

/**
 * Strip think blocks so only the answer part is used for JSON extraction.
 * - If both start and end tags exist: return content before think + content after think (same as extractAnswer).
 * - If start tag exists but no end tag (unclosed): return only content before the think block (thinking-only output → no JSON).
 */
function stripThinkForJson(text) {
  if (typeof text !== 'string') return '';
  let str = text.trim();
  for (let i = 0; i < THINK_START_TAGS.length; i++) {
    const startTag = THINK_START_TAGS[i];
    const endTag = THINK_END_TAGS[i];
    const startIdx = str.indexOf(startTag);
    if (startIdx === -1) continue;
    const endIdx = str.indexOf(endTag, startIdx + startTag.length);
    if (endIdx !== -1) {
      const before = str.slice(0, startIdx).trim();
      const after = str.slice(endIdx + endTag.length).trim();
      return (before + ' ' + after).trim();
    }
    return str.slice(0, startIdx).trim();
  }
  return str;
}

/**
 * If parsed is an object with .questions / .items / .data array, return that array so callers get a consistent array.
 * Otherwise return parsed as-is (array or object).
 */
function normalizeToArray(parsed) {
  if (parsed == null || typeof parsed !== 'object') return parsed;
  if (Array.isArray(parsed)) return parsed;
  const arr = parsed.questions ?? parsed.items ?? parsed.data;
  return Array.isArray(arr) ? arr : parsed;
}

/**
 * True when the LLM output is empty or only a think block (no real content after stripping <think>).
 * Used to retry when the model outputs only <think>...</think> and stops.
 */
export function isOutputEmptyAfterThinkStrip(output) {
  const str = typeof output === 'string' ? output.trim() : '';
  if (str === '') return true;
  return stripThinkForJson(str) === '';
}

export function extractJsonFromLLMOutput(output) {
  // If provider already returned a parsed array/object, use it (e.g. some workers send parsed JSON)
  if (output != null && typeof output === 'object') {
    if (Array.isArray(output)) return output;
    if (typeof output === 'object' && output !== null && !Array.isArray(output)) {
      const arr = output.questions ?? output.items ?? output.data;
      if (Array.isArray(arr)) return arr;
    }
  }
  let str = typeof output === 'string' ? output.trim() : '';
  str = stripThinkForJson(str);
  if (str === '') return undefined;
  try {
    const json = JSON.parse(str);
    return normalizeToArray(json);
  } catch {}
  const jsonStart = str.indexOf('```json');
  const jsonEnd = str.lastIndexOf('```');
  if (jsonStart !== -1 && jsonEnd !== -1) {
    const regex = /```json\s*([\s\S]*?)```/;
    const match = regex.exec(str);
    if (match && match[1]) {
      try {
        return normalizeToArray(JSON.parse(match[1].trim()));
      } catch (error) {
        // fall through to extraction + repair
      }
    }
  }
  const extracted = extractJsonSubstring(str);
  if (extracted.trim() === '') return undefined;
  try {
    return normalizeToArray(JSON.parse(extracted));
  } catch {}
  try {
    return normalizeToArray(JSON.parse(jsonrepair(extracted)));
  } catch {}
  // Fallback: try repairing the full string (handles stray brackets or truncated output)
  try {
    const parsed = JSON.parse(jsonrepair(str));
    return normalizeToArray(parsed);
  } catch (err) {
    // ignore
  }
  console.error('模型未按标准格式输出:', { llmResponseSnippet: str.slice(0, 500) });
  return undefined;
}

export function safeParseJSON(output) {
  let str = typeof output === 'string' ? output.trim() : '';
  str = stripThinkForJson(str);
  if (str === '') return output;
  try {
    const json = JSON.parse(str);
    return json;
  } catch {}
  const jsonStart = str.indexOf('```json');
  const jsonEnd = str.lastIndexOf('```');
  if (jsonStart !== -1 && jsonEnd !== -1) {
    const regex = /```json\s*([\s\S]*?)```/;
    const match = regex.exec(str);
    const jsonString = match && match[1] ? match[1].trim() : '';
    if (jsonString) {
      try {
        return JSON.parse(jsonString);
      } catch (error) {
        try {
          return JSON.parse(jsonrepair(str));
        } catch (err) {
          return output;
        }
      }
    }
  }
  try {
    return JSON.parse(jsonrepair(str));
  } catch (error) {
    return output;
  }
}

export function extractThinkChain(text) {
  const startTags = ['<think>', '<thinking>'];
  const endTags = ['</think>', '</thinking>'];
  let startIndex = -1;
  let endIndex = -1;
  let usedStartTag = '';
  let usedEndTag = '';

  for (let i = 0; i < startTags.length; i++) {
    const currentStartIndex = text.indexOf(startTags[i]);
    if (currentStartIndex !== -1) {
      startIndex = currentStartIndex;
      usedStartTag = startTags[i];
      usedEndTag = endTags[i];
      break;
    }
  }

  if (startIndex === -1) {
    return '';
  }

  endIndex = text.indexOf(usedEndTag, startIndex + usedStartTag.length);

  if (endIndex === -1) {
    return '';
  }

  return text.slice(startIndex + usedStartTag.length, endIndex).trim();
}

export function extractAnswer(text) {
  const startTags = ['<think>', '<thinking>'];
  const endTags = ['</think>', '</thinking>'];
  for (let i = 0; i < startTags.length; i++) {
    const start = startTags[i];
    const end = endTags[i];
    if (text.includes(start) && text.includes(end)) {
      const partsBefore = text.split(start);
      const partsAfter = partsBefore[1].split(end);
      return (partsBefore[0].trim() + ' ' + partsAfter[1].trim()).trim();
    }
  }
  return text;
}

export function removeLeadingNumber(label) {
  const numberPrefixRegex = /^\d+(?:\.\d+)*\s+/;
  return label.replace(numberPrefixRegex, '');
}
