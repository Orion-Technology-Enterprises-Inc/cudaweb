"""
Safety Guardrails for Training

Provides detection for dataset leakage, overfitting, and training anomalies.
"""

import sys
from typing import List, Dict, Any, Tuple
from difflib import SequenceMatcher


def detect_dataset_leakage(
    train_dataset,
    val_dataset,
    threshold: float = 0.9,
    sample_size: int = 100
) -> Tuple[bool, List[Dict[str, Any]]]:
    """
    Detect potential data leakage between train and validation sets.
    
    Uses sequence similarity matching to find highly similar samples.
    Performs sampling to avoid expensive O(n*m) comparison.
    
    Args:
        train_dataset: Training dataset
        val_dataset: Validation dataset
        threshold: Similarity threshold (0.0-1.0)
        sample_size: Number of validation samples to check
        
    Returns:
        Tuple of (has_leakage: bool, leakage_cases: List[Dict])
    """
    if not val_dataset or len(val_dataset) == 0:
        return False, []
    
    print(f"[INFO] Checking for dataset leakage (threshold={threshold})...", file=sys.stderr, flush=True)
    
    leakage_found = []
    
    # Limit sample size to avoid expensive computation
    val_sample_size = min(sample_size, len(val_dataset))
    train_sample_size = min(1000, len(train_dataset))
    
    # Sample validation dataset
    val_indices = list(range(len(val_dataset)))[:val_sample_size]
    train_indices = list(range(len(train_dataset)))[:train_sample_size]
    
    for i in val_indices:
        try:
            val_sample = val_dataset[i]
            val_text = str(val_sample.get('input_ids', val_sample.get('text', '')))
            
            if not val_text:
                continue
            
            for j in train_indices:
                try:
                    train_sample = train_dataset[j]
                    train_text = str(train_sample.get('input_ids', train_sample.get('text', '')))
                    
                    if not train_text:
                        continue
                    
                    # Calculate similarity
                    similarity = SequenceMatcher(None, val_text, train_text).ratio()
                    
                    if similarity > threshold:
                        leakage_found.append({
                            'val_idx': i,
                            'train_idx': j,
                            'similarity': similarity
                        })
                        
                        # Only report first leakage per validation sample
                        break
                        
                except (KeyError, TypeError, AttributeError):
                    continue
                    
        except (KeyError, TypeError, AttributeError):
            continue
    
    has_leakage = len(leakage_found) > 0
    
    if has_leakage:
        print(f"[WARN] Found {len(leakage_found)} potential data leakage cases!", file=sys.stderr, flush=True)
        print(f"[WARN] Consider reviewing your dataset split to avoid data leakage.", file=sys.stderr, flush=True)
    else:
        print(f"[INFO] No dataset leakage detected.", file=sys.stderr, flush=True)
    
    return has_leakage, leakage_found


class OverfittingDetector:
    """
    Detects overfitting by monitoring train/validation loss divergence.
    """
    
    def __init__(self, patience: int = 3, min_delta: float = 0.01):
        """
        Initialize overfitting detector.
        
        Args:
            patience: Number of checks before flagging overfitting
            min_delta: Minimum train/val loss gap to consider
        """
        self.patience = patience
        self.min_delta = min_delta
        self.train_losses = []
        self.val_losses = []
    
    def update(self, train_loss: float, val_loss: float) -> bool:
        """
        Update with new losses and check for overfitting.
        
        Args:
            train_loss: Current training loss
            val_loss: Current validation loss
            
        Returns:
            True if overfitting detected, False otherwise
        """
        if train_loss is None or val_loss is None:
            return False
        
        self.train_losses.append(train_loss)
        self.val_losses.append(val_loss)
        
        # Need enough history
        if len(self.train_losses) < self.patience + 1:
            return False
        
        # Check recent trends
        recent_train = self.train_losses[-self.patience:]
        recent_val = self.val_losses[-self.patience:]
        
        # Count how many times training improved
        train_improvements = sum(
            recent_train[i] < recent_train[i-1] 
            for i in range(1, len(recent_train))
        )
        
        # Count how many times validation worsened
        val_worsening = sum(
            recent_val[i] > recent_val[i-1] 
            for i in range(1, len(recent_val))
        )
        
        # Overfitting if training consistently improves but validation consistently worsens
        is_overfitting = (
            train_improvements >= self.patience / 2 and 
            val_worsening >= self.patience / 2
        )
        
        # Also check gap between train and val loss
        if is_overfitting:
            gap = recent_val[-1] - recent_train[-1]
            if gap > self.min_delta:
                print(
                    f"[WARN] Potential overfitting detected: "
                    f"train_loss={recent_train[-1]:.4f}, val_loss={recent_val[-1]:.4f}, "
                    f"gap={gap:.4f}",
                    file=sys.stderr,
                    flush=True
                )
                return True
        
        return False
    
    def reset(self):
        """Reset the detector."""
        self.train_losses = []
        self.val_losses = []


