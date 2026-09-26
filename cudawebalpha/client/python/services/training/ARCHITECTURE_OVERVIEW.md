# Training Architecture Overview

## Single Pipeline

Training uses a single linear pipeline: `train_core.run_training(config, task_id, db_path)`.

### `train_model.py` (Entry Point)

**Purpose:** CLI entry point run as a child process from Electron.

**Role:**

- **CLI:** `--task-id`, `--db-path`, `--config` / `--config-file`
- **Dependency check:** torch, transformers, pyarrow
- **SIGTERM:** Pause via `task_state.update_task` (ApiClient)
- **Run:** Calls `run_training(config, task_id, db_path)` from `train_core`
- **Errors:** `output.emit_error` to stdout; `task_state.update_task(status=2)` for UI

### `train_core.py` (Single Pipeline)

**Purpose:** One path: load model → load data → train → save → optional GGUF.

**Flow:**

1. **load_model_and_tokenizer:** Base model → quantize (if enabled) → prepare_for_kbit → LoRA → optional torch.compile
2. **load_and_prepare_data:** resolve_dataset_sources → load_and_validate_dataset → serialize_for_model → TrainingDataset
3. **train:** Hugging Face Trainer; callback calls `emit_progress` and `task_state.update_task`
4. **save_model:** Model and tokenizer to `models_dir/final_model`
5. **convert_to_GGUF:** Optional if config allows

**Task updates:** Only via `task_state.update_task` (ApiClient). No direct SQLite writes for task status from the training process.

---

## Function List

### `train_model.py` Functions

#### 1. `check_dependencies() -> Optional[str]`

**Purpose:** Check if required Python packages are installed and working.

**Functionality:**

- Checks for `torch`, `transformers`, `pyarrow`
- Validates PyArrow native libraries load correctly
- Returns error message if dependencies are missing/broken
- Returns `None` if all dependencies are OK

**Returns:**

- `None` if all dependencies OK
- Error message string if dependencies missing/broken

---

#### 2. `setup_sigterm_handler(db_path: str, task_id: str) -> None`

**Purpose:** Set up SIGTERM signal handler for graceful pause (Unix-like systems only).

**Functionality:**

- Registers SIGTERM handler on Unix-like systems (not Windows)
- On SIGTERM: updates task status to paused (4) in database
- Outputs progress message and exits gracefully
- On Windows: logs that signal handling is not available

**Note:** Windows uses `taskkill` from Electron instead of signals.

---

#### 3. `main() -> None`

**Purpose:** Main entry point for training script.

**Functionality:**

- Parses command-line arguments (`--task-id`, `--db-path`, `--config`, `--config-file`)
- Validates database file exists
- Sets up SIGTERM handler
- Creates `TrainingOrchestrator` instance
- Calls `orchestrator.run()` to start training
- Handles `KeyboardInterrupt` and exceptions
- Updates database with error status on failure
- Exits with appropriate exit codes (0=success, 1=error, 130=interrupted)

---

### `training_service.py` Functions

#### 1. `compute_perplexity(loss) -> Optional[float]`

**Purpose:** Convert loss value to perplexity metric.

**Functionality:**

- Calculates perplexity as `e^loss`
- Caps at `inf` for losses >= 100 to avoid overflow
- Returns `None` if loss is `None`

**Returns:**

- Perplexity value (float) or `float('inf')` or `None`

---

### `TrainingService` Class Methods

#### 1. `__init__(model_info, training_config, db_path, task_id)`

**Purpose:** Initialize training service.

**Functionality:**

- Stores model info, training config, database path, task ID
- Initializes `DatabaseManager` for database operations
- Sets up detail caching (`_cached_detail`)
- Enables debug mode if configured
- Creates models directory for saving trained models

---

#### 2. `_get_cached_detail() -> Dict[str, Any]`

**Purpose:** Get cached task detail, loading from DB if not cached.

**Functionality:**

- Returns cached detail if available
- If not cached, loads from database using `DatabaseManager`
- Parses JSON detail field
- Returns empty dict if loading fails

**Returns:**

- Dictionary of task detail fields

---

#### 3. `_update_detail_in_db(updates: Dict[str, Any], force: bool = False) -> None`

**Purpose:** Update task detail in database with caching and batching.

**Functionality:**

- Updates cached detail dictionary
- Batches updates (writes every 10 updates unless `force=True`)
- Removes `metricsHistory` before saving (not stored in detail)
- Uses `DatabaseManager.update_task()` for single source of truth

**Args:**

- `updates`: Dictionary of fields to update
- `force`: If True, force immediate write (default: False)

---

#### 4. `_flush_detail_cache() -> None`

**Purpose:** Force flush cached detail to database.

**Functionality:**

- Writes cached detail to database immediately
- Removes `metricsHistory` before saving
- Resets dirty flag after successful write

---

#### 5. `prepare_dataset(datasets: List[Dict[str, Any]]) -> tuple`

