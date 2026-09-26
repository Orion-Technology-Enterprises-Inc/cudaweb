import { NextResponse } from 'next/server';

import pair from '@/lib/pair/pair';

const { localOllamaEngineUrl } = pair.default || pair;

// Disable caching for this API route
export const dynamic = 'force-dynamic';
export const revalidate = 0;

/**
 * POST /api/trained-models/unload
 * Unload (delete) a model from Ollama
 */
export async function POST(request) {
  try {
    const { model_id } = await request.json();

    if (!model_id) {
      return NextResponse.json(
        { success: false, error: 'model_id is required' },
        { status: 400 }
      );
    }

    // The LOCAL Ollama engine, not whatever answers 11434. With NVIDIA PAIR
    // installed 11434 is PAIR's router, which could send this delete to
    // another paired machine that happens to hold a model of the same name.
    const ollamaEndpoint = await localOllamaEngineUrl();
    
    console.log(`[Unload] Attempting to unload model: ${model_id}`);
    
    // Call Ollama API to delete the model
    const deleteUrl = `${ollamaEndpoint}/api/delete`;
    
    const response = await fetch(deleteUrl, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ name: model_id })
    });

    if (response.ok) {
      console.log(`[Unload] Successfully unloaded model: ${model_id}`);
      return NextResponse.json({
        success: true,
        message: `Model "${model_id}" has been unloaded from Ollama`
      });
    } else {
      const errorText = await response.text();
      console.error(`[Unload] Failed to unload model: ${response.status} ${errorText}`);
      
      // Check if model doesn't exist (already unloaded)
      if (response.status === 404 || errorText.includes('not found')) {
        return NextResponse.json({
          success: true,
          message: `Model "${model_id}" was already unloaded`
        });
      }
      
      return NextResponse.json(
        { 
          success: false, 
          error: `Failed to unload model: ${response.status} ${errorText}` 
        },
        { status: response.status }
      );
    }
  } catch (error) {
    console.error('[Unload] Error:', error);
    return NextResponse.json(
      { success: false, error: `Error unloading model: ${error.message}` },
      { status: 500 }
    );
  }
}





