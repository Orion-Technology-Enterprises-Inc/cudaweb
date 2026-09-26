# Trained Models Page - Current Behavior Analysis

## Overview

The Trained Models page (`/trained-models`) allows users to:
1. View all trained models (fine-tuned LLMs converted to GGUF format)
2. Load/unload models into Ollama
3. Chat with loaded models
4. View model metadata and information

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           Frontend (React/Next.js)                          │
├─────────────────────────────────────────────────────────────────────────────┤
│  app/trained-models/page.js          - Main page component                  │
│  components/trained-models/          - UI components                        │
│    ├── ModelSidebar.js               - Left sidebar with model list         │
│    ├── ChatHeader.js                 - Selected model info header           │
│    ├── EmptyChatState.js             - Empty state when no model selected   │
│    └── ModelInfoDrawer.js            - Model details drawer                 │
│  hooks/                                                                     │
│    ├── useModelAutoLoad.js           - Model loading into Ollama            │
│    └── useModelPlayground.js         - Chat functionality                   │
│  lib/store.js                        - Jotai atoms for state management     │
├─────────────────────────────────────────────────────────────────────────────┤
│                           API Routes (Next.js)                              │
├─────────────────────────────────────────────────────────────────────────────┤
│  app/api/trained-models/route.js     - GET: Scan for trained models         │
│  app/api/trained-models/load/route.js    - POST: Load model into Ollama     │
│  app/api/trained-models/unload/route.js  - POST: Unload model from Ollama   │
├─────────────────────────────────────────────────────────────────────────────┤
│                           Python Backend                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│  python/services/test_trained_models.py  - Model scanning & Ollama loading  │
│  python/services/path_utils.py           - Path resolution utilities        │
└─────────────────────────────────────────────────────────────────────────────┘
```

---

## Data Flow

### 1. Model Discovery Flow

```
User opens /trained-models
         │
         ▼
┌─────────────────────────────────────┐
│  fetchTrainedModels() called        │
│  (on mount + every 30 seconds)      │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  GET /api/trained-models            │
│  - Writes temp Python script        │
│  - Executes with system Python      │
│  - Parses JSON output               │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  Python: scan_trained_models()      │
│  - Gets user data directory         │
│  - Scans models/trained/{task_id}/  │
│  - Reads model_manifest.json        │
│  - Finds GGUF files                 │
│  - Returns model metadata list      │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  API adds sync status               │
│  - Fetches Ollama /api/tags         │
│  - Checks if each model is loaded   │
│  - Checks if GGUF file exists       │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  Frontend: setModels(data.models)   │
│  - Triggers fetchAvailableModels()  │
│  - Updates UI                       │
└─────────────────────────────────────┘
```

### 2. Available Models Aggregation Flow

```
models state changes (from fetchTrainedModels)
         │
         ▼
┌─────────────────────────────────────┐
│  fetchAvailableModels() called      │
│  (also every 5 seconds for Ollama)  │
└─────────────────────────────────────┘
         │
         ├──────────────────────────────────────────┐
         ▼                                          ▼
┌─────────────────────────┐          ┌─────────────────────────┐
│  Get from localStorage  │          │  Fetch from Ollama      │
│  (modelConfigListAtom)  │          │  GET /api/tags          │
│  - Persisted models     │          │  - Currently loaded     │
│  - User configurations  │          │  - All Ollama models    │
└─────────────────────────┘          └─────────────────────────┘
         │                                          │
         ▼                                          ▼
┌─────────────────────────┐          ┌─────────────────────────┐
│  Filter & migrate       │          │  Match with trained     │
│  - Remove deleted       │          │  - Find matching by ID  │
│  - Add isTrained flag   │          │  - Add metadata         │
│  - Enrich metadata      │          │  - Set display names    │
└─────────────────────────┘          └─────────────────────────┘
         │                                          │
         └──────────────┬───────────────────────────┘
                        ▼
              ┌─────────────────────┐
              │  Merge & dedupe     │
              │  - Combine lists    │
              │  - Remove duplicates│
              │  - Filter valid     │
              └─────────────────────┘
                        │
                        ▼
              ┌─────────────────────┐
              │  setAvailableModels │
              │  setModelConfigList │
              │  (if changed)       │
              └─────────────────────┘
