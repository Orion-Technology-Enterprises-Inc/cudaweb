"""
Disk cleanup service for managing training artifacts (models, checkpoints, etc.)
"""

import os
import sys
import json
import sqlite3
from pathlib import Path
from typing import Dict, List, Any, Optional
from datetime import datetime, timedelta
import shutil


class DiskCleanupService:
    """Service for cleaning up old training artifacts to save disk space."""
    
    def __init__(self, db_path: str, models_base_dir: Optional[Path] = None):
        """
        Initialize disk cleanup service.
        
        Args:
            db_path: Path to SQLite database
            models_base_dir: Base directory for trained models (optional)
        """
        self.db_path = db_path
        
        # Get models directory from path_utils if available
        if models_base_dir:
            self.models_base_dir = models_base_dir
        else:
            try:
                from path_utils import get_primary_trained_models_dir
                self.models_base_dir = get_primary_trained_models_dir()
            except ImportError:
                # Fallback - check CUDAWEB_USER_DATA env var first
                env_path = os.environ.get('CUDAWEB_USER_DATA')
                if env_path:
                    self.models_base_dir = Path(env_path) / 'models' / 'trained'
                else:
                    # Ultimate fallback to default location
                    self.models_base_dir = Path.home() / '.cudaweb' / 'models' / 'trained'
        
        self.models_base_dir.mkdir(parents=True, exist_ok=True)
    
    def cleanup_failed_trainings(self, max_age_days: int = 7) -> Dict[str, Any]:
        """
        Delete checkpoints/models from failed trainings older than N days.
        
        Args:
            max_age_days: Delete artifacts from failed trainings older than this (default: 7)
            
        Returns:
            Dictionary with cleanup statistics
        """
        result = {
            'deleted_tasks': [],
            'freed_space_gb': 0.0,
            'deleted_count': 0
        }
        
        try:
            conn = sqlite3.connect(self.db_path)
            cursor = conn.cursor()
            
            # Find failed training tasks older than max_age_days
            cutoff_date = (datetime.now() - timedelta(days=max_age_days)).isoformat()
            
            cursor.execute("""
                SELECT id, endTime, note 
                FROM Task 
                WHERE taskType = 'model-training' 
                AND status = 2 
                AND (endTime IS NULL OR endTime < ?)
            """, (cutoff_date,))
            
            failed_tasks = cursor.fetchall()
            conn.close()
            
            for task_id, end_time, note_json in failed_tasks:
                try:
                    # Get model path from note
                    note = json.loads(note_json) if note_json else {}
                    model_path = note.get('modelPath')
                    
                    if not model_path:
                        # Try to find model directory by task_id
                        task_model_dir = self.models_base_dir / task_id
                        if task_model_dir.exists():
                            model_path = str(task_model_dir)
                    
                    if model_path and os.path.exists(model_path):
                        # Calculate size before deletion
                        model_size = sum(
                            f.stat().st_size for f in Path(model_path).rglob('*') if f.is_file()
                        )
                        result['freed_space_gb'] += model_size / (1024 ** 3)
                        
                        # Delete the model directory
                        shutil.rmtree(model_path)
                        result['deleted_tasks'].append(task_id)
                        result['deleted_count'] += 1
                        
                        print(f"[DiskCleanup] Deleted failed training: {task_id} ({model_size / (1024**3):.2f} GB)", 
                              file=sys.stderr, flush=True)
                except Exception as e:
                    print(f"[DiskCleanup] Failed to cleanup task {task_id}: {e}", file=sys.stderr, flush=True)
            
        except Exception as e:
            print(f"[DiskCleanup] Error during failed training cleanup: {e}", file=sys.stderr, flush=True)
        
        return result
    
    def cleanup_old_models(self, keep_last_n: int = 5, max_age_days: int = 30) -> Dict[str, Any]:
        """
        Delete old completed training models.
        
        Args:
            keep_last_n: Keep the last N completed models (default: 5)
            max_age_days: Delete models older than this many days (default: 30)
            
        Returns:
            Dictionary with cleanup statistics
        """
        result = {
            'deleted_tasks': [],
            'freed_space_gb': 0.0,
            'deleted_count': 0
        }
        
        try:
            conn = sqlite3.connect(self.db_path)
            cursor = conn.cursor()
            
            # Find completed training tasks
            cursor.execute("""
                SELECT id, endTime, note 
                FROM Task 
                WHERE taskType = 'model-training' 
                AND status = 1 
                ORDER BY endTime DESC
            """)
            
            completed_tasks = cursor.fetchall()
            conn.close()
            
            # Keep the last N models
            tasks_to_keep = set()
            for i, (task_id, end_time, note_json) in enumerate(completed_tasks[:keep_last_n]):
                tasks_to_keep.add(task_id)
            
            # Delete old models
            cutoff_date = (datetime.now() - timedelta(days=max_age_days)).isoformat()
            
            for task_id, end_time, note_json in completed_tasks:
                # Skip if we're keeping this one
                if task_id in tasks_to_keep:
                    continue
                
                # Skip if not old enough
                if end_time and end_time > cutoff_date:
                    continue
                
                try:
                    # Get model path from note
                    note = json.loads(note_json) if note_json else {}
                    model_path = note.get('modelPath')
                    
                    if not model_path:
                        # Try to find model directory by task_id
                        task_model_dir = self.models_base_dir / task_id
                        if task_model_dir.exists():
                            model_path = str(task_model_dir)
                    
                    if model_path and os.path.exists(model_path):
                        # Calculate size before deletion
                        model_size = sum(
                            f.stat().st_size for f in Path(model_path).rglob('*') if f.is_file()
                        )
                        result['freed_space_gb'] += model_size / (1024 ** 3)
                        
                        # Delete the model directory
                        shutil.rmtree(model_path)
                        result['deleted_tasks'].append(task_id)
                        result['deleted_count'] += 1
                        
                        print(f"[DiskCleanup] Deleted old model: {task_id} ({model_size / (1024**3):.2f} GB)", 
                              file=sys.stderr, flush=True)
                except Exception as e:
                    print(f"[DiskCleanup] Failed to cleanup task {task_id}: {e}", file=sys.stderr, flush=True)
            
        except Exception as e:
            print(f"[DiskCleanup] Error during old model cleanup: {e}", file=sys.stderr, flush=True)
        
        return result
    
    def get_disk_usage(self) -> Dict[str, Any]:
        """
        Get disk usage statistics for models and checkpoints.
        
        Returns:
            Dictionary with disk usage information
        """
        result = {
            'total_size_gb': 0.0,
            'models_count': 0,
            'checkpoints_count': 0,
            'checkpoints_size_gb': 0.0,
            'models_size_gb': 0.0,
            'failed_trainings_size_gb': 0.0,
            'completed_trainings_size_gb': 0.0
        }
        
        try:
            # Scan models directory
            if not self.models_base_dir.exists():
                return result
            
            # Get task statuses from database
            task_statuses = {}
            try:
                conn = sqlite3.connect(self.db_path)
                cursor = conn.cursor()
                cursor.execute("""
                    SELECT id, status 
                    FROM Task 
                    WHERE taskType = 'model-training'
                """)
                for task_id, status in cursor.fetchall():
                    task_statuses[task_id] = status
                conn.close()
            except Exception as e:
                print(f"[DiskCleanup] Failed to query database: {e}", file=sys.stderr, flush=True)
            
            # Scan all model directories
            for task_dir in self.models_base_dir.iterdir():
                if not task_dir.is_dir():
                    continue
                
                task_id = task_dir.name
                task_status = task_statuses.get(task_id, -1)
                
                # Calculate directory size
                dir_size = sum(
                    f.stat().st_size for f in task_dir.rglob('*') if f.is_file()
                )
                dir_size_gb = dir_size / (1024 ** 3)
                
                result['total_size_gb'] += dir_size_gb
                result['models_count'] += 1
                
                # Categorize by status
                if task_status == 2:  # Failed
                    result['failed_trainings_size_gb'] += dir_size_gb
                elif task_status == 1:  # Completed
                    result['completed_trainings_size_gb'] += dir_size_gb
                else:
                    result['models_size_gb'] += dir_size_gb
                
                # Count checkpoints
                checkpoints_dir = task_dir / 'checkpoints'
                if checkpoints_dir.exists():
                    checkpoint_dirs = [d for d in checkpoints_dir.iterdir() if d.is_dir() and d.name.startswith('checkpoint-')]
                    result['checkpoints_count'] += len(checkpoint_dirs)
                    
                    for checkpoint_dir in checkpoint_dirs:
                        checkpoint_size = sum(
                            f.stat().st_size for f in checkpoint_dir.rglob('*') if f.is_file()
                        )
                        result['checkpoints_size_gb'] += checkpoint_size / (1024 ** 3)
            
        except Exception as e:
            print(f"[DiskCleanup] Error calculating disk usage: {e}", file=sys.stderr, flush=True)
        
        return result
    
    def cleanup_all(self, failed_max_age_days: int = 7, completed_keep_last_n: int = 5, 
                    completed_max_age_days: int = 30) -> Dict[str, Any]:
        """
        Run all cleanup operations.
        
        Args:
            failed_max_age_days: Delete failed trainings older than this
            completed_keep_last_n: Keep last N completed models
            completed_max_age_days: Delete completed models older than this
            
        Returns:
            Combined cleanup statistics
        """
        result = {
            'failed_cleanup': self.cleanup_failed_trainings(failed_max_age_days),
            'old_models_cleanup': self.cleanup_old_models(completed_keep_last_n, completed_max_age_days),
            'total_freed_gb': 0.0,
            'total_deleted': 0
        }
        
        result['total_freed_gb'] = (
            result['failed_cleanup']['freed_space_gb'] + 
            result['old_models_cleanup']['freed_space_gb']
        )
        result['total_deleted'] = (
            result['failed_cleanup']['deleted_count'] + 
            result['old_models_cleanup']['deleted_count']
        )
        
        return result


