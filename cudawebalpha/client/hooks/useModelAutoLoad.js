'use client';

import {
  loadedLocalModelsAtom,
  loadedOllamaModelsAtom,
  modelConfigListAtom,
  modelLoadingStatesAtom
} from '@/lib/store';
import { useCallback, useState } from 'react';

import { toast } from 'sonner';
import { useAtom } from 'jotai';

/**
 * Hook for managing auto-load functionality of trained models into Ollama
 * @param {Object} options - Configuration options
 * @param {Function} options.onLoadSuccess - Callback when model loads successfully
 * @param {Function} options.onLoadError - Callback when model load fails
 * @returns {Object} - { loadModel, isLoading, loadingStates }
 */
export default function useModelAutoLoad({ onLoadSuccess, onLoadError } = {}) {
  const [loadingStates, setLoadingStates] = useAtom(modelLoadingStatesAtom);
  const [loadedOllamaModels, setLoadedOllamaModels] = useAtom(loadedOllamaModelsAtom);
  const [loadedLocalModels, setLoadedLocalModels] = useAtom(loadedLocalModelsAtom);
  const [modelConfigList, setModelConfigList] = useAtom(modelConfigListAtom);

  /** The registered config for a model, if the app still has one. */
  const findRegistered = useCallback(
    (modelId) =>
      (Array.isArray(modelConfigList) ? modelConfigList : []).find(
        (m) => (m.id || m.modelId) === modelId
      ) || null,
    [modelConfigList]
  );

  /**
   * Loaded by the Local HF worker - and still registered.
   *
   * Both halves matter. The flag alone survives in local storage after the
   * config entry has gone, and a model in that state reported itself loaded
   * while there was nothing left to select or send to: clicking it did nothing,
   * for the rest of the profile's life. Requiring the config as well means a
   * half-lost model quietly loads again instead.
   */
  const isLocallyLoaded = useCallback(
    (modelId) => loadedLocalModels.includes(modelId) && !!findRegistered(modelId),
    [loadedLocalModels, findRegistered]
  );

  /**
   * Show a failure without burying the reason.
   *
   * These messages carry a headline and then the paragraph that says what to do
   * about it. A toast title renders one line, so the rest went unread.
   */
  const showLoadError = useCallback((headline, detail) => {
    if (detail) {
      console.error(`[useModelAutoLoad] ${headline}\n${detail}`);
      toast.error(headline, { description: detail, duration: 30000, closeButton: true });
    } else {
      toast.error(headline);
    }
  }, []);

  /**
   * Check if a model is currently being loaded
   */
  const isLoading = useCallback(
    (modelId) => {
      return loadingStates[modelId] === true;
    },
    [loadingStates]
  );

  /**
   * Check if a model is loaded - by Ollama, or by the Local HF worker.
   */
  const isModelLoaded = useCallback(
    (modelId) => {
      if (isLocallyLoaded(modelId)) return true;
      return loadedOllamaModels.some(ollamaName => {
        // Exact match
        if (ollamaName === modelId) return true;
        // Match without :latest suffix
        const cleanOllama = ollamaName.replace(/:latest$/, '');
        const cleanModel = modelId.replace(/:latest$/, '');
        if (cleanOllama === cleanModel) return true;
        // Partial match
        if (ollamaName.startsWith(cleanModel) || cleanModel.startsWith(cleanOllama)) return true;
        return false;
      });
    },
    [loadedOllamaModels, isLocallyLoaded]
  );

  /**
   * Refresh the list of loaded Ollama models
   */
  const refreshOllamaModels = useCallback(async () => {
    try {
      const response = await fetch('http://127.0.0.1:11434/api/tags');
      if (response.ok) {
        const data = await response.json();
        const modelNames = (data.models || []).map(m => m.name);
        setLoadedOllamaModels(modelNames);
        return modelNames;
      }
    } catch (error) {
      console.warn('Failed to fetch Ollama models:', error);
    }
    return [];
  }, [setLoadedOllamaModels]);

  /**
   * Load a model into Ollama
   * @param {Object} model - Model object with model_id, gguf_path, task_id, base_model
   */
  const loadModel = useCallback(
    async (model) => {
      const modelId = model.model_id || model.id;

      // Check if already loaded
      if (isModelLoaded(modelId)) {
        // Pass the registered config along. Without it the caller falls back to
        // searching its own model list, which on a fresh page has not been
        // built yet - so clicking an already-loaded model selected nothing.
        const registered = findRegistered(modelId);
        if (onLoadSuccess) {
          onLoadSuccess(modelId, registered ? { model: registered } : undefined);
        }
        return { success: true, alreadyLoaded: true };
      }

      // Check if already loading
      if (isLoading(modelId)) {
        return { success: false, error: 'Model is already being loaded' };
      }

      // A GGUF is only needed for the Ollama route. A model with a merged
      // Hugging Face copy is loadable without one, so refusing here on a
      // missing gguf_path would block the very case the fallback exists for.
      const mergedPath = model.merged_path || model.mergedPath || null;
      if (!model.gguf_path && !mergedPath) {
        const errorMsg = 'This model has neither a GGUF file nor a merged copy';
        const detail =
          'Nothing on disk can be loaded yet. Convert the model to GGUF - that ' +
          'step also writes the merged copy cudaweb can serve without Ollama.';
        console.error('[useModelAutoLoad] Cannot load model - nothing loadable:', {
          model_id: modelId,
          task_id: model.task_id,
          model: model
        });
        showLoadError(errorMsg, detail);
        if (onLoadError) {
          onLoadError(new Error(errorMsg));
        }
        return { success: false, error: errorMsg };
      }

      // Set loading state
      setLoadingStates(prev => ({ ...prev, [modelId]: true }));

      try {
        const response = await fetch('/api/trained-models/load', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model_id: modelId,
            gguf_path: model.gguf_path,
            merged_path: mergedPath,
            task_id: model.task_id,
            base_model: model.base_model,
            model_name: model.model_name || model.modelName
          })
        });

        const data = await response.json();

        if (data.success) {
          const displayName = model.model_name || model.modelName || modelId;

          if (data.backend === 'localhf' && data.model) {
            // Served by the Local HF worker. Nothing external knows about it,
            // so the model config is what makes it selectable in the playground
            // and this atom is what remembers it is loaded.
            setModelConfigList((prev) => {
              const list = Array.isArray(prev) ? prev : [];
              const without = list.filter((m) => (m.id || m.modelId) !== data.model.id);
              return [...without, data.model];
            });
            setLoadedLocalModels((prev) =>
              prev.includes(modelId) ? prev : [...prev, modelId]
            );

            if (data.warning) {
              toast.warning(`Model "${displayName}" loaded`, {
                description: data.warning,
                duration: 15000,
                closeButton: true
              });
            } else {
              toast.success(`Model "${displayName}" loaded`, {
                description: 'Running on the built-in Local HF runtime (Ollama not required).'
              });
            }
          } else {
            // Optimistic update: add to loadedOllamaModels immediately
            setLoadedOllamaModels((prev) => {
              if (prev.includes(modelId)) return prev;
              return [...prev, modelId];
            });

            // Refresh Ollama models list in background for accurate state
            refreshOllamaModels();

            toast.success(`Model "${displayName}" loaded successfully`);
          }

          if (onLoadSuccess) {
            onLoadSuccess(modelId, data);
          }

          return { success: true, data };
        } else {
          const errorMsg = data.error || 'Unknown error';
          showLoadError(errorMsg, data.detail);

          if (onLoadError) {
            onLoadError(new Error(errorMsg));
          }

          return { success: false, error: errorMsg };
        }
      } catch (error) {
        console.error('Error loading model:', error);
        const errorMsg = error.message || 'Network error';
        showLoadError('Could not reach the model loader', errorMsg);

        if (onLoadError) {
          onLoadError(error);
        }

        return { success: false, error: errorMsg };
      } finally {
        // Clear loading state
        setLoadingStates(prev => {
          const newState = { ...prev };
          delete newState[modelId];
          return newState;
        });
      }
    },
    [
      isModelLoaded,
      isLoading,
      setLoadingStates,
      refreshOllamaModels,
      setModelConfigList,
      setLoadedLocalModels,
      findRegistered,
      showLoadError,
      onLoadSuccess,
      onLoadError
    ]
  );

  /** Forget a model the Local HF worker was serving (there is nothing to unload remotely). */
  const unloadLocalModel = useCallback(
    (modelId) => {
      setLoadedLocalModels((prev) => prev.filter((id) => id !== modelId));
    },
    [setLoadedLocalModels]
  );

  return {
    loadModel,
    isLoading,
    isModelLoaded,
    loadingStates,
    refreshOllamaModels,
    unloadLocalModel,
    loadedLocalModels
  };
}






