# How Model Training Works - Step by Step

## Overview

This document explains the actual flow of how a model gets trained in this system, from start to finish.

---

## High-Level Flow

```
User clicks "Start Training" in UI
    ↓
Electron Main Process spawns Python child process
    ↓
train_model.py (entry point)
    ↓
TrainingOrchestrator (coordinates everything)
    ↓
TrainingService (does the actual training)
    ↓
Model is trained and saved
```

---

## Detailed Step-by-Step Process

### Phase 1: User Initiates Training

1. **User clicks "Start Training"** in the Electron UI
2. **Electron main process** receives the request
3. **Electron spawns a Python child process** with:
   - Task ID (unique identifier for this training job)
   - Database path (where training progress is stored)
   - Training configuration (model, datasets, hyperparameters)

---

### Phase 2: Entry Point (`train_model.py`)

**What happens:**

1. **`main()` function starts**
   - Parses command-line arguments
   - Validates database file exists
   - Sets up signal handlers (for pause/resume on Unix)

2. **`check_dependencies()` runs**
   - Checks if `torch`, `transformers`, `pyarrow` are installed
   - Validates PyArrow native libraries work
   - Exits with error if dependencies missing

3. **Creates `TrainingOrchestrator`**
   - Passes task_id, db_path, and config
   - Calls `orchestrator.run()`

---

### Phase 3: Orchestration (`TrainingOrchestrator`)

**What happens:**

1. **Validates setup**
   - Checks that datasets exist
   - Verifies model configuration

2. **Loads datasets**
   - Reads dataset files from disk
   - Parses JSON/CSV files
   - Combines multiple datasets if needed

3. **Creates `TrainingService`**
   - Initializes with model info, training config, database path

4. **Loads the base model**
   - Downloads from HuggingFace (if needed)
   - Applies quantization (if enabled)
   - Applies LoRA adapters (for efficient fine-tuning)

5. **Prepares dataset**
   - Formats examples (chat template or instruction format)
   - Tokenizes text into model inputs
   - Splits into train/validation sets

6. **Starts training**
   - Calls `training_service.train_model()`

---

### Phase 4: Actual Training (`TrainingService.train_model()`)

**What happens:**

1. **Sets up training configuration**
   - Detects device (CUDA GPU, MPS Apple Silicon, or CPU)
   - Determines optimal batch size
   - Finds optimal learning rate (if enabled)
   - Configures training arguments

2. **Creates custom `ProgressTrainer`**
   - Extends HuggingFace `Trainer` class
   - Adds progress tracking
   - Custom loss computation

3. **Training loop starts** (this is where the magic happens!)

   For each training step:
   
   a. **Load a batch of data**
      - Get next batch from dataset
      - Tokenize and pad sequences
      - Move to GPU/device
   
   b. **Forward pass**
      - Model processes input tokens
      - Generates predictions (logits)
      - Computes loss (how wrong predictions are)
   
   c. **Backward pass**
      - Calculates gradients (how to adjust model weights)
      - Updates model weights using optimizer
      - Applies gradient clipping (prevents exploding gradients)
   
   d. **Update progress**
      - Calculates ETA (estimated time remaining)
      - Updates database with progress
      - Sends progress to Electron via stdout (JSON)

4. **Periodic checkpoints**
   - Saves model state every 500 steps
   - Allows resuming if training crashes
   - Keeps only best checkpoints (by validation loss)

5. **Validation** (if validation set exists)
   - Tests model on validation set
   - Calculates validation loss
   - Used to detect overfitting

6. **Training completes**
   - Calculates final metrics (average loss, perplexity)
   - Returns trained model

---

### Phase 5: Save Model (`TrainingService.save_model()`)

**What happens:**

1. **Saves model files**
   - Model weights (`pytorch_model.bin` or `model.safetensors`)
   - Model configuration (`config.json`)
   - Tokenizer files (`tokenizer.json`, `vocab.json`)

2. **Saves metadata**
   - Training configuration
   - Final metrics (loss, perplexity)
   - Model manifest

3. **Optional: Convert to GGUF**
   - Converts PyTorch model to GGUF format
   - Used for inference with llama.cpp

---

### Phase 6: Finalization

**What happens:**

