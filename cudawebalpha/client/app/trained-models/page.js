'use client';

import { Box, Button, CircularProgress, Container, Fade, Grid, Typography, useTheme } from '@mui/material';
import { loadedOllamaModelsAtom, modelConfigListAtom, modelLoadingStatesAtom } from '@/lib/store';
import { useAtom, useAtomValue, useSetAtom } from 'jotai/index';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import ChatArea from "@/components/playground/ChatArea";
import ChatHeader from "@/components/trained-models/ChatHeader";
import EmptyChatState from "@/components/trained-models/EmptyChatState";

import MessageInput from "@/components/playground/MessageInput";
import ModelInfoDrawer from "@/components/trained-models/ModelInfoDrawer";
import ModelSidebar from "@/components/trained-models/ModelSidebar";
import Navbar from "@/components/Navbar/index";
import Sidebar from "@/components/Sidebar/index";
import { toast } from "sonner";
import useModelAutoLoad from "@/hooks/useModelAutoLoad";
import useModelPlayground from "@/hooks/useModelPlayground";

// Constants
const SIDEBAR_STORAGE_KEY = "sidebar-expanded";
const TRAINED_MODELS_REFRESH_INTERVAL = 30000; // 30 seconds
const OLLAMA_REFRESH_INTERVAL = 5000; // 5 seconds
const OLLAMA_ENDPOINT_DEFAULT = "http://127.0.0.1:11434/api";
const TASK_ID_MATCH_LENGTH = 8;
const MODEL_ID_PARTIAL_MATCH_LENGTH = 20;
const BASE_MODEL_MIN_PARTS_LENGTH = 2;
const MIN_MATCHING_PARTS = 2;

// Helper functions for model matching
const normalizeModelId = (id) =>
  (id || "").toLowerCase().replace(/:latest$/, "");

/** True if the string looks like a file system path (so we can match by path or show a friendly name). */
const isPathLike = (name) => {
  if (!name || typeof name !== "string") return false;
  const n = name.trim();
  return n.startsWith("/") || n.startsWith("~") || /[\\/]/.test(n) ||
    n.includes("Application Support") || n.includes("downloaded");
};

/** Derive a short display name from a path (e.g. last segment "1.5B-Instruct (Trained)"). */
const friendlyNameFromPath = (pathStr) => {
  if (!pathStr || typeof pathStr !== "string") return pathStr;
  const normalized = pathStr.replace(/\\/g, "/").trim();
  const segments = normalized.split("/").filter(Boolean);
  const last = segments[segments.length - 1];
  return last || pathStr;
};

const matchModelById = (modelId, trainedModel) => {
  const tmId = normalizeModelId(trainedModel.model_id);
  const taskId = (trainedModel.task_id || "").toLowerCase();
  const normalizedModelId = normalizeModelId(modelId);

  // Exact match
  if (tmId === normalizedModelId) return true;

  // Task ID match
  if (
    taskId &&
    normalizedModelId.includes(taskId.substring(0, TASK_ID_MATCH_LENGTH))
  ) {
    return true;
  }

  // Full task ID match
  if (taskId && normalizedModelId.includes(taskId)) {
    return true;
  }

  return false;
};

const matchModelByBaseModel = (ollamaName, baseModel) => {
  if (!baseModel || !ollamaName.startsWith("trained-")) {
    return false;
  }

  // Clean base model name (e.g., "Qwen/Qwen2.5-3B-Instruct" -> "qwen2-5-3b")
  const baseModelClean = baseModel
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  const baseModelParts = baseModelClean
    .split("-")
    .filter((p) => p.length > BASE_MODEL_MIN_PARTS_LENGTH);
  const ollamaParts = ollamaName
    .split("-")
    .filter((p) => p.length > BASE_MODEL_MIN_PARTS_LENGTH);

  // Match if significant parts overlap
  const matchingParts = baseModelParts.filter((bp) =>
    ollamaParts.some((op) => op.includes(bp) || bp.includes(op))
  );

  return matchingParts.length >= MIN_MATCHING_PARTS;
};

