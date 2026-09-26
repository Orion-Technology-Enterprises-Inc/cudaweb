"""
Training package for model fine-tuning.

Single pipeline: train_core.run_training.
- train_core: run_training, load_model_and_tokenizer, load_and_prepare_data, train, save_model
- output: emit_progress, emit_error
- task_state: update_task, get_datasets
- dataset: resolve_dataset_sources, load_and_validate_dataset, serialize_for_model, TrainingDataset
- database_manager: Database operations, get_datasets_from_db
- data_collator, loss_computer: used by train_core
"""

__all__ = [
    'DatabaseManager',
    'ArtifactManager',
]