**Purpose:** Prepare datasets for training with caching support.

**Functionality:**

- Tries to use dataset cache for faster preprocessing (3-4× speedup)
- Formats training examples (chat template or instruction format)
- Splits into train/validation sets based on `validationSplit`
- Detects optimal sequence length based on device and memory
- Creates `TrainingDataset` instances with optional pre-tokenization

**Returns:**

- Tuple of `(train_dataset, val_dataset)`

---

#### 6. `_is_local_path(path: str) -> bool`

**Purpose:** Check if the given path is a local file system path.

**Functionality:**

- Checks if path is absolute
- Checks if path starts with `./` or `../`
- Checks if path exists as local directory
- Returns True if any condition matches

**Returns:**

- `True` if local path, `False` otherwise

---

#### 7. `_validate_local_model(model_path: str) -> bool`

**Purpose:** Validate that a local path contains a valid HuggingFace model.

**Functionality:**

- Checks if path exists and is a directory
- Verifies `config.json` exists
- Checks for model files (`pytorch_model.bin`, `model.safetensors`, etc.)

**Returns:**

- `True` if valid HuggingFace model, `False` otherwise

---

#### 8. `_get_target_modules(model) -> List[str]`

**Purpose:** Automatically detect target modules for LoRA based on model architecture.

**Functionality:**

- Detects LLaMA/Mistral/Qwen/Gemma style (`q_proj`, `k_proj`, `v_proj`, `o_proj`)
- Detects GPT-2 style (`c_attn`, `c_proj`)
- Detects BERT/RoBERTa style (`query`, `key`, `value`)
- Detects T5 style (`q`, `k`, `v`, `o`)
- Falls back to generic Linear layer detection in attention modules
- Returns list of target module names

**Returns:**

- List of target module names for LoRA

**Raises:**

- `ValueError` if no target modules found

---

#### 9. `load_base_model() -> Model`

**Purpose:** Load base model from Ollama or HuggingFace with quantization and LoRA.

**Functionality:**

- Maps Ollama model names to HuggingFace equivalents
- Loads tokenizer (with fallback if `trust_remote_code` fails)
- Detects device (CUDA, MPS, CPU)
- Configures quantization (BitsAndBytes for CUDA, float16 for MPS)
- Sets MPS memory limits if on Apple Silicon
- Loads model with appropriate dtype and device_map
- Applies LoRA adapters using PEFT
- Enables gradient checkpointing if configured
- Compiles model with PyTorch 2.0 if enabled
- Verifies trainable parameters exist

**Returns:**

- Loaded model with LoRA adapters applied

**Raises:**

- `RuntimeError` if model loading fails
- `ValueError` if local model path is invalid

---

#### 10. `find_latest_checkpoint() -> Optional[str]`

**Purpose:** Find the latest checkpoint in the checkpoint directory.

**Functionality:**

- Scans checkpoint directory for `checkpoint-{step}` directories
- Extracts step numbers and sorts by step
- Returns path to latest checkpoint
- Verifies checkpoint has required files (`pytorch_model.bin` or `model.safetensors`, `trainer_state.json`)

**Returns:**

- Path to latest checkpoint directory, or `None` if no checkpoints found

---

#### 11. `cleanup_old_checkpoints(keep_best_n: int = 2, keep_last_n: int = 1) -> None`

**Purpose:** Smart checkpoint cleanup: Keep N best checkpoints (by validation loss) + latest checkpoint.

**Functionality:**

- Finds all checkpoint directories
- Loads validation loss from `trainer_state.json` for each checkpoint
- Keeps latest checkpoint (for resume capability)
- Keeps N-1 best checkpoints by validation loss
- Deletes all other checkpoints
- Logs freed disk space

**Args:**

- `keep_best_n`: Number of best checkpoints to keep (default: 2)
- `keep_last_n`: Number of latest checkpoints to keep (default: 1)

---

#### 12. `_find_optimal_batch_size(model, device_type: str, max_length: int = None) -> int`

**Purpose:** Simplified batch size detection using heuristics.

**Functionality:**

- Uses simple device-based heuristics (no binary search)
- CUDA: returns min(32, configured batch size)
- MPS: returns min(6 if quantized else 4, configured batch size)
- CPU: returns min(4, configured batch size)

**Returns:**

- Optimal batch size for the device

---

#### 13. `find_optimal_learning_rate(model, train_dataset, min_lr=1e-7, max_lr=1e-2, num_steps=100) -> float`

**Purpose:** Find optimal learning rate using learning rate range test.

**Functionality:**

- Updates database to indicate LR finder is starting
- Creates temporary optimizer and LR scheduler
- Runs short training with linearly increasing learning rates
- Records losses and learning rates
- Finds LR with steepest loss decrease
- Returns optimal LR (10× smaller than steepest decrease point)
- Updates database with results

**Returns:**