```

### 3. Model Loading Flow

```
User clicks "Load" button on unloaded model
         │
         ▼
┌─────────────────────────────────────┐
│  handleLoadModelFromSelector()      │
│  - Sets loadingModelId state        │
│  - Shows toast notification         │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  useModelAutoLoad.loadModel()       │
│  - Validates gguf_path exists       │
│  - Sets loading state in atom       │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  POST /api/trained-models/load      │
│  Body: {                            │
│    model_id,                        │
│    gguf_path,                       │
│    task_id,                         │
│    base_model                       │
│  }                                  │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  Python: load_model_into_ollama()   │
│  1. Verify GGUF file exists         │
│  2. Get chat template for base model│
│  3. Create Modelfile content        │
│  4. Try Ollama API create           │
│  5. Fallback to CLI if API fails    │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  On success:                        │
│  - refreshOllamaModels()            │
│  - onLoadSuccess callback           │
│  - Auto-select loaded model         │
│  - Show success toast               │
└─────────────────────────────────────┘
```

### 4. Model Selection & Chat Flow

```
User selects model (or auto-selected after load)
         │
         ▼
┌─────────────────────────────────────┐
│  handleModelSelection()             │
│  - Updates selectedModels state     │
│  - Limits to max 3 models           │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  UI Updates:                        │
│  - ChatHeader shows selected model  │
│  - Chat area becomes visible        │
│  - Empty state hidden               │
└─────────────────────────────────────┘
         │
         ▼ (User sends message)
┌─────────────────────────────────────┐
│  useModelPlayground.handleSend()    │
│  - Gets model config from atom      │
│  - Builds messages array            │
│  - Sends to /api/chat/stream        │
└─────────────────────────────────────┘
         │
         ▼
