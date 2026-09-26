import LLMClient from '@/lib/llm/core/index';
import { NextResponse } from 'next/server';

/**
 * Clean up JSON artifacts from model responses (streaming version)
 * This progressively cleans the stream as it comes in
 */
function cleanStreamChunk(chunk, buffer = '') {
  // Add chunk to buffer for context
  const fullText = buffer + chunk;
  
  // Check if we're at the start and need to skip JSON opening
  if (buffer.length < 50) { // Only check beginning
    // Skip leading JSON artifacts
    const cleaned = chunk.replace(/^[,\s]*"[^"]*"\s*:\s*"?/, '');
    if (cleaned !== chunk) {
      return { cleaned, skipChunk: cleaned === '' };
    }
  }
  
  // Check if we're at the end and need to clean JSON closing
  const trailingMatch = chunk.match(/["'\s}\]]+$/);
  if (trailingMatch) {
    return { cleaned: chunk.replace(/["'\s}\]]+$/, ''), skipChunk: false };
  }
  
  return { cleaned: chunk, skipChunk: false };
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

    // Call LLM API with streaming - this returns a Response with a stream
    // Pass the request signal for cancellation support
    try {
      const streamResponse = await llmClient.chatStreamAPI(
        formattedMessages.filter(f => f.role !== 'error'),
        { signal: request.signal }
      );

      // The chatStreamAPI already returns a properly formatted streaming Response
      // We just need to add JSON artifact cleaning to the stream
      const reader = streamResponse.body.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let accumulatedText = '';

      const stream = new ReadableStream({
        async start(controller) {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
                break;
              }

              const chunk = decoder.decode(value, { stream: true });
              
              // Clean JSON artifacts from each chunk
              const { cleaned, skipChunk } = cleanStreamChunk(chunk, accumulatedText);
              accumulatedText += chunk;

              // Send cleaned chunk to the client (skip if it was all artifacts)
              if (!skipChunk && cleaned) {
                controller.enqueue(encoder.encode(cleaned));
              }
            }
          } catch (error) {
            console.error('Error processing stream:', error);
            controller.error(error);
          }
        }
      });

      return new NextResponse(stream, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        }
      });
    } catch (error) {
      console.error('Failed to stream LLM response:', String(error));
      return NextResponse.json(
        {
          error: `Failed to call ${model.modelId} model: ${error.message}`
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error('Failed to process streaming chat request:', String(error));
    return NextResponse.json({ error: `Failed to process chat request: ${error.message}` }, { status: 500 });
  }
}

