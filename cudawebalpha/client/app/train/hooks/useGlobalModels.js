import { useEffect, useState } from 'react';

import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';

export function useGlobalModels() {
  const { t } = useTranslation();
  const [models, setModels] = useState([]);
  const [groupedByProvider, setGroupedByProvider] = useState({});
  const [totalDiscovered, setTotalDiscovered] = useState(null); // total models on disk before trainable+complete filter
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchModels = async () => {
    try {
      setLoading(true);
      setError(null);

      const allModels = [];
      let discovered = null;

      // Fetch local Hugging Face models for training
      // Request only complete, trainable models from Hugging Face
      try {
        const hfRes = await fetch('/api/models/local-huggingface?trainableOnly=true&includeIncomplete=false');
        if (hfRes.ok) {
          const hfData = await hfRes.json();
          discovered = hfData.debug?.totalBeforeFilter ?? null;
          console.log('[Models] HF API Response:', {
            success: hfData.success,
            count: hfData.count,
            totalDiscovered: discovered,
            models: hfData.models?.map(m => ({ name: m.modelName, path: m.path, trainable: m.trainable, isComplete: m.isComplete })),
            debug: hfData.debug
          });

          if (hfData.success && hfData.models) {
            console.log(`[Models] Found ${hfData.models.length} trainable Hugging Face models:`, hfData.models.map(m => ({ name: m.modelName, trainable: m.trainable, isComplete: m.isComplete })));
            allModels.push(...hfData.models);
          } else {
            console.warn('[Models] No trainable Hugging Face models found:', hfData);
          }
        } else {
          const errorText = await hfRes.text();
          console.warn('[Models] Failed to fetch trainable Hugging Face models, status:', hfRes.status, 'Response:', errorText);
        }
      } catch (hfErr) {
        console.error('Failed to fetch trainable Hugging Face models:', hfErr);
        // Don't show error, just log it
      }

      // All models from API are already filtered (complete + trainable + Hugging Face)
      const trainableModels = allModels;

      // Tag modality so the UI can show "language" vs "vision" beside each
      // model. Prefer what the scan reports; fall back to the repo name, which
      // is reliable in practice - vision repos are named -VL/-Vision/llava etc.
      const VISION_HINT = /(^|[-_/])(vl|vision|llava|pixtral|internvl|moondream|idefics|qwen2[._-]?5?-?vl|qwen3[._-]?vl)([-_/]|$)/i;
      const tagged = trainableModels.map((m) => {
        const name = String(m.modelName || m.modelId || m.path || '');
        const modality =
          m.modality ||
          (m.isVlm === true || VISION_HINT.test(name) ? 'vision' : 'language');
        return { ...m, modality };
      });

      setModels(tagged);
      setTotalDiscovered(discovered);

      // Group by provider
      const grouped = {};
      tagged.forEach(model => {
        const provider = model.providerName || 'Other';
        if (!grouped[provider]) {
          grouped[provider] = [];
        }
        grouped[provider].push(model);
      });
      setGroupedByProvider(grouped);

      if (tagged.length === 0) {
        setError(t('train.noModelsAvailable', 'No trainable models available. Please add local Hugging Face models for training.'));
      }
    } catch (err) {
      console.error('Failed to fetch models:', err);
      setError(err.message || t('train.fetchModelsError', 'Failed to fetch models'));
      setModels([]);
      setGroupedByProvider({});
      setTotalDiscovered(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchModels();

    // Re-scan when the window regains focus - the usual flow is to download a
    // model on the Hugging Face tab and come straight back here, and the list
    // was previously fetched once on mount and never again.
    const onFocus = () => fetchModels();
    window.addEventListener('focus', onFocus);

    // Also poll slowly, which covers a download finishing while this tab is
    // already in front.
    const timer = setInterval(fetchModels, 30000);

    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(timer);
    };
  }, []);

  return {
    refresh: fetchModels,
    models,
    groupedByProvider,
    totalDiscovered,
    loading,
    error,
    refetch: fetchModels
  };
}
