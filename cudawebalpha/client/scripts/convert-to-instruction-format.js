#!/usr/bin/env node
/**
 * Converts keepsafe_club_dataset.json (messages format) to instruction-based format.
 * Input: [{ messages: [{ role: "user", content }, { role: "assistant", content }] }]
 * Output: [{ instruction: "...", output: "..." }]
 */

const fs = require('fs');
const path = require('path');

const INPUT_PATH = process.argv[2] || path.join(process.env.HOME || '', 'Downloads/keepsafe_club_dataset.json');
const OUTPUT_PATH = process.argv[3] || INPUT_PATH.replace(/\.json$/, '_instruction_format.json');

function convertToInstructionFormat(items) {
  return items.map((item) => {
    const messages = item.messages || [];
    const userMsg = messages.find((m) => m.role === 'user');
    const assistantMsg = messages.find((m) => m.role === 'assistant');
    return {
      instruction: (userMsg && userMsg.content) || '',
      output: (assistantMsg && assistantMsg.content) || '',
    };
  }).filter((row) => row.instruction || row.output);
}

function main() {
  const raw = fs.readFileSync(INPUT_PATH, 'utf8');
  const data = JSON.parse(raw);
  const items = Array.isArray(data) ? data : [data];
  const converted = convertToInstructionFormat(items);
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(converted, null, 2), 'utf8');
  console.log(`Converted ${converted.length} items -> ${OUTPUT_PATH}`);
}

main();
