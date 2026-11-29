import LLMClient from '@/lib/llm/core/index';
import { NextResponse } from 'next/server';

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

      // chatStreamAPI already emits clean, decoded token text. Pass the bytes
      // straight through. A previous "JSON artifact cleaner" stripped
      // /["'\s}\]]+$/ off every chunk - the stream contains no JSON, so it ate
      // the trailing space/newline of most tokens (mashing words together) and
      // truncated legitimate trailing " } ] in code. Same fix as alphaweb
      // b301a7d. Forwarding verbatim also keeps multibyte UTF-8 intact.
      const reader = streamResponse.body.getReader();

      const stream = new ReadableStream({
        async start(controller) {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                controller.close();
                break;
              }
              controller.enqueue(value);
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