1. **Updates database**
   - Sets task status to "completed" (1)
   - Stores final metrics
   - Saves model path

2. **Cleans up**
   - Removes old checkpoints (keeps only best ones)
   - Closes diagnostic log files

3. **Returns results**
   - Model path
   - GGUF path (if converted)
   - Final metrics

4. **Electron receives results**
   - Updates UI with completion status
   - Shows final metrics
   - Enables "Use Model" button

---

## Key Components Explained

### What is LoRA?

**LoRA (Low-Rank Adaptation)** is a technique that:
- Only trains a small set of additional weights (adapters)
- Keeps the base model frozen (not modified)
- Makes training 10-100× faster and uses less memory
- Produces smaller model files (just the adapters)

**Example:**
- Base model: 7 billion parameters (13 GB)
- LoRA adapters: 4 million parameters (16 MB)
- You only train the 16 MB adapters!

---

### What is Quantization?

**Quantization** reduces model precision to save memory:
- Full precision: 32-bit floats (4 bytes per parameter)
- Quantized: 8-bit or 4-bit integers (1 byte or 0.5 bytes per parameter)

**Example:**
- 7B model at full precision: ~28 GB RAM
- 7B model at 4-bit: ~4 GB RAM

---

### What is Gradient Checkpointing?

**Gradient Checkpointing** trades compute for memory:
- Normally: Stores all intermediate activations (uses lots of memory)
- With checkpointing: Recomputes activations during backward pass (uses less memory, slightly slower)

**Result:** Can train larger models with same memory

---

### What is the Progress Callback?

**Progress Callback** is how training progress reaches the UI:

1. **During training:**
   - `ProgressTrainer.log()` called every few steps
   - Calculates: loss, ETA, progress percentage, perplexity
   - Updates database via `_update_detail_in_db()`
   - Also outputs JSON to stdout for Electron

2. **Electron reads stdout:**
   - Parses JSON progress updates
   - Updates UI in real-time
   - Shows progress bar, ETA, current loss

---

## Training Configuration Example

```json
{
  "modelInfo": {
    "modelId": "microsoft/DialoGPT-medium"
  },
  "trainingConfig": {
    "epochs": 3,
    "batchSize": 32,
    "learningRate": 0.00002,
    "maxLength": 512,
    "useLoRA": true,
    "loraRank": 16,
    "useQuantization": false,
    "autoOptimizeBatchSize": true
  },
  "datasetIds": ["dataset-123"],
  "validationSplit": 0.1
}
```

---

## Database Updates During Training

The database is updated with:

1. **Phase changes:**
   - `"preparing"` → `"loading_model"` → `"training"` → `"saving"` → `"completed"`

2. **Progress updates:**
   - `progressStep`: Current step number
   - `totalSteps`: Total steps needed
   - `progressPercentage`: 0-100%
   - `eta`: Estimated time remaining
   - `loss`: Current training loss
   - `perplexity`: Current perplexity

3. **Status codes:**
   - `0`: Processing
   - `1`: Completed
   - `2`: Failed
   - `3`: Cancelled
   - `4`: Paused

---

## Error Handling

**If training fails:**

1. **Exception caught** in `train_model.py`
2. **Error logged** to stderr and stdout (JSON)
3. **Database updated** with:
   - Status: `2` (Failed)
   - Error message
   - Stack trace
4. **Process exits** with code `1`
5. **Electron receives error** and shows in UI

---

## Resume Training

**If training is paused or crashes:**

1. **Checkpoint saved** every 500 steps
2. **On resume:**
   - Finds latest checkpoint
   - Loads model state from checkpoint
   - Resumes from that step
   - Continues training

---

## Summary

**Training is essentially:**

1. **Load a pre-trained model** (like GPT, LLaMA, etc.)
2. **Prepare your data** (format and tokenize)
3. **Train the model** by:
   - Showing it examples
   - Measuring how wrong it is (loss)
   - Adjusting weights to be less wrong (gradient descent)
   - Repeating thousands of times
4. **Save the fine-tuned model**

The system handles all the complexity (device detection, memory management, progress tracking, error handling) so you just need to provide:
- A model
- Training data
- Configuration

And it does the rest! 🚀
