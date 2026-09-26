"""
Loss computation for training.
"""

import sys
import torch
from peft import TaskType


def compute_loss(model, outputs, labels, task_type, tokenizer, training_config):
    """
    Compute loss for training.
    
    Args:
        model: The model
        outputs: Model outputs
        labels: Training labels
        task_type: Task type (CAUSAL_LM or FEATURE_EXTRACTION)
        tokenizer: Tokenizer instance
        training_config: Training configuration
    
    Returns:
        Loss tensor
    """
    loss = None
    
    if task_type == TaskType.CAUSAL_LM:
        if hasattr(outputs, 'logits') and outputs.logits is not None:
            logits = outputs.logits
            # Shift for next-token prediction
            shift_logits = logits[..., :-1, :].contiguous()
            shift_labels = labels[..., 1:].contiguous()
            
            # Validate labels
            valid_labels = shift_labels[shift_labels != -100]
            if valid_labels.numel() == 0:
                raise RuntimeError("All labels are padding tokens (-100). Cannot compute loss.")
            
            # Check for invalid labels (exceed vocab_size)
            vocab_size = shift_logits.size(-1)
            if valid_labels.numel() > 0:
                invalid_labels = valid_labels >= vocab_size
                if invalid_labels.any().item():
                    shift_labels = shift_labels.masked_fill(shift_labels >= vocab_size, -100)
            
            # Compute loss with label smoothing
            label_smoothing = training_config.get('labelSmoothing', 0.0)
            loss_fct = torch.nn.CrossEntropyLoss(
                ignore_index=-100,
                reduction='mean',
                label_smoothing=label_smoothing
            )
            loss = loss_fct(shift_logits.view(-1, shift_logits.size(-1)), shift_labels.view(-1))
            
            # Warn on high loss
            loss_val = loss.item()
            if loss_val > 10:
                print(f"[WARN] High loss: {loss_val:.4f}. Check padding tokens and learning rate.", 
                      file=sys.stderr, flush=True)
    
    else:  # FEATURE_EXTRACTION
        if hasattr(outputs, 'logits') and outputs.logits is not None:
            logits = outputs.logits
            loss_fct = torch.nn.CrossEntropyLoss(ignore_index=-100, reduction='mean')
            loss = loss_fct(logits.view(-1, logits.size(-1)), labels.view(-1))
        elif hasattr(outputs, 'last_hidden_state'):
            raise RuntimeError(
                "Encoder models require task-specific heads. "
                "Use AutoModelForSequenceClassification instead."
            )
    
    if loss is None:
        raise RuntimeError(f"Could not compute loss. Outputs: {type(outputs)}")
    
    return loss