- Optimal learning rate (float)

---

#### 14. `train_model(model, train_dataset, val_dataset=None, progress_callback=None, resume_from_checkpoint=None) -> Dict`

**Purpose:** Train the model using HuggingFace Trainer.

**Functionality:**

- Sets up diagnostic log file (only in debug mode)
- Tracks logged losses for final average calculation
- Detects device type and adjusts batch size
- Finds optimal learning rate if enabled
- Configures training arguments (batch size, LR, scheduler, etc.)
- Creates `ProgressTrainer` with custom loss computation
- Handles MPS OOM with automatic CPU fallback
- Initializes training phase in database
- Runs training loop
- Calculates final metrics from tracked losses
- Closes diagnostic log file

**Returns:**

- Dictionary with `{'model': model, 'metrics': final_metrics}`

**Raises:**

- `RuntimeError` if training fails

---

#### 15. `save_model(model, final_metrics: Dict[str, Any] = None) -> str`

**Purpose:** Save trained model to filesystem.

**Functionality:**

- Saves model using `model.save_pretrained()`
- Saves tokenizer
- Saves training config with final metrics
- Creates `model_manifest.json` with artifact information
- Updates manifest with GGUF path if available

**Returns:**

- Path to saved model directory

---

#### 16. `_get_model_name() -> str`

**Purpose:** Get model name/identifier.

**Functionality:**

- Returns `modelId` if available
- Falls back to `modelName`
- Returns default `'microsoft/DialoGPT-medium'` if neither available

**Returns:**

- Model name/identifier string

---

### Nested Classes in `TrainingService`

#### `ProgressTrainer` (Nested in `train_model()`)

**Purpose:** Custom Trainer class that extends HuggingFace Trainer with progress tracking.

**Methods:**

##### `__init__(*args, progress_callback=None, tokenizer=None, training_config=None, debug_mode=False, **kwargs)`

**Purpose:** Initialize custom trainer.

**Functionality:**

- Calls parent `Trainer.__init__()`
- Stores progress callback, tokenizer, training config
- Sets debug mode flag
- Initializes `_last_batch_loss` for loss tracking

---

##### `compute_loss(model, inputs, return_outputs=False, **kwargs) -> Tensor`

**Purpose:** Custom loss computation using `loss_computer` module.

**Functionality:**

- Ensures model is in train mode
- Moves all input tensors to model device
- Ensures padding tokens are -100 in labels
- Performs forward pass with gradient enabled
- Handles PyTorch compiler errors (C++ compiler missing)
- Calls `loss_computer.compute_loss()` for actual loss calculation
- Tracks loss for final average calculation
- Writes to diagnostic log file (if debug mode)
- Warns on high loss (>10)

**Returns:**

- Loss tensor (or tuple of (loss, outputs) if `return_outputs=True`)

---

##### `log(logs: Dict[str, float], *args, **kwargs) -> None`

**Purpose:** Custom log method that updates progress callback.

**Functionality:**

- Calls parent `log()` method
- Updates `SpeedTracker` with step information
- Calculates ETA and progress percentage
- Computes perplexity from loss
- Creates enhanced logs dictionary with metrics
- Calls progress callback with enhanced logs
- Updates database via progress callback

---

##### `training_step(model, inputs, num_items_in_batch=None) -> Dict`

**Purpose:** Custom training step with item count tracking.

**Functionality:**

- Calls parent `training_step()` method
- Tracks number of items processed for speed calculation
- Returns training step results

---

## Call Flow

```
Electron Main Process
    ↓
train_model.py (main())
    ↓ (creates)
TrainingOrchestrator
    ↓ (creates)
TrainingService
    ↓ (uses)
DatabaseManager (single source of truth)
```

## Key Differences Summary

| Aspect               | `train_model.py`                   | `training_service.py`                      |
| -------------------- | ---------------------------------- | ------------------------------------------ |
| **Type**             | Standalone script                  | Class-based service                        |
| **Purpose**          | Process entry point                | Core training logic                        |
| **Size**             | ~319 lines                         | ~2727 lines                                |
| **Responsibilities** | Process management, error handling | Model loading, training, progress tracking |
| **Called From**      | Electron main process              | TrainingOrchestrator                       |
| **Database Access**  | Direct (for error status)          | Via DatabaseManager                        |
| **Dependencies**     | Checks dependencies                | Uses dependencies                          |

## Data Flow

1. **Electron** → `train_model.py` (with task_id, db_path, config)
2. **train_model.py** → Creates `TrainingOrchestrator`
3. **TrainingOrchestrator** → Creates `TrainingService`
4. **TrainingService** → Loads model, prepares dataset, trains
5. **TrainingService** → Updates database via `DatabaseManager`
6. **TrainingService** → Saves model to filesystem
7. **TrainingOrchestrator** → Returns results to `train_model.py`
8. **train_model.py** → Exits with status code
