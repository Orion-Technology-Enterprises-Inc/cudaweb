import LLMClient from '@/lib/llm/core/index';
import { NextResponse } from 'next/server';

/**
 * Clean up JSON artifacts from model responses
 * Some fine-tuned models output JSON formatting instead of plain text
 */
function cleanJsonArtifacts(text) {
  if (!text) return text;
  
  let cleaned = text;
  
  // Try to extract text from common JSON patterns
  // Pattern: ", "text": "actual content" } ]
  const textFieldMatch = cleaned.match(/"text"\s*:\s*"([^"]*)"/);
  if (textFieldMatch) {
    return textFieldMatch[1];
  }
  
  // Pattern: { "content": "actual content" }
  const contentFieldMatch = cleaned.match(/"content"\s*:\s*"([^"]*)"/);
  if (contentFieldMatch) {
    return contentFieldMatch[1];
  }
  
  // Pattern: { "message": "actual content" }
  const messageFieldMatch = cleaned.match(/"message"\s*:\s*"([^"]*)"/);
  if (messageFieldMatch) {
    return messageFieldMatch[1];
  }
  
  // Remove leading JSON artifacts like: ", "text": "
  cleaned = cleaned.replace(/^[,\s]*"[^"]*"\s*:\s*"/, '');
  
  // Remove trailing JSON artifacts like: " } ]
  cleaned = cleaned.replace(/"\s*[}\]]+\s*$/, '');
  
  // Remove any remaining stray quotes and brackets at the edges
  cleaned = cleaned.replace(/^["'\s]+/, '').replace(/["'\s}\]]+$/, '');
  
  return cleaned;
}

export async function POST(request) {
  try {
    // Get request body
    const { model, messages } = await request.json();

    // Validate parameters
    if (!model) {
      return NextResponse.json({ error: 'The model parameters cannot be empty' }, { status: 400 });
    }

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: 'The message list cannot be empty' }, { status: 400 });
    }

    // Use custom LLM client
    const llmClient = new LLMClient(model);

    // Format message history
    const formattedMessages = messages.map(msg => {
      // Handle plain text messages
      if (typeof msg.content === 'string') {
        return {
          role: msg.role,
          content: msg.content
        };
      }
      // Handle composite messages with images (for vision models)
      else if (Array.isArray(msg.content)) {
        return {
          role: msg.role,
          content: msg.content
        };
      }
      // Default case
      return {
        role: msg.role,
        content: msg.content
      };
    });

    // Call LLM API with timeout (60 seconds for local models)
    let response = '';
    try {
      const timeoutMs = 60000; // 60 seconds
      const timeoutPromise = new Promise((_, reject) => 
        setTimeout(() => reject(new Error('Request timeout - model took too long to respond')), timeoutMs)
      );
      
      const responsePromise = llmClient.getResponseWithCOT(formattedMessages.filter(f => f.role !== 'error'));
      
      const { answer, cot } = await Promise.race([responsePromise, timeoutPromise]);
      
      // Clean up JSON artifacts from fine-tuned models
      const cleanedAnswer = cleanJsonArtifacts(answer);
      const cleanedCot = cleanJsonArtifacts(cot);
      response = `<think>${cleanedCot}</think>${cleanedAnswer}`;
    } catch (error) {
      console.error('Failed to call LLM API:', String(error));
      return NextResponse.json(
        {
          error: `Failed to call ${model.modelId} model: ${error.message}`
        },
        { status: 500 }
      );
    }

    return NextResponse.json({ response });
  } catch (error) {
    console.error('Failed to process chat request:', String(error));
    return NextResponse.json({ error: `Failed to process chat request: ${error.message}` }, { status: 500 });
  }
}

