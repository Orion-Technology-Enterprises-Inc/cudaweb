# Training Package

This package contains the single-pipeline training flow for model fine-tuning.

## Structure

```
training/
├── __init__.py              # Package initialization
├── train_core.py            # Single pipeline: run_training, load model/data, train, save, optional GGUF
├── output.py                # emit_progress, emit_error (stdout JSON for Electron)
├── task_state.py            # update_task (ApiClient), get_datasets (DB reads)
├── dataset.py               # resolve_dataset_sources, load_and_validate_dataset, serialize_for_model, TrainingDataset
├── database_manager.py      # Database operations, get_datasets_from_db
├── data_collator.py         # CustomDataCollatorForLanguageModeling
├── loss_computer.py         # compute_loss
├── speed_tracker.py         # ETA/speed for progress
├── api_client.py            # ApiClient for task updates
├── dataset_loader.py        # Legacy dataset loading (not used by run_training)
└── artifact_manager.py      # Artifact management (offline; not in pipeline)
```

Entry point: `train_model.py` in parent directory (`python/services/`).

## Single pipeline

`train_core.run_training(config, task_id, db_path)`:

1. Load model and tokenizer (base → quantize if enabled → prepare_for_kbit → LoRA → optional torch.compile)
2. Load and prepare data (resolve_dataset_sources → load_and_validate_dataset → serialize_for_model → TrainingDataset)
3. Train (Trainer with progress callback → emit_progress + task_state.update_task)
4. Save model and tokenizer
5. Optional: convert_to_GGUF

Task updates go only through `task_state.update_task` (ApiClient). Progress is emitted via `output.emit_progress`.

## Usage

```python
from training.train_core import run_training

result = run_training(config, task_id, db_path)
# result: { "model_path": str, "gguf_path": str | None, "final_metrics": dict }
```

## Imports

Core modules use relative imports:

```python
from .output import emit_progress, emit_error
from .task_state import update_task
from .database_manager import DatabaseManager, get_datasets_from_db
```