const findMatchingTrainedModel = (ollamaName, trainedModels) => {
  const ollamaLower = normalizeModelId(ollamaName);
  const ollamaPathNorm = (ollamaName || "").replace(/\\/g, "/").toLowerCase();

  return trainedModels.find((trainedModel) => {
    const trainedModelId = normalizeModelId(trainedModel.model_id);
    const taskId = (trainedModel.task_id || "").toLowerCase();
    const baseModel = (trainedModel.base_model || "").toLowerCase();

    // Exact match on model_id
    if (trainedModelId === ollamaLower) return true;

    // Match when Ollama name is a path: compare to model_path / gguf_path (exact or one contains the other)
    if (isPathLike(ollamaName)) {
      const modelPath = (trainedModel.model_path || "").replace(/\\/g, "/").toLowerCase();
      const ggufPath = (trainedModel.gguf_path || "").replace(/\\/g, "/").toLowerCase();
      if (modelPath && (ollamaPathNorm === modelPath || ollamaPathNorm.endsWith(modelPath) || modelPath.endsWith(ollamaPathNorm)))
        return true;
      if (ggufPath && (ollamaPathNorm === ggufPath || ollamaPathNorm.endsWith(ggufPath) || ggufPath.endsWith(ollamaPathNorm)))
        return true;
    }

    // Task ID match
    if (
      taskId &&
      ollamaLower.includes(taskId.substring(0, TASK_ID_MATCH_LENGTH))
    ) {
      return true;
    }

    // Partial match on model_id
    if (trainedModelId && trainedModelId.length > 10) {
      if (
        ollamaLower.includes(
          trainedModelId.substring(0, MODEL_ID_PARTIAL_MATCH_LENGTH)
        )
      ) {
        return true;
      }
      if (
        trainedModelId.includes(
          ollamaLower.substring(0, MODEL_ID_PARTIAL_MATCH_LENGTH)
        )
      ) {
        return true;
      }
    }

    // Base model match
    if (matchModelByBaseModel(ollamaLower, baseModel)) {
      return true;
    }

    return false;
  });
};

const getModelDisplayName = (ollamaModel, matchingTrainedModel) => {
  if (matchingTrainedModel?.model_name) {
    return matchingTrainedModel.model_name;
  }
  if (matchingTrainedModel?.base_model) {
    return `${matchingTrainedModel.base_model} (Trained)`;
  }
  if (ollamaModel.name.startsWith("trained-")) {
    return ollamaModel.name.replace(/:latest$/, "");
  }
  // When Ollama name is a path (e.g. after loading from path), show a friendly name instead
  if (isPathLike(ollamaModel.name)) {
    return friendlyNameFromPath(ollamaModel.name);
  }
  return ollamaModel.name;
};

const isTrainedModel = (modelId, trainedModels) => {
  const normalizedId = normalizeModelId(modelId);

  // Check if it starts with "trained-" prefix
  if (normalizedId.startsWith("trained-")) {
    return true;
  }

  // Check if it matches any trained model
  return trainedModels.some((tm) => matchModelById(modelId, tm));
};

const isValidTrainedModel = (modelId, trainedModels) => {
  return trainedModels.some((tm) => matchModelById(modelId, tm));
};