def detect_training_anomalies(metrics_history: List[Dict[str, Any]]) -> List[str]:
    """
    Detect unusual training behavior from metrics history.
    
    Args:
        metrics_history: List of metric dicts from training
        
    Returns:
        List of anomaly descriptions
    """
    anomalies = []
    
    # Extract losses
    losses = [m.get('loss') for m in metrics_history if m.get('loss') is not None]
    
    if not losses:
        return anomalies
    
    # Check for exploding loss
    for loss in losses:
        if loss > 100 or loss != loss:  # NaN check
            anomalies.append("Exploding or NaN loss detected - check learning rate")
            break
    
    # Check for no improvement
    if len(losses) > 10:
        recent_losses = losses[-10:]
        loss_range = max(recent_losses) - min(recent_losses)
        if loss_range < 0.001:
            anomalies.append("Loss not decreasing (possible learning rate issue or convergence)")
    
    # Check for loss spikes
    if len(losses) > 5:
        avg_loss = sum(losses[-5:]) / 5
        for i, loss in enumerate(losses[-5:]):
            if loss > avg_loss * 2:
                anomalies.append(f"Loss spike detected at step {len(losses) - 5 + i}: {loss:.4f}")
                break
    
    # Check for diverging losses (getting worse)
    if len(losses) >= 5:
        first_half_avg = sum(losses[:len(losses)//2]) / (len(losses)//2)
        second_half_avg = sum(losses[len(losses)//2:]) / (len(losses) - len(losses)//2)
        
        if second_half_avg > first_half_avg * 1.5:
            anomalies.append("Loss diverging (getting worse) - check data or hyperparameters")
    
    if anomalies:
        print(f"[WARN] Training anomalies detected:", file=sys.stderr, flush=True)
        for anomaly in anomalies:
            print(f"[WARN]   - {anomaly}", file=sys.stderr, flush=True)
    
    return anomalies


def check_data_quality(dataset, max_samples: int = 100) -> Dict[str, Any]:
    """
    Perform basic data quality checks.
    
    Args:
        dataset: Dataset to check
        max_samples: Maximum samples to check
        
    Returns:
        Dict with quality metrics
    """
    if not dataset or len(dataset) == 0:
        return {'empty': True}
    
    issues = []
    stats = {
        'empty_samples': 0,
        'very_short': 0,
        'very_long': 0,
        'duplicate_count': 0
    }
    
    sample_size = min(max_samples, len(dataset))
    seen_texts = set()
    
    for i in range(sample_size):
        try:
            sample = dataset[i]
            text = str(sample.get('input_ids', sample.get('text', '')))
            
            if not text or len(text) < 5:
                stats['empty_samples'] += 1
            elif len(text) < 20:
                stats['very_short'] += 1
            elif len(text) > 10000:
                stats['very_long'] += 1
            
            # Check for duplicates
            if text in seen_texts:
                stats['duplicate_count'] += 1
            else:
                seen_texts.add(text)
                
        except (KeyError, TypeError, AttributeError):
            stats['empty_samples'] += 1
    
    # Report issues
    if stats['empty_samples'] > sample_size * 0.1:
        issues.append(f"High number of empty samples ({stats['empty_samples']}/{sample_size})")
    
    if stats['duplicate_count'] > sample_size * 0.05:
        issues.append(f"Duplicate samples detected ({stats['duplicate_count']}/{sample_size})")
    
    if issues:
        print(f"[WARN] Data quality issues found:", file=sys.stderr, flush=True)
        for issue in issues:
            print(f"[WARN]   - {issue}", file=sys.stderr, flush=True)
    
    return {
        'stats': stats,
        'issues': issues,
        'sample_size': sample_size
    }