┌─────────────────────────────────────┐
│  Streaming response handling        │
│  - Processes <think> tags           │
│  - Updates conversation state       │
│  - Throttles UI updates (50ms)      │
└─────────────────────────────────────┘
```

---

## State Management

### Jotai Atoms (lib/store.js)

| Atom | Type | Storage | Purpose |
|------|------|---------|---------|
| `modelConfigListAtom` | Array | localStorage | Persisted list of all model configurations |
| `selectedModelInfoAtom` | Object | localStorage | Currently selected model details |
| `modelLoadingStatesAtom` | Object | memory | Which models are currently loading |
| `recentlyUsedModelsAtom` | Array | localStorage | Recently used model IDs |
| `loadedOllamaModelsAtom` | Array | memory | Models currently loaded in Ollama |

### Component State (page.js)

| State | Initial | Purpose |
|-------|---------|---------|
| `models` | `[]` | Trained models from API (scan results) |
| `loadingModels` | `true` | Whether initial model fetch is in progress |
| `availableModels` | `[]` | Merged list for display (trained + Ollama) |
| `selectedModels` | `[]` | Currently selected model IDs (max 3) |
| `loadingModelId` | `null` | Model currently being loaded |
| `unloadingModelId` | `null` | Model currently being unloaded |
| `searchQuery` | `""` | Search filter for model list |
| `refreshingModels` | `false` | Manual refresh in progress |
| `sidebarExpanded` | `true` | Main sidebar visibility |
| `modelInfoDrawerOpen` | `false` | Model details drawer visibility |

---

## Model Data Structures

### Trained Model (from Python scan)

```javascript
{
  task_id: "abc123-def456",           // Training task ID
  model_id: "abc123-def456",          // Usually same as task_id
  model_name: "Qwen/Qwen2.5-3B (Trained)", // Human-readable name
  base_model: "Qwen/Qwen2.5-3B-Instruct",  // Original HuggingFace model
  model_path: "/path/to/models/trained/abc123/final_model",
  gguf_path: "/path/to/models/trained/abc123/final_model/gguf/model-Q4_K_M.gguf",
  has_gguf: true,                     // Whether GGUF conversion completed
  created_at: "2024-01-15T10:30:00Z",
  updated_at: "2024-01-15T11:00:00Z",
  syncStatus: {
    onDisk: true,                     // GGUF file exists
    inOllama: false                   // Currently loaded in Ollama
  }
}
```

### Available Model (merged for UI)

```javascript
{
  id: "trained-abc123-qwen25-3b",     // Ollama model name
  modelId: "trained-abc123-qwen25-3b",
  modelName: "Qwen/Qwen2.5-3B (Trained)",
  providerId: "ollama",
  providerName: "Ollama",
  type: "text",
  endpoint: "http://127.0.0.1:11434/api",
  apiKey: "",
  status: 1,
  // Extended fields for trained models:
  isTrained: true,
  baseModel: "Qwen/Qwen2.5-3B-Instruct",
  taskId: "abc123-def456",
  createdAt: "2024-01-15T10:30:00Z",
  updatedAt: "2024-01-15T11:00:00Z",
  ggufPath: "/path/to/gguf/file.gguf",
  quantization: "Q4_K_M",
  fileSize: 2147483648  // bytes
}
```

---

## Model Matching Logic

The system uses multiple strategies to match models across different sources:

### 1. Exact Match
```javascript
normalizeModelId(modelId) === normalizeModelId(trainedModel.model_id)
// normalizeModelId: lowercase + remove ":latest" suffix
```

### 2. Task ID Match
```javascript
// Match first 8 characters of task_id
modelId.includes(taskId.substring(0, 8))
```

### 3. Partial Model ID Match
```javascript
// Match first 20 characters
modelId.includes(trainedModelId.substring(0, 20))
// OR
trainedModelId.includes(modelId.substring(0, 20))
```

### 4. Base Model Match
```javascript
// For models starting with "trained-"
// Match significant parts of base model name
// e.g., "qwen", "3b", "instruct"
```

### 5. Path Match
```javascript
// When Ollama name is a file path
// Compare against model_path or gguf_path
```

---

## File System Structure

### Models Directory (User Data)

```
~/Library/Application Support/cudaweb/  (macOS)
├── models/
│   └── trained/
│       └── {task_id}/
│           ├── final_model/
│           │   ├── model_manifest.json      # Model metadata
│           │   ├── training_config.json     # Training parameters
│           │   ├── adapter_model.safetensors
│           │   ├── tokenizer.json
│           │   └── gguf/
│           │       └── model-Q4_K_M.gguf    # Converted GGUF file
│           └── checkpoints/                  # Training checkpoints
└── db.sqlite                                 # Task database
```

### model_manifest.json Structure

```json
{
  "taskId": "abc123-def456",
  "modelPath": "/path/to/final_model",
  "createdAt": "2024-01-15T10:30:00Z",
  "updatedAt": "2024-01-15T11:00:00Z",
  "metadata": {
    "baseModel": "Qwen/Qwen2.5-3B-Instruct"
  },
  "artifacts": {
    "gguf": "gguf/model-Q4_K_M.gguf"
  },
  "model_info": {
    "modelId": "Qwen/Qwen2.5-3B-Instruct",
    "modelName": "Qwen2.5-3B-Instruct"
  },
  "training_config": {
    "epochs": 3,
    "learning_rate": 2e-4,
    "batch_size": 4
  }
}
```

---

## Refresh Intervals

| What | Interval | Trigger |
|------|----------|---------|
| Trained models scan | 30 seconds | `TRAINED_MODELS_REFRESH_INTERVAL` |
| Ollama models refresh | 5 seconds | `OLLAMA_REFRESH_INTERVAL` |
| Window focus | On focus | `window.focus` event |

---

## Ollama Integration

### Creating a Model

The system creates Ollama models using a Modelfile:

```
FROM /absolute/path/to/model.gguf

TEMPLATE """{{ if .System }}<|im_start|>system
{{ .System }}<|im_end|>
{{ end }}{{ if .Prompt }}<|im_start|>user
{{ .Prompt }}<|im_end|>
{{ end }}<|im_start|>assistant
"""

