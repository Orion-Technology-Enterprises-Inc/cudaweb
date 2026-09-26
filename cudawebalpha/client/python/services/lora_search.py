"""
LoRA Hyperparameter Search Module

Provides automated search for optimal LoRA rank and alpha parameters.
"""

import sys
from typing import Dict, Any, List, Optional, Tuple


def grid_search_lora_config(
    training_service,
    model_info: Dict[str, Any],
    datasets: List[Dict[str, Any]],
    training_config: Dict[str, Any],
    ranks_to_try: List[int] = None,
    trial_epochs: int = 1
) -> Dict[str, Any]:
    """
    Perform grid search to find optimal LoRA rank and alpha.
    
    Args:
        training_service: TrainingService instance
        model_info: Model information dict
        datasets: List of dataset dicts for training
        training_config: Base training configuration
        ranks_to_try: List of ranks to try (default: [4, 8, 16, 32])
        trial_epochs: Number of epochs per trial (default: 1)
        
    Returns:
        Dict with best_rank, best_alpha, best_loss, and all_results
    """
    if ranks_to_try is None:
        ranks_to_try = [4, 8, 16, 32]
    
    print(f"[INFO] Starting LoRA grid search with ranks: {ranks_to_try}", file=sys.stderr, flush=True)
    print(f"[INFO] Each trial will run for {trial_epochs} epoch(s)", file=sys.stderr, flush=True)
    
    best_config = None
    best_loss = float('inf')
    all_results = []
    
    for rank in ranks_to_try:
        # Common heuristic: alpha = 2 * rank
        alpha = rank * 2
        
        print(f"\n[INFO] Testing LoRA rank={rank}, alpha={alpha}", file=sys.stderr, flush=True)
        
        try:
            # Create trial config
            trial_config = {
                **training_config,
                'epochs': trial_epochs,
                'loraRank': rank,
                'loraAlpha': alpha,
                'save_strategy': 'no',  # Don't save intermediate models
                'load_best_model_at_end': False,  # Speed up trials
            }
            
            # Load model
            model, tokenizer = training_service.load_base_model(model_info)
            
            # Prepare dataset
            train_dataset, val_dataset = training_service.prepare_dataset(datasets)
            
            # Quick training run
            result = training_service.train_model(
                model=model,
                train_dataset=train_dataset,
                val_dataset=val_dataset
            )
            
            # Get validation loss (or training loss if no validation)
            val_loss = result.get('metrics', {}).get('eval_loss')
            train_loss = result.get('metrics', {}).get('train_loss', float('inf'))
            
            # Use validation loss if available, otherwise training loss
            loss = val_loss if val_loss is not None else train_loss
            
            result_entry = {
                'rank': rank,
                'alpha': alpha,
                'val_loss': val_loss,
                'train_loss': train_loss,
                'loss': loss
            }
            all_results.append(result_entry)
            
            print(f"[INFO] Rank {rank}: val_loss={val_loss:.4f if val_loss else 'N/A'}, train_loss={train_loss:.4f}", file=sys.stderr, flush=True)
            
            # Update best config
            if loss < best_loss:
                best_loss = loss
                best_config = {
                    'rank': rank,
                    'alpha': alpha,
                    'loss': loss
                }
                print(f"[INFO] New best config found!", file=sys.stderr, flush=True)
            
            # Clean up to free memory
            del model, tokenizer, train_dataset, val_dataset
            import torch
            if torch.cuda.is_available():
                torch.cuda.empty_cache()
            elif hasattr(torch.backends, 'mps') and torch.backends.mps.is_available():
                torch.mps.empty_cache()
                
        except Exception as e:
            print(f"[ERROR] Trial failed for rank {rank}: {e}", file=sys.stderr, flush=True)
            all_results.append({
                'rank': rank,
                'alpha': alpha,
                'error': str(e)
            })
            continue
    
    if best_config is None:
        raise RuntimeError("All LoRA search trials failed!")
    
    print(f"\n[INFO] LoRA search complete!", file=sys.stderr, flush=True)
    print(f"[INFO] Best config: rank={best_config['rank']}, alpha={best_config['alpha']}, loss={best_config['loss']:.4f}", file=sys.stderr, flush=True)
    
    return {
        'best_rank': best_config['rank'],
        'best_alpha': best_config['alpha'],
        'best_loss': best_config['loss'],
        'all_results': all_results
    }


def adaptive_lora_rank(dataset_size: int, model_size_b: float = 7.0) -> int:
    """
    Suggest LoRA rank based on dataset size and model size.
    
    Heuristic:
    - Very small dataset (< 100): rank 4
    - Small dataset (100-500): rank 8
    - Medium dataset (500-2000): rank 16
    - Large dataset (> 2000): rank 32
    
    Adjust based on model size (larger models can benefit from higher ranks)
    
    Args:
        dataset_size: Number of training samples
        model_size_b: Model size in billions of parameters
        
    Returns:
        Suggested LoRA rank
    """
    # Base rank from dataset size
    if dataset_size < 100:
        base_rank = 4
    elif dataset_size < 500:
        base_rank = 8
    elif dataset_size < 2000:
        base_rank = 16
    else:
        base_rank = 32
    
    # Adjust for model size
    if model_size_b >= 13:
        # Larger models can use higher ranks
        base_rank = min(base_rank * 2, 64)
    elif model_size_b <= 3:
        # Smaller models use lower ranks
        base_rank = max(base_rank // 2, 4)
    
    return base_rank


def quick_lora_estimate(dataset_size: int) -> Tuple[int, int]:
    """
    Get a quick LoRA rank/alpha estimate without search.
    
    Args:
        dataset_size: Number of training samples
        
    Returns:
        Tuple of (rank, alpha)
    """
    rank = adaptive_lora_rank(dataset_size)
    alpha = rank * 2  # Common heuristic
    
    print(f"[INFO] Quick LoRA estimate for dataset size {dataset_size}: rank={rank}, alpha={alpha}", file=sys.stderr, flush=True)
    
    return rank, alpha