export default function TrainedModelsPage() {
  const theme = useTheme();
  const [models, setModels] = useState([]);
  const fetchingAvailableModelsRef = useRef(false);

  // Has /api/trained-models answered even once?
  //
  // Everything below that prunes "trained models that no longer exist" compares
  // against `models`, which is [] until that first response lands. On mount the
  // available-models pass ran first, decided every trained model was gone, and
  // wrote the pruned list straight back to the persisted atom. An Ollama-backed
  // model survived that because the next /api/tags poll put it back; a Local HF
  // model has no external registry to be restored from, so it was destroyed -
  // which is why loading one, navigating away, and coming back left it gone,
  // and why it did not come back after a restart either.
  const trainedModelsLoadedRef = useRef(false);
  const [loadingModels, setLoadingModels] = useState(true);
  const [projects, setProjects] = useState([]);
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [loadingModelId, setLoadingModelId] = useState(null); // Track model being loaded
  const [unloadingModelId, setUnloadingModelId] = useState(null); // Track model being unloaded
  const [modelInfoDrawerOpen, setModelInfoDrawerOpen] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const modelConfigList = useAtomValue(modelConfigListAtom);
  const setModelConfigList = useSetAtom(modelConfigListAtom);
  const [loadedOllamaModels, setLoadedOllamaModels] = useAtom(
    loadedOllamaModelsAtom
  );
  const loadingStates = useAtomValue(modelLoadingStatesAtom);

  // Fetch available models (Ollama + configured models)
  const [availableModels, setAvailableModels] = useState([]);

  // Filter out deleted trained models from localStorage cache
  const filterValidConfigModels = useCallback((configList, trainedModels) => {
    return (configList || []).filter((configModel) => {
      // A trained model served by the Local HF worker is registered here rather
      // than in Ollama, so nothing else would ever drop it: deleting the
      // training run would leave the entry in the picker permanently.
      if (configModel.providerId?.toLowerCase() === "localhf" && configModel.isTrained) {
        return isValidTrainedModel(configModel.id || configModel.modelId || "", trainedModels);
      }

      // PAIR models are re-listed fresh on every poll (fetchPairModels), so a
      // cached one is dropped here: otherwise a machine that left the PAIR
      // cluster would stay in the picker forever.
      if (configModel.fromPair) {
        return false;
      }

      // Keep non-Ollama models (they're configured models)
      if (configModel.providerId?.toLowerCase() !== "ollama") {
        return true;
      }

      const modelId = configModel.id || configModel.modelId || "";

      // If it's a trained model, it must exist in the trained models list
      if (isTrainedModel(modelId, trainedModels)) {
        return isValidTrainedModel(modelId, trainedModels);
      }

      // For other Ollama models, keep them (they'll be verified against Ollama API)
      return true;
    });
  }, []);

  // Fetch and process Ollama models
  const fetchOllamaModels = useCallback(async (trainedModels) => {
    try {
      const { OLLAMA_ENDPOINT, checkOllamaAvailable } = await import(
        "@/lib/utils/platform-config"
      );
      const ollamaAvailable = await checkOllamaAvailable();

      if (!ollamaAvailable) {
        console.warn("Ollama not available");
        return [];
      }

      const ollamaRes = await fetch(`${OLLAMA_ENDPOINT}/api/tags`);
      if (!ollamaRes.ok) {
        return [];
      }

      const ollamaData = await ollamaRes.json();
      const modelNames = (ollamaData.models || []).map((m) => m.name);
      setLoadedOllamaModels(modelNames);

      return (ollamaData.models || []).map((m) => {
        const matchingTrainedModel = findMatchingTrainedModel(
          m.name,
          trainedModels
        );
        const displayName = getModelDisplayName(m, matchingTrainedModel);

        // Base model object
        const modelObject = {
          id: m.name,
          modelId: m.name,
          modelName: displayName,
          providerId: "ollama",
          providerName: "Ollama",
          type: "text",
          endpoint: OLLAMA_ENDPOINT_DEFAULT,
          apiKey: "",
          status: 1,
        };

        // Merge trained model metadata if available
        if (matchingTrainedModel) {
          modelObject.isTrained = true;
          modelObject.baseModel = matchingTrainedModel.base_model;
          modelObject.taskId = matchingTrainedModel.task_id;
          modelObject.createdAt = matchingTrainedModel.created_at;
          modelObject.updatedAt = matchingTrainedModel.updated_at;
          if (matchingTrainedModel.gguf_path) {
            modelObject.ggufPath = matchingTrainedModel.gguf_path;
          }
          if (matchingTrainedModel.quantization) {
            modelObject.quantization = matchingTrainedModel.quantization;
          }
          if (matchingTrainedModel.file_size != null) {
            modelObject.fileSize = matchingTrainedModel.file_size;
          }
        } else {
          // Not a trained model (standard Ollama model)
          modelObject.isTrained = false;
        }

        return modelObject;
      });
    } catch (ollamaErr) {
      console.warn("Ollama not available:", ollamaErr.message);
      return [];
    }
  }, [setLoadedOllamaModels]);

  // Models offered by paired machines through NVIDIA PAIR (an alphaweb Mac's
  // MLX models, other PCs' Ollama models). Without PAIR this is just [].
  const fetchPairModels = useCallback(async (ollamaModels) => {
    try {
      const res = await fetch("/api/pair/models", { cache: "no-store" });
      if (!res.ok) return [];
      const { models: pairModels = [] } = await res.json();
      // PAIR's router also lists this machine's own Ollama models; those are
      // already in the list (with Load/Unload), so skip the duplicate.
      const local = new Set((ollamaModels || []).map((m) => m.id.replace(/:latest$/, "")));
      return pairModels.filter(
        (m) => m.providerId !== "pair" || !local.has(String(m.modelId).replace(/:latest$/, ""))
      );
    } catch {
      return [];
    }
  }, []);

  // Merge models and remove duplicates
  const mergeModels = useCallback((configModels, ollamaModels) => {
    const merged = [...configModels];

    ollamaModels.forEach((ollamaModel) => {
      if (!merged.find((m) => m.id === ollamaModel.id)) {
        merged.push(ollamaModel);
      }
    });

    return merged;
  }, []);

  // Filter valid models for atom storage
  const filterValidModelsForAtom = useCallback((allModels, trainedModels) => {
    return allModels.filter((model) => {
      const modelId = model.id || model.modelId || "";
      const normalizedId = normalizeModelId(modelId);

      // For trained models, verify they exist in the trained models list
      if (normalizedId.startsWith("trained-")) {
        return isValidTrainedModel(modelId, trainedModels);
      }

      return true;
    });
  }, []);

  /**
   * Rows for trained models that exist on disk but are not loaded yet.
   *
   * The sidebar is built from availableModels, which is the persisted model
   * config plus whatever Ollama reports. A trained model appears in neither
   * until something loads it - so with no Ollama installed the pane said "No
   * trained models yet" while the model sat right there on disk, and the only
   * way to reach it was the empty-state card.
   *
   * These are display-only placeholders: they are not written to the persisted
   * config, and the row carries no click target beyond its Load button. Loading
   * one replaces it with the real registered entry, which shares its id.
   */
  const buildTrainedPlaceholders = useCallback((trainedModels, alreadyListed) => {
    const seen = new Set(
      (alreadyListed || []).map((m) => normalizeModelId(m.id || m.modelId))
    );

    return (trainedModels || [])
      .filter((tm) => {
        const id = tm.model_id || tm.task_id;
        if (!id || seen.has(normalizeModelId(id))) return false;
        // Nothing to load until a GGUF or a merged copy exists on disk.
        return !!(tm.has_gguf || tm.gguf_path || tm.has_merged);
      })
      .map((tm) => ({
        id: tm.model_id || tm.task_id,
        modelId: tm.model_id || tm.task_id,
        modelName: tm.model_name || tm.model_id || tm.task_id,
        providerId: tm.has_merged ? "localhf" : "ollama",
        providerName: tm.has_merged ? "Local HF" : "Ollama",
        type: "text",
        endpoint: tm.has_merged ? "" : OLLAMA_ENDPOINT_DEFAULT,
        apiKey: "",
        status: 1,
        isTrained: true,
        pendingLoad: true,
        taskId: tm.task_id,
        baseModel: tm.base_model,
        createdAt: tm.created_at,
        updatedAt: tm.updated_at,
        ggufPath: tm.gguf_path,
        mergedPath: tm.merged_path
      }));
  }, []);

  // Check if models list has changed (by IDs only for performance)
  const hasModelListChanged = useCallback((newModels, oldModels) => {
    if (newModels.length !== oldModels.length) return true;
    
    const oldIds = new Set(oldModels.map((m) => m.id));
    return newModels.some((m) => !oldIds.has(m.id));
  }, []);

  // Update persisted models with metadata when trained models become available
  const updatePersistedModelsWithMetadata = useCallback(
    (allModels, trainedModels) => {
      return allModels.map((model) => {
        // If modelName is still an ID (opaque), try to find matching trained model
        const modelNameIsId =
          model.modelName === model.modelId ||
          model.modelName === model.id ||
          (model.modelName &&
            normalizeModelId(model.modelName) === normalizeModelId(model.id));

        if (modelNameIsId && trainedModels.length > 0) {
          const matchingTrainedModel = trainedModels.find(
            (tm) =>
              matchModelById(model.id, tm) || matchModelById(model.modelId, tm)
          );

          if (matchingTrainedModel) {
            return {
              ...model,
              isTrained: true,
              baseModel: model.baseModel || matchingTrainedModel.base_model,
              taskId: model.taskId || matchingTrainedModel.task_id,
              createdAt: model.createdAt || matchingTrainedModel.created_at,
              updatedAt: model.updatedAt || matchingTrainedModel.updated_at,
              modelName: getModelDisplayName(
                { name: model.id },
                matchingTrainedModel
              ),
              ggufPath: model.ggufPath || matchingTrainedModel.gguf_path,
              quantization:
                model.quantization || matchingTrainedModel.quantization,
            };
          }
        }

        // If model is marked as trained but missing metadata, try to enrich it
        if (model.isTrained && (!model.baseModel || !model.taskId)) {
          const matchingTrainedModel = trainedModels.find(
            (tm) =>
              matchModelById(model.id, tm) || matchModelById(model.modelId, tm)
          );

          if (matchingTrainedModel) {
            return {
              ...model,
              baseModel: model.baseModel || matchingTrainedModel.base_model,
              taskId: model.taskId || matchingTrainedModel.task_id,
              createdAt: model.createdAt || matchingTrainedModel.created_at,
              updatedAt: model.updatedAt || matchingTrainedModel.updated_at,
              modelName: modelNameIsId
                ? getModelDisplayName({ name: model.id }, matchingTrainedModel)
                : model.modelName,
              ggufPath: model.ggufPath || matchingTrainedModel.gguf_path,
              quantization:
                model.quantization || matchingTrainedModel.quantization,
            };
          }
        }

        return model;
      });
    },
    []
  );

  // Migration function to upgrade existing persisted models
  const migratePersistedModels = useCallback((configList, trainedModels) => {
    return configList.map((model) => {
      // Skip if already migrated (has isTrained field)
      if (model.isTrained !== undefined) {
        return model;
      }

      // Check if this is a trained model
      const modelId = normalizeModelId(model.id || model.modelId);
      const isTrained =
        modelId.startsWith("trained-") ||
        trainedModels.some((tm) => matchModelById(model.id, tm));

      if (isTrained) {
        // Try to find matching trained model
        const matchingTrainedModel = trainedModels.find(
          (tm) =>
            matchModelById(model.id, tm) || matchModelById(model.modelId, tm)
        );

        if (matchingTrainedModel) {
          const modelNameIsId =
            model.modelName === model.modelId ||
            model.modelName === model.id ||
            (model.modelName &&
              normalizeModelId(model.modelName) === normalizeModelId(model.id));

          return {
            ...model,
            isTrained: true,
            baseModel: matchingTrainedModel.base_model,
            taskId: matchingTrainedModel.task_id,
            createdAt: matchingTrainedModel.created_at,
            updatedAt: matchingTrainedModel.updated_at,
            modelName: modelNameIsId
              ? getModelDisplayName({ name: model.id }, matchingTrainedModel)
              : model.modelName,
            ggufPath: matchingTrainedModel.gguf_path,
            quantization: matchingTrainedModel.quantization,
          };
        } else {
          // Mark as trained but metadata not available yet
          return {
            ...model,
            isTrained: true,
          };
        }
      }

      // Not a trained model
      return {
        ...model,
        isTrained: false,
      };
    });
  }, []);

  // Main function to fetch available models
  const fetchAvailableModels = useCallback(async () => {
    // Prevent concurrent fetches
    if (fetchingAvailableModelsRef.current) {
      return;
    }

    // Nothing here can tell a deleted model from one that has simply not been
    // fetched yet, and every filter below treats "not in `models`" as deleted.
    // Running before the first response is therefore not a slightly-stale
    // render - it is a destructive write to persisted state.
    if (!trainedModelsLoadedRef.current) {
      return;
    }

    fetchingAvailableModelsRef.current = true;
    try {
      // Migrate existing persisted models (backward compatibility)
      const migratedConfigList = migratePersistedModels(
        modelConfigList,
        models
      );

      // Filter out deleted trained models from localStorage cache
      const validConfigModels = filterValidConfigModels(
        migratedConfigList,
        models
      );

      // Fetch Ollama models (with trainedModels available for matching)
      const ollamaModels = await fetchOllamaModels(models);

      const pairModels = await fetchPairModels(ollamaModels);

      // Merge models
      const allModels = mergeModels(validConfigModels, [...ollamaModels, ...pairModels]);

      // Update persisted models with metadata when trained models become available
      const enrichedModels = updatePersistedModelsWithMetadata(
        allModels,
        models
      );

      // Filter valid models for atom storage
      const validModels = filterValidModelsForAtom(enrichedModels, models);

      // Exclude deleted trained models from display: only show trained models that still exist in models list
      const displayModels = enrichedModels.filter((m) => {
        const id = m.id || m.modelId || "";
        const isTrainedModel =
          m.isTrained ||
          (id && normalizeModelId(id).startsWith("trained-"));
        if (isTrainedModel) {
          return isValidTrainedModel(id, models);
        }
        return true;
      });

      // Update atom only if there are changes (prevent unnecessary re-renders)
      if (hasModelListChanged(validModels, modelConfigList)) {
        setModelConfigList(validModels);
      }

      // Trained models on disk that nothing has loaded yet, so the pane lists
      // what exists rather than only what is already running.
      setAvailableModels([
        ...displayModels,
        ...buildTrainedPlaceholders(models, displayModels)
      ]);
    } finally {
      fetchingAvailableModelsRef.current = false;
    }
  }, [modelConfigList, models, buildTrainedPlaceholders]);

  useEffect(() => {
    // Initial fetch
    fetchAvailableModels();

    // Set up periodic refresh (only if not already fetching)
    const interval = setInterval(() => {
      if (!fetchingAvailableModelsRef.current) {
        fetchAvailableModels();
      }
    }, OLLAMA_REFRESH_INTERVAL);

    return () => clearInterval(interval);
    // Only re-run when the actual data changes, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models.length, modelConfigList.length]);

  const {
    selectedModels,
    loading,
    userInput,
    conversations,
    error,
    outputMode,
    uploadedImage,
    isStreaming,
    handleModelSelection,
    handleInputChange,
    handleImageUpload,
    handleRemoveImage,
    handleSendMessage,
    handleStopGeneration,
    handleClearConversations,
    handleOutputModeChange,
  } = useModelPlayground(undefined, null, "streaming"); // Use streaming mode for better responsiveness with local models

  // Auto-load hook; onLoadSuccess auto-selects the newly loaded model
  const { loadModel, isModelLoaded, unloadLocalModel, loadedLocalModels } = useModelAutoLoad({
    onLoadSuccess: (modelId, data) => {
      // A Local HF load registers the model itself and is selectable straight
      // away. Looking it up in availableModels would miss it: that list is only
      // rebuilt on the next poll, so the model the user just loaded would sit
      // there unselected.
      if (data && data.model) {
        handleModelSelection({ target: { value: [data.model.id] } });
        fetchAvailableModels();
        return;
      }

      const model = availableModels.find((m) => {
        const mId = m.id || m.modelId;
        return (
          mId === modelId ||
          (mId && modelId && mId.replace(/:latest$/, "") === modelId.replace(/:latest$/, ""))
        );
      });
      if (model) {
        handleModelSelection({ target: { value: [model.id] } });
      }
    },
  });

  // Validate selected models still exist after model list updates (fix race condition)
  // Using refs to avoid stale closure issues while keeping the effect minimal
  const selectedModelsRef = useRef(selectedModels);
  selectedModelsRef.current = selectedModels;
  
  useEffect(() => {
    const currentSelected = selectedModelsRef.current;
    if (currentSelected.length > 0 && availableModels.length > 0) {
      const availableIds = new Set(availableModels.map((m) => normalizeModelId(m.id || m.modelId)));
      const validSelections = currentSelected.filter((modelId) => 
        availableIds.has(normalizeModelId(modelId))
      );
      
      // If some selected models no longer exist, update selection
      if (validSelections.length !== currentSelected.length) {
        handleModelSelection({ target: { value: validSelections } });
      }
    }
  }, [availableModels, handleModelSelection]);

  // Fetch projects for Navbar
  useEffect(() => {
    const fetchProjects = async () => {
      try {
        const response = await fetch("/api/projects");
        if (response.ok) {
          const data = await response.json();
          setProjects(data.projects || []);
        }
      } catch (error) {
        console.error("Failed to fetch projects:", error);
      }
    };
    fetchProjects();
  }, []);

  // Monitor sidebar state
  useEffect(() => {
    const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedState !== null) {
      setSidebarExpanded(savedState === "true");
    }

    const handleStorageChange = (e) => {
      if (e.key === SIDEBAR_STORAGE_KEY) {
        setSidebarExpanded(e.newValue === "true");
      }
    };

    const handleSidebarToggle = () => {
      const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (savedState !== null) {
        setSidebarExpanded(savedState === "true");
      }
    };

    window.addEventListener("storage", handleStorageChange);
    window.addEventListener("sidebar-toggle", handleSidebarToggle);

    return () => {
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("sidebar-toggle", handleSidebarToggle);
    };
  }, []);

  // Fetch trained models
  const fetchTrainedModels = useCallback(async () => {
    setLoadingModels(true);
    try {
      const response = await fetch("/api/trained-models");
      const data = await response.json();
      if (data.success) {
        trainedModelsLoadedRef.current = true;
        setModels(data.models || []);
        // Note: fetchAvailableModels will be triggered by useEffect dependency on models
        // This avoids circular dependency
      } else {
        toast.error(
          `Failed to load trained models: ${data.error || "Unknown error"}`
        );
      }
    } catch (error) {
      console.error("Error fetching trained models:", error);
      toast.error(`Error fetching trained models: ${error.message}`);
    } finally {
      setLoadingModels(false);
    }
  }, []);

  useEffect(() => {
    fetchTrainedModels();

    // Refresh trained models list periodically
    // This ensures the UI stays in sync if models are deleted externally
    const interval = setInterval(
      fetchTrainedModels,
      TRAINED_MODELS_REFRESH_INTERVAL
    );

    // Also refresh when window regains focus (user switches back to app)
    const handleFocus = () => {
      fetchTrainedModels();
    };
    window.addEventListener("focus", handleFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", handleFocus);
    };
  }, [fetchTrainedModels]);


  // Get display name for a model (friendly name, not path)
  const getDisplayNameForModel = useCallback((model) => {
    if (!model) return "";
    const raw = model.modelName || model.id || "";
    return isPathLike(raw) ? friendlyNameFromPath(raw) : raw;
  }, []);

  // Get model name helper (used in chat area "Ask X anything")
  const getModelName = useCallback(
    (modelId) => {
      const model = availableModels.find((m) => m.id === modelId);
      if (!model) return isPathLike(modelId) ? friendlyNameFromPath(modelId) : modelId;
      const name = model.modelName || model.id;
      const displayName = isPathLike(name) ? friendlyNameFromPath(name) : name;
      return `${model.providerName}: ${displayName}`;
    },
    [availableModels]
  );

  // Helper to find model in availableModels
  const findModelInAvailable = useCallback(
    (modelId) => {
      return availableModels.find((m) => {
        const mId = m.id || m.modelId;
        const normalizedMId = normalizeModelId(mId);
        const normalizedModelId = normalizeModelId(modelId);
        return normalizedMId === normalizedModelId;
      });
    },
    [availableModels]
  );

  // Handle quick action button from empty state
  const handleQuickSelectModel = useCallback(
    async (trainedModel) => {
      const modelId = trainedModel.model_id || trainedModel.id;

      // Check if the model is already loaded
      if (!isModelLoaded(modelId)) {
        // Auto-load the model
        toast.info(`Loading model "${trainedModel.model_name || modelId}"...`);
        await loadModel(trainedModel);
      } else {
        // Just select it
        const model = findModelInAvailable(modelId);
        if (model) {
          handleModelSelection({ target: { value: [model.id] } });
        }
      }
    },
    [isModelLoaded, loadModel, findModelInAvailable, handleModelSelection]
  );

  // Handle loading a model from the selector dropdown
  const handleLoadModelFromSelector = useCallback(
    async (modelId, modelName) => {
      setLoadingModelId(modelId);
      toast.info(`Loading model "${modelName || modelId}"...`);

      try {
        // Find the trained model data to get endpoint info
        const trainedModel = models.find((m) => {
          const mId = normalizeModelId(m.model_id || m.id);
          const normalizedModelId = normalizeModelId(modelId);
          return mId === normalizedModelId;
        });

        // Also check availableModels for the model config
        const modelConfig = findModelInAvailable(modelId);

        if (trainedModel || modelConfig) {
          await loadModel(trainedModel || modelConfig);
          // Note: loadModel's onLoadSuccess will handle selection
        } else {
          toast.error("Model configuration not found");
        }
      } catch (error) {
        console.error("Error loading model:", error);
        toast.error(`Failed to load model: ${error.message}`);
      } finally {
        setLoadingModelId(null);
      }
    },
    [models, findModelInAvailable, loadModel]
  );

  // Manual refresh: trained models + available (Ollama) list
  const handleRefreshModels = useCallback(async () => {
    setRefreshingModels(true);
    try {
      await fetchTrainedModels();
      await fetchAvailableModels();
    } finally {
      setRefreshingModels(false);
    }
  }, [fetchTrainedModels, fetchAvailableModels]);

  // Handle model deletion - refresh the models list
  const handleModelDeleted = useCallback(
    async (_taskId) => {
      // Re-fetch from API to verify deletion (don't rely on optimistic update)
      // This ensures we get the actual state from the backend
      // fetchAvailableModels will be triggered automatically when models state updates
      await fetchTrainedModels();
    },
    [fetchTrainedModels]
  );

  // Handle unloading a model from Ollama
  const handleUnloadModel = useCallback(
    async (modelId, modelName) => {
      setUnloadingModelId(modelId);

      // A Local HF model was never pushed anywhere, so there is nothing for the
      // unload endpoint to remove - it would answer "model not found" and the
      // entry would stay on screen marked as loaded forever.
      if (loadedLocalModels.includes(modelId)) {
        unloadLocalModel(modelId);
        setModelConfigList((prev) =>
          (Array.isArray(prev) ? prev : []).filter(
            (m) => (m.id || m.modelId) !== modelId
          )
        );
        if (selectedModels.includes(modelId)) {
          handleModelSelection({ target: { value: [] } });
        }
        toast.success(`Model "${modelName || modelId}" unloaded`);
        setUnloadingModelId(null);
        fetchAvailableModels();
        return;
      }

      try {
        const response = await fetch("/api/trained-models/unload", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model_id: modelId }),
        });

        const data = await response.json();

        if (data.success) {
          toast.success(
            `Model "${modelName || modelId}" unloaded successfully`
          );

          // Optimistic update: remove from loadedOllamaModels immediately
          setLoadedOllamaModels((prev) =>
            prev.filter((name) => normalizeModelId(name) !== normalizeModelId(modelId))
          );

          // If this was the selected model, deselect it
          if (selectedModels.includes(modelId)) {
            handleModelSelection({ target: { value: [] } });
          }

          // Refresh the model list in background
          fetchAvailableModels();
        } else {
          toast.error(
            `Failed to unload model: ${data.error || "Unknown error"}`
          );
        }
      } catch (error) {
        console.error("Error unloading model:", error);
        toast.error(`Error unloading model: ${error.message}`);
      } finally {
        setUnloadingModelId(null);
      }
    },
    [
      selectedModels,
      handleModelSelection,
      fetchAvailableModels,
      setLoadedOllamaModels,
      loadedLocalModels,
      unloadLocalModel,
      setModelConfigList
    ]
  );

  // Memoized computed values
  const isClearDisabled = useMemo(
    () =>
      selectedModels.length === 0 ||
      Object.values(conversations).every((conv) => conv.length === 0),
    [selectedModels, conversations]
  );

  const sidebarWidth = useMemo(
    () => (sidebarExpanded ? 240 : 64),
    [sidebarExpanded]
  );

  // Get selected model info for ChatHeader
  const selectedModel = useMemo(
    () =>
      selectedModels.length > 0
        ? availableModels.find((m) => m.id === selectedModels[0])
        : null,
    [selectedModels, availableModels]
  );

  return (
    <Box
      sx={{
        display: "flex",
        minHeight: "100vh",
        height: "100vh",
        maxHeight: "100vh",
        width: "100%",
        overflow: "hidden",
        position: "relative",
      }}
    >
      {/* flexShrink:0 so the main pane can never collapse the menu. */}
      <Box sx={{ flexShrink: 0, display: "flex" }}>
        <Sidebar currentProject={null} />
      </Box>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          minWidth: 0,
          width: { xs: "100%", lg: `calc(100% - ${sidebarWidth}px)` },
          transition: (theme) =>
            theme.transitions.create(["width"], {
              easing: theme.transitions.easing.easeInOut,
              duration: theme.transitions.duration.standard,
            }),
          ml: { xs: 0, lg: 0 },
          overflow: "hidden",
          bgcolor: theme.palette.background.default,
        }}
      >
        <Navbar projects={projects} currentProject={null} />

        {/* Two-Column Layout: Model Sidebar + Chat Area */}
        <Box sx={{ flex: 1, display: "flex", overflow: "hidden" }}>
          {/* Left: Model Sidebar */}
          <ModelSidebar
            models={availableModels}
            selectedModels={selectedModels}
            onChange={handleModelSelection}
            loadedOllamaModels={loadedOllamaModels}
            loadedLocalModels={loadedLocalModels}
            onLoadModel={handleLoadModelFromSelector}
            onUnloadModel={handleUnloadModel}
            onRefresh={handleRefreshModels}
            loadingModelId={loadingModelId}
            unloadingModelId={unloadingModelId}
            refreshing={refreshingModels}
            loadingModels={loadingModels}
            searchQuery={searchQuery}
            onSearchChange={(e) => setSearchQuery(e.target.value)}
          />

          {/* Right: Chat Area */}
          <Box
            sx={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              bgcolor: theme.palette.background.default,
            }}
          >
            {/* Chat Header */}
            {selectedModel && (
              <ChatHeader
                modelName={getDisplayNameForModel(selectedModel) || selectedModel.id}
                providerName={selectedModel.providerName || "Ollama"}
                onInfoClick={() => setModelInfoDrawerOpen(true)}
                onClearChat={handleClearConversations}
                showClearButton={selectedModels.length > 0}
                isClearDisabled={isClearDisabled}
              />
            )}

            {/* Chat Content */}
            <Box
              sx={{
                flex: 1,
                overflow: "hidden",
                display: "flex",
                flexDirection: "column",
                position: "relative",
              }}
            >
              {selectedModels.length === 0 ? (
                <Box
                  key="empty-state"
                  sx={{
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    animation: "fadeIn 0.3s ease-in",
                    "@keyframes fadeIn": {
                      from: { opacity: 0 },
                      to: { opacity: 1 },
                    },
                  }}
                >
                  <EmptyChatState
                    trainedModels={models}
                    loadedOllamaModels={loadedOllamaModels}
                    loadedLocalModels={loadedLocalModels}
                    pairModelCount={availableModels.filter((m) => m.fromPair).length}
                    onSelectModel={handleQuickSelectModel}
                    onModelDeleted={handleModelDeleted}
                    isLoading={loadingModels}
                  />
                </Box>
              ) : (
                <Box
                  key="chat-area"
                  sx={{
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    animation: "fadeIn 0.3s ease-in",
                    "@keyframes fadeIn": {
                      from: { opacity: 0 },
                      to: { opacity: 1 },
                    },
                  }}
                >
                  <Box sx={{ flex: 1, overflow: "auto", p: 2 }}>
                    <ChatArea
                      selectedModels={selectedModels}
                      conversations={conversations}
                      loading={loading}
                      getModelName={getModelName}
                    />
                  </Box>

                  <Box sx={{ borderTop: 1, borderColor: "divider", p: 2 }}>
                    <MessageInput
                      userInput={userInput}
                      handleInputChange={handleInputChange}
                      handleSendMessage={handleSendMessage}
                      handleStopGeneration={handleStopGeneration}
                      loading={loading}
                      selectedModels={selectedModels}
                      uploadedImage={uploadedImage}
                      handleImageUpload={handleImageUpload}
                      handleRemoveImage={handleRemoveImage}
                      availableModels={availableModels}
                      isStreaming={isStreaming}
                    />
                  </Box>
                </Box>
              )}
            </Box>
          </Box>
        </Box>

        <ModelInfoDrawer
          open={modelInfoDrawerOpen}
          onClose={() => setModelInfoDrawerOpen(false)}
          model={selectedModel}
        />
      </Box>
    </Box>
  );
}