PARAMETER stop "<|im_end|>"
PARAMETER stop "<|im_start|>"
PARAMETER temperature 0.7
PARAMETER repeat_penalty 1.2
```

### Template Selection

Templates are selected based on base model family:

| Base Model | Template Style |
|------------|----------------|
| Qwen/Qwen2/Qwen3 | ChatML (`<\|im_start\|>`, `<\|im_end\|>`) |
| TinyLlama/Zephyr | ChatML variant (`<\|system\|>`, `</s>`) |
| Phi | Phi-style (`<\|system\|>`, `<\|end\|>`) |
| Gemma | Turn-based (`<start_of_turn>`, `<end_of_turn>`) |
| Llama/Mistral | Llama-style (`[INST]`, `[/INST]`) |
| Unknown | Alpaca-style (`### Instruction:`, `### Response:`) |

### API Endpoints Used

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/tags` | GET | List loaded models |
| `/api/create` | POST | Create model from Modelfile |
| `/api/delete` | DELETE | Remove model |
| `/api/chat` | POST | Chat completion |

---

## UI Components Behavior

### ModelSidebar

- Groups models into "LOADED & READY" and "NOT LOADED" sections
- Shows model name, base model, timestamp, file size
- Load button for unloaded models
- Unload button for loaded models
- Search filtering
- Collapsible on desktop
- Drawer on mobile

### EmptyChatState

- Shown when no model is selected
- Displays available trained models as quick-select cards
- Shows "Go to Train page" link if no models exist
- Loading skeleton during fetch

### ChatHeader

- Shows selected model name and provider
- Info button opens ModelInfoDrawer
- Clear chat button

### ModelInfoDrawer

- Displays detailed model information
- Base model, task ID, paths
- Creation/update timestamps
- Quantization, file size

---

## Error Handling

### API Errors

```javascript
// Trained models API
if (!data.success) {
  toast.error(`Failed to load trained models: ${data.error || "Unknown error"}`);
}

// Load model API
if (!response.success) {
  toast.error(`Failed to load model: ${errorMsg}`);
}
```

### Python Script Errors

```python
except Exception as e:
    import traceback
    error_msg = f"{str(e)}\\n{traceback.format_exc()}"
    print(json.dumps({"error": error_msg}), file=sys.stderr)
    sys.exit(1)
```

### Ollama Connection Errors

- Checks Ollama availability before operations
- Falls back to CLI if API fails
- Returns empty list if Ollama is unavailable

---

## Known Limitations

1. **Single model selection for chat** - Only one model can be chatted with at a time (though up to 3 can be selected)

2. **No real-time sync** - Model list updates on interval, not in real-time

3. **Path dependencies** - GGUF paths are absolute, breaking on system changes

4. **No model versioning** - No way to track model versions or compare

5. **Memory management** - No indication of memory usage or limits

6. **No batch operations** - Can't load/unload multiple models at once efficiently

---

## Configuration

### Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `OLLAMA_ENDPOINT` | `http://127.0.0.1:11434` | Ollama API base URL |

### Constants (page.js)

```javascript
const SIDEBAR_STORAGE_KEY = "sidebar-expanded";
const TRAINED_MODELS_REFRESH_INTERVAL = 30000;  // 30 seconds
const OLLAMA_REFRESH_INTERVAL = 5000;           // 5 seconds
const OLLAMA_ENDPOINT_DEFAULT = "http://127.0.0.1:11434/api";
const TASK_ID_MATCH_LENGTH = 8;
const MODEL_ID_PARTIAL_MATCH_LENGTH = 20;
const BASE_MODEL_MIN_PARTS_LENGTH = 2;
const MIN_MATCHING_PARTS = 2;
```

---

## Debugging Tips

### Check Python Path Resolution

```bash
# In terminal, run the scan script manually
cd cudaweb-client
python3 python/services/test_trained_models.py
```

### Check Ollama Models

```bash
# List all models
ollama list

# Check specific model
ollama show trained-abc123-model
```

### Check User Data Directory

```javascript
// In browser console
console.log(await fetch('/api/trained-models').then(r => r.json()))
```

### Check Jotai Atoms

```javascript
// In React DevTools or console
// Look for modelConfigListAtom in localStorage
JSON.parse(localStorage.getItem('modelConfigList'))
```
