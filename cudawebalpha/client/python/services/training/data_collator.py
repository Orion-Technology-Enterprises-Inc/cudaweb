"""
Data collator for language modeling.
Supports response-only masking when features include instruction_length.
"""

import sys
import warnings
import torch
from transformers import DataCollatorForLanguageModeling


class CustomDataCollatorForLanguageModeling(DataCollatorForLanguageModeling):
    """
    Custom data collator that ensures padding tokens are set to -100 in labels.
    When features include instruction_length, applies response-only masking:
    instruction tokens (and padding) are set to -100 so loss is only on assistant reply.
    """
    
    def __init__(self, tokenizer, mlm=False, pad_to_multiple_of=None):
        super().__init__(tokenizer=tokenizer, mlm=mlm, pad_to_multiple_of=pad_to_multiple_of)
    
    def __call__(self, features):
        # Dataset may provide labels (response-only, built before left-truncate); preserve them
        dataset_labels = None
        if features and "labels" in features[0]:
            dataset_labels = [f["labels"] for f in features]
            features = [{k: v for k, v in f.items() if k != "labels"} for f in features]
        # Extract instruction_length only when dataset did not provide labels (legacy path)
        instruction_lengths = None
        if features and "instruction_length" in features[0]:
            instruction_lengths = [f["instruction_length"] for f in features]
            features = [{k: v for k, v in f.items() if k != "instruction_length"} for f in features]

        batch = super().__call__(features)

        if "labels" not in batch or "input_ids" not in batch:
            return batch

        input_ids = batch["input_ids"]
        attention_mask = batch.get("attention_mask")
        seq_len = batch["input_ids"].size(1)

        if dataset_labels is not None:
            # Use dataset-provided labels (response-only, aligned with left-truncation)
            labels = torch.tensor(dataset_labels, dtype=torch.long, device=input_ids.device)
            if labels.size(1) < seq_len:
                padding = torch.full(
                    (labels.size(0), seq_len - labels.size(1)), -100, dtype=labels.dtype, device=labels.device
                )
                labels = torch.cat([labels, padding], dim=1)
            elif labels.size(1) > seq_len:
                labels = labels[:, :seq_len]
            batch["labels"] = labels
        else:
            labels = batch["labels"]
            # Response-only masking when instruction_length was provided (legacy path)
            if instruction_lengths is not None:
                for i, instr_len in enumerate(instruction_lengths):
                    if i >= labels.size(0):
                        break
                    if isinstance(instr_len, torch.Tensor):
                        instr_len = instr_len.item()
                    instr_len = int(instr_len)
                    end = min(instr_len, seq_len)
                    if end > 0:
                        labels[i, :end] = -100
                    if instr_len >= seq_len:
                        warnings.warn(
                            f"Example {i}: instruction_length ({instr_len}) >= seq_len ({seq_len}); no response tokens in batch.",
                            UserWarning,
                            stacklevel=2,
                        )

        labels = batch["labels"]
        # Use attention_mask as source of truth for padding
        if attention_mask is not None:
            padding_positions = attention_mask == 0
            if padding_positions.any().item():
                labels = labels.masked_fill(padding_positions, -100)
                batch["labels"] = labels
        else:
            pad_token_id = getattr(self.tokenizer, "pad_token_id", None) or getattr(
                self.tokenizer, "eos_token_id", None
            )
            if pad_token_id is not None:
                pad_positions = input_ids == pad_token_id
                if pad_positions.any().item():
                    labels = labels.masked_fill(pad_positions, -100)
                    batch["labels"] = labels

        # Validate labels don't exceed vocab_size
        if self.tokenizer:
            vocab_size = getattr(self.tokenizer, "vocab_size", None) or (
                len(self.tokenizer) if hasattr(self.tokenizer, "__len__") else None
            )
            if vocab_size is not None:
                invalid_labels = (labels >= vocab_size) & (labels != -100)
                if invalid_labels.any().item():
                    labels = labels.masked_fill(invalid_labels, -100)
                    batch["labels"] = labels

        return batch
