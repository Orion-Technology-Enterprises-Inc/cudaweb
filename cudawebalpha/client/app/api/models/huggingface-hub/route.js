import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Search Hugging Face Hub for models
 * Supports filtering by size, task, and other criteria
 * Uses Hugging Face REST API
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const query = searchParams.get('query') || '';
    const task = searchParams.get('task') || 'text-generation'; // Default to text-generation for training
    const limit = parseInt(searchParams.get('limit') || '20');
    const minSize = searchParams.get('minSize'); // e.g., "2B"
    const maxSize = searchParams.get('maxSize'); // e.g., "5B"
    const sort = searchParams.get('sort') || 'downloads'; // downloads, likes, updated
    // 'text' | 'vision' | 'all'. Absent keeps everything, which is what a
    // plain search should do.
    const modality = (searchParams.get('modality') || 'all').toLowerCase();

    // Build API URL
    const apiUrl = new URL('https://huggingface.co/api/models');
    apiUrl.searchParams.set('search', query);
    apiUrl.searchParams.set('task', task);
    apiUrl.searchParams.set('library', 'transformers');
    apiUrl.searchParams.set('sort', sort);
    apiUrl.searchParams.set('limit', (limit * 2).toString()); // Get more to filter by size

    // Search models using Hugging Face REST API
    let models = [];
    try {
      const response = await fetch(apiUrl.toString());
      if (!response.ok) {
        throw new Error(`HF API returned ${response.status}`);
      }

      const modelList = await response.json();

      for (const model of modelList) {
        // Extract model size from name or config
        const modelSize = extractModelSize(model);
        
        // Filter by size if specified
        if (minSize || maxSize) {
          const sizeInB = parseSizeToB(modelSize);
          const minB = minSize ? parseSizeToB(minSize) : 0;
          const maxB = maxSize ? parseSizeToB(maxSize) : Infinity;
          
          if (sizeInB < minB || sizeInB > maxB) {
            continue;
          }
        }

        // Keep language AND vision-language models.
        //
        // This used to accept only 'causal-lm' or 'text-generation'. Every
        // vision-language model on the Hub is tagged 'image-text-to-text'
        // instead, so all of them were fetched and then silently dropped: a
        // search for "qwen2-vl" returned nothing at all while the Hub was
        // returning Qwen2.5-VL-7B-Instruct as its first hit. The search looked
        // broken when it was the filter below discarding the answer.
        const tags = model.tags || [];
        const pipeline = model.pipeline_tag || '';

        const VISION_TAGS = [
          'image-text-to-text',
          'visual-question-answering',
          'image-to-text',
          'multimodal',
        ];
        const TEXT_TAGS = ['causal-lm', 'text-generation', 'text2text-generation'];

        const isVision =
          VISION_TAGS.includes(pipeline) || tags.some((t) => VISION_TAGS.includes(t));
        const isText =
          TEXT_TAGS.includes(pipeline) || tags.some((t) => TEXT_TAGS.includes(t));

        // Requested modality, when the caller cares. 'all' or absent keeps both.
        const wantsVision = modality === 'vision';
        const wantsText = modality === 'text';
        const matchesModality =
          (!wantsVision && !wantsText) || (wantsVision && isVision) || (wantsText && isText);

        if ((isVision || isText) && matchesModality) {
          models.push({
            id: model.id,
            modelId: model.id,
            modelName: model.id.split('/').pop(),
            fullName: model.id,
            providerId: 'huggingface-hub',
            providerName: 'Hugging Face Hub',
            type: isVision ? 'vision' : 'text',
            // A vision-language model fine-tunes the same way; the trainer
            // routes it through a processor rather than a bare tokenizer.
            trainable: true,
            isVlm: isVision,
            status: 1,
            size: modelSize,
            downloads: model.downloads || 0,
            likes: model.likes || 0,
            tags: tags,
            pipelineTag: pipeline,
            author: model.id.split('/')[0],
            createdAt: model.createdAt,
            updatedAt: model.updatedAt,
            cardData: model.cardData || {},
          });
        }

        if (models.length >= limit) {
          break;
        }
      }
    } catch (error) {
      console.error('Error searching Hugging Face Hub:', error);
      // Return empty results instead of error for better UX
      return NextResponse.json({
        success: true,
        models: [],
        count: 0,
        error: error.message,
      });
    }

    return NextResponse.json({
      success: true,
      models: models,
      count: models.length,
      query: query,
      filters: { task, minSize, maxSize, modality },
    });
  } catch (error) {
    console.error('Failed to search Hugging Face Hub:', error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Failed to search Hugging Face Hub',
        models: [],
      },
      { status: 500 }
    );
  }
}

/**
 * Extract model size from model name or metadata
 * Returns size string like "1B", "3B", "7B", etc.
 */
function extractModelSize(model) {
  // Try to extract from model name (common patterns)
  const name = model.id || '';
  
  // Patterns: "llama-2-7b", "mistral-7b", "phi-2", "qwen-1.8b", etc.
  const sizePatterns = [
    /(\d+\.?\d*)\s*b/i, // "7b", "1.8b", "3.5b"
    /-(\d+\.?\d*)[bm]/i, // "-7b", "-1.8b", "-3.5m"
    /(\d+\.?\d*)[bm]\b/i, // "7b-hf", "1.8b-instruct"
  ];

  for (const pattern of sizePatterns) {
    const match = name.match(pattern);
    if (match) {
      const size = parseFloat(match[1]);
      if (size >= 0.1 && size <= 1000) {
        // Convert to B if in millions
        if (name.toLowerCase().includes('m') && !name.toLowerCase().includes('b')) {
          return `${(size / 1000).toFixed(1)}B`;
        }
        return size >= 1 ? `${Math.round(size)}B` : `${size}B`;
      }
    }
  }

  // Try to get from model card data
  if (model.cardData) {
    const cardData = model.cardData;
    if (cardData.model_size) {
      return cardData.model_size;
    }
    if (cardData.parameters) {
      const params = cardData.parameters;
      if (typeof params === 'string') {
        const match = params.match(/(\d+\.?\d*)\s*b/i);
        if (match) {
          return `${Math.round(parseFloat(match[1]))}B`;
        }
      }
    }
  }

  // Try to get from config if available (would need to fetch model files)
  // For now, return unknown
  return 'Unknown';
}

/**
 * Parse size string to number of billions
 * "1B" -> 1, "3.5B" -> 3.5, "7B" -> 7
 */
function parseSizeToB(sizeStr) {
  if (!sizeStr || sizeStr === 'Unknown') return 0;
  
  const match = sizeStr.toString().match(/(\d+\.?\d*)/);
  if (match) {
    return parseFloat(match[1]);
  }
  
  return 0;
}