def main():
    """CLI entry point for disk cleanup service."""
    import argparse
    
    parser = argparse.ArgumentParser(description='Disk cleanup service for training artifacts')
    parser.add_argument('--db-path', required=True, help='Path to SQLite database')
    parser.add_argument('--action', choices=['usage', 'cleanup-failed', 'cleanup-old', 'cleanup-all'], 
                       default='usage', help='Action to perform')
    parser.add_argument('--failed-max-age-days', type=int, default=7, 
                       help='Delete failed trainings older than N days')
    parser.add_argument('--completed-keep-last-n', type=int, default=5,
                       help='Keep last N completed models')
    parser.add_argument('--completed-max-age-days', type=int, default=30,
                       help='Delete completed models older than N days')
    
    args = parser.parse_args()
    
    service = DiskCleanupService(args.db_path)
    
    if args.action == 'usage':
        usage = service.get_disk_usage()
        print(json.dumps(usage, indent=2))
    elif args.action == 'cleanup-failed':
        result = service.cleanup_failed_trainings(args.failed_max_age_days)
        print(json.dumps(result, indent=2))
    elif args.action == 'cleanup-old':
        result = service.cleanup_old_models(args.completed_keep_last_n, args.completed_max_age_days)
        print(json.dumps(result, indent=2))
    elif args.action == 'cleanup-all':
        result = service.cleanup_all(
            args.failed_max_age_days,
            args.completed_keep_last_n,
            args.completed_max_age_days
        )
        print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()

