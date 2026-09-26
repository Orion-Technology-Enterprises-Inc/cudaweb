#!/usr/bin/env python3
"""
Artifact management module for training script.
Handles model artifacts, logs, metrics, and manifest files.
"""

import json
import sys
from pathlib import Path
from typing import Dict, List, Any, Optional
from datetime import datetime


class ArtifactManager:
    """Manages training artifacts (logs, metrics, manifests)."""
    
    def __init__(self, model_path: Path, task_id: str, model_info: Dict[str, Any], training_config: Dict[str, Any]):
        """Initialize artifact manager."""
        self.model_path = Path(model_path)
        self.task_id = task_id
        self.model_info = model_info
        self.training_config = training_config
        self.metrics_history_path = self.model_path / 'metrics_history.json'
        self.log_path = self.model_path / 'training_log.txt'
        self.manifest_path = self.model_path / 'model_manifest.json'
        
        # Ensure model path exists
        self.model_path.mkdir(parents=True, exist_ok=True)
    
    def initialize_artifacts(self):
        """Initialize all artifact files at training start."""
        self._initialize_metrics_history()
        self._initialize_training_log()
        self._initialize_model_manifest()
    
    def _initialize_metrics_history(self):
        """Initialize metrics_history.json as empty array."""
        try:
            with open(self.metrics_history_path, 'w') as f:
                json.dump([], f, indent=2)
            print(f"[INFO] Initialized metrics_history.json at: {self.metrics_history_path}", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to initialize metrics_history.json: {e}", file=sys.stderr, flush=True)
    
    def _initialize_training_log(self):
        """Initialize training_log.txt with header."""
        try:
            log_header = f"""Training Log - Task ID: {self.task_id}
Started: {datetime.now().isoformat()}
Base Model: {self.model_info.get('modelName', self.model_info.get('modelId', 'Unknown'))}
Training Config:
{json.dumps(self.training_config, indent=2)}

--- Training Progress ---

"""
            with open(self.log_path, 'w') as f:
                f.write(log_header)
            print(f"[INFO] Initialized training_log.txt at: {self.log_path}", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to initialize training_log.txt: {e}", file=sys.stderr, flush=True)
    
    def _initialize_model_manifest(self):
        """Create initial model_manifest.json."""
        try:
            manifest_data = {
                'taskId': self.task_id,
                'modelPath': str(self.model_path),
                'createdAt': datetime.now().isoformat(),
                'status': 'training',
                'artifacts': {
                    'config': 'training_config.json',
                    'metrics': 'training_metrics.json',
                    'metricsHistory': 'metrics_history.json',
                    'log': 'training_log.txt',
                    'manifest': 'model_manifest.json'
                },
                'metadata': {
                    'baseModel': self.model_info.get('modelName', self.model_info.get('modelId', 'Unknown')),
                    'epochs': self.training_config.get('epochs', 1),
                    'batchSize': self.training_config.get('batchSize', 32),
                    'learningRate': self.training_config.get('learningRate', 0.00002)
                }
            }
            with open(self.manifest_path, 'w') as f:
                json.dump(manifest_data, f, indent=2)
            print(f"[INFO] Initialized model_manifest.json at: {self.manifest_path}", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to initialize model_manifest.json: {e}", file=sys.stderr, flush=True)
    
    def save_metrics_history(self, metrics_history: List[Dict[str, Any]]):
        """Save metrics history incrementally to file (atomic write)."""
        try:
            # Use atomic write (write to temp file, then rename) to prevent corruption
            temp_path = self.metrics_history_path.with_suffix('.tmp')
            with open(temp_path, 'w') as f:
                json.dump(metrics_history, f, indent=2)
            temp_path.replace(self.metrics_history_path)
        except Exception as e:
            print(f"[WARN] Failed to save metrics history to file: {e}", file=sys.stderr, flush=True)
    
    def append_training_log(self, epoch: int, total_epochs: int, step: int, loss: float, metrics: Dict[str, Any]):
        """Append entry to training log file."""
        try:
            log_entry = f"[{datetime.now().isoformat()}] Epoch {epoch:.2f}/{total_epochs}, Step {step}, Loss: {loss:.4f}"
            if metrics.get('eval_loss'):
                log_entry += f", Val Loss: {metrics.get('eval_loss'):.4f}"
            if metrics.get('learning_rate'):
                log_entry += f", LR: {metrics.get('learning_rate'):.6f}"
            log_entry += "\n"
            with open(self.log_path, 'a') as f:
                f.write(log_entry)
                f.flush()  # Ensure data is persisted immediately
        except Exception as e:
            print(f"[WARN] Failed to append to training log: {e}", file=sys.stderr, flush=True)
    
    def finalize_artifacts(self, final_metrics: Dict[str, Any], final_detail: Dict[str, Any], db_path: str):
        """Finalize all artifacts at training completion."""
        self._finalize_metrics_history(final_detail.get('metricsHistory', []))
        self._finalize_training_log(final_detail, final_metrics)
        self._update_model_manifest(final_detail, final_metrics)
        self._save_centralized_log(final_detail, final_metrics, db_path)
    
    def _finalize_metrics_history(self, metrics_history: List[Dict[str, Any]]):
        """Finalize metrics_history.json with final state."""
        try:
            # Use atomic write
            temp_path = self.metrics_history_path.with_suffix('.tmp')
            with open(temp_path, 'w') as f:
                json.dump(metrics_history, f, indent=2)
            temp_path.replace(self.metrics_history_path)
            print(f"[INFO] Finalized metrics_history.json", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to finalize metrics_history.json: {e}", file=sys.stderr, flush=True)
    
    def _finalize_training_log(self, final_detail: Dict[str, Any], final_metrics: Dict[str, Any]):
        """Finalize training_log.txt with completion summary."""
        try:
            completion_summary = f"""
--- Training Complete ---
Completed: {datetime.now().isoformat()}
Final Loss: {final_detail.get('final_loss', 'N/A')}
Validation Loss: {final_detail.get('eval_loss', 'N/A')}
Model Path: {self.model_path}
All Metrics: {json.dumps(final_metrics, indent=2)}
Training Config: {json.dumps(self.training_config, indent=2)}
"""
            with open(self.log_path, 'a') as f:
                f.write(completion_summary)
                f.flush()
            print(f"[INFO] Finalized training_log.txt", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to finalize training_log.txt: {e}", file=sys.stderr, flush=True)
    
    def _update_model_manifest(self, final_detail: Dict[str, Any], final_metrics: Dict[str, Any]):
        """Update model_manifest.json with final metadata."""
        try:
            if self.manifest_path.exists():
                with open(self.manifest_path, 'r') as f:
                    manifest_data = json.load(f)
            else:
                manifest_data = {}
            
            # Calculate training duration if we have start time
            training_duration = None
            if 'createdAt' in manifest_data:
                try:
                    start_time = datetime.fromisoformat(manifest_data['createdAt'])
                    duration = datetime.now() - start_time
                    training_duration = str(duration)
                except:
                    pass
            
            manifest_data.update({
                'status': 'completed',
                'completedAt': datetime.now().isoformat(),
                'metadata': {
                    **manifest_data.get('metadata', {}),
                    'trainingDuration': training_duration,
                    'finalLoss': final_detail.get('final_loss'),
                    'validationLoss': final_detail.get('eval_loss'),
                    'finalMetrics': final_metrics
                }
            })
            
            with open(self.manifest_path, 'w') as f:
                json.dump(manifest_data, f, indent=2)
            print(f"[INFO] Updated model_manifest.json with final metadata", file=sys.stderr, flush=True)
        except Exception as e:
            print(f"[WARN] Failed to update model_manifest.json: {e}", file=sys.stderr, flush=True)
    
    def _save_centralized_log(self, final_detail: Dict[str, Any], final_metrics: Dict[str, Any], db_path: str):
        """Save to centralized logs directory for backup."""
        try:
            log_dir = Path(db_path).parent / 'training_logs'
            log_dir.mkdir(parents=True, exist_ok=True)
            log_file = log_dir / f'training_{self.task_id}_{datetime.now().strftime("%Y%m%d_%H%M%S")}.log'
            
            log_entries = [
                f"[TRAINING COMPLETE] Task ID: {self.task_id}",
                f"[TRAINING COMPLETE] Final Loss: {final_detail.get('final_loss', 'N/A')}",
                f"[TRAINING COMPLETE] Validation Loss: {final_detail.get('eval_loss', 'N/A')}",
                f"[TRAINING COMPLETE] Model Path: {self.model_path}",
                f"[TRAINING COMPLETE] All Metrics: {json.dumps(final_metrics, indent=2)}",
                f"[TRAINING COMPLETE] Training Config: {json.dumps(self.training_config, indent=2)}"
            ]
            
            # Write to centralized log file
            with open(log_file, 'w') as f:
                f.write('\n'.join(log_entries))
                f.write('\n')
            print(f"[INFO] Training log saved to: {log_file}", file=sys.stderr, flush=True)
            
            # Also print to stderr
            for entry in log_entries:
                print(entry, file=sys.stderr, flush=True)
        except Exception as log_error:
            print(f"[WARN] Failed to write training log: {log_error}", file=sys.stderr, flush=True)
    
    def get_artifact_paths(self) -> Dict[str, str]:
        """Get paths to all artifact files."""
        return {
            'config': str(self.model_path / 'training_config.json'),
            'metrics': str(self.model_path / 'training_metrics.json'),
            'metricsHistory': str(self.metrics_history_path),
            'log': str(self.log_path),
            'manifest': str(self.manifest_path)
        }
