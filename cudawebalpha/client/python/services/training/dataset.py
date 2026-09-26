"""
Dataset: strict instruction-output load, validate, serialize for model.
Role formatting only at serialization time (tokenizer template).
"""

import json
import sys
from pathlib import Path
from typing import List, Dict, Any, Tuple, Optional

from torch.utils.data import Dataset

try:
    from .database_manager import get_datasets_from_db
except ImportError:
    from database_manager import get_datasets_from_db

REQUIRED_KEYS = ("instruction", "output")
OPTIONAL_KEYS = ("system", "input")

# Markers that indicate start of assistant content (for prefix-length fallback when prefix_ids mismatch)
RESPONSE_START_MARKERS = (
    "### Response:\n",
    "<|im_start|>assistant\n",
    "<|im_start|>assistant",
    "<|assistant|>",
    "<|assistant|>\n",
    "<|im_end|>\n<|im_start|>assistant\n",
    "<|im_end|>\n<|im_start|>assistant",
)


def _find_response_start(text: str) -> Optional[int]:
    """Return character index where assistant content starts, or None if not found."""
    for marker in RESPONSE_START_MARKERS:
        idx = text.find(marker)
        if idx != -1:
            return idx + len(marker)
    return None


def _ensure_eos_at_end(text: str, tokenizer: Any) -> str:
    """Append EOS if missing and ensure tokenized last token is eos_token_id."""
    _eos_id = getattr(tokenizer, "eos_token_id", None)
    _eos_token = getattr(tokenizer, "eos_token", None)
    if _eos_id is None or _eos_token is None:
        return text
    _ids = tokenizer(text, add_special_tokens=False)["input_ids"]
    if _ids and _ids[-1] == _eos_id:
        return text
    text = text + _eos_token
    _ids = tokenizer(text, add_special_tokens=False)["input_ids"]
    if _ids and _ids[-1] != _eos_id:
        try:
            eos_str = tokenizer.decode([_eos_id]) if hasattr(tokenizer, "decode") else _eos_token
            text = text + (" " if not text.endswith(" ") else "") + eos_str
        except Exception:
            pass
    return text


def _instruction_length_from_text(text: str, full_ids: List[int], prefix_ids: List[int], tokenizer: Any) -> int:
    """Compute instruction token length; use prefix match, else response-start marker, else len(prefix_ids)."""
    if len(full_ids) >= len(prefix_ids) and full_ids[: len(prefix_ids)] == prefix_ids:
        return len(prefix_ids)
    response_start = _find_response_start(text)
    if response_start is not None:
        return len(tokenizer(text[:response_start], add_special_tokens=False)["input_ids"])
    return len(prefix_ids)


def _normalize_row(row: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize DB row (question/answer) or raw row to instruction/output."""
    instruction = (
        row.get("instruction") or row.get("question") or ""
    )
    output = (
        row.get("output") or row.get("answer") or ""
    )
    if isinstance(instruction, str):
        instruction = instruction.strip()
    else:
        instruction = str(instruction or "").strip()
    if isinstance(output, str):
        output = output.strip()
    else:
        output = str(output or "").strip()
    out: Dict[str, Any] = {"instruction": instruction, "output": output}
    for k in OPTIONAL_KEYS:
        if k in row and row[k]:
            v = row[k]
            out[k] = v.strip() if isinstance(v, str) else str(v)
    return out


def resolve_dataset_sources(config: Dict[str, Any], db_path: str) -> List[Dict[str, Any]]:
    """
    From config (datasetIds, localDatasetFiles) produce a single list of
    normalized dicts with instruction + output. DB rows normalized (question -> instruction, answer -> output).
    Local files: JSONL or JSON only; strict keys.
    """
    dataset_ids = config.get("datasetIds") or []
    local_files = config.get("localDatasetFiles") or []
    items: List[Dict[str, Any]] = []

    if dataset_ids:
        db_rows = get_datasets_from_db(db_path, dataset_ids)
        for row in db_rows:
            items.append(_normalize_row(dict(row)))

    for path_str in local_files:
        path = Path(path_str)
        if not path.exists():
            print(f"[WARN] Dataset file not found: {path}", file=sys.stderr, flush=True)
            continue
        suffix = path.suffix.lower()
        if suffix not in (".json", ".jsonl"):
            print(f"[WARN] Skipping unsupported format: {path} (use .json or .jsonl)", file=sys.stderr, flush=True)
            continue
        with open(path, "r", encoding="utf-8") as f:
            if suffix == ".json":
                data = json.load(f)
                if not isinstance(data, list):
                    data = [data]
            else:
                data = [json.loads(line) for line in f if line.strip()]
        for row in data:
            if not isinstance(row, dict):
                continue
            normalized = _normalize_row(row)
            if normalized.get("instruction") or normalized.get("output"):
                items.append(normalized)

    return items


# Patterns that suggest multi-turn or concatenated content (single-turn training expects one Q and one A)
MULTI_TURN_INSTRUCTION_PATTERNS = ("User:", "Assistant:", "Human:", "### Instruction:", "Q2:", "Question 2:")
MULTI_TURN_OUTPUT_PATTERNS = ("\n\nAssistant:", "\n\nHuman:", "### Response:\n", "\n\n### ", "A2:", "Answer 2:")


def _looks_multi_turn_or_concatenated(item: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    """
    Return (True, reason) if item looks like multi-turn or concatenated Q/A; else (False, None).
    Used to warn or optionally skip so the model is not taught to emit multiple turns in one go.
    """
    inst = (item.get("instruction") or "").strip() if isinstance(item.get("instruction"), str) else ""
    out = (item.get("output") or "").strip() if isinstance(item.get("output"), str) else ""
    if not inst and not out:
        return False, None
    # Multiple questions in one instruction
    if inst.count("?") >= 2:
        return True, "instruction has multiple '?' (possible multiple questions)"
    for p in MULTI_TURN_INSTRUCTION_PATTERNS:
        if p in inst and inst.count(p) >= 2:
            return True, f"instruction contains repeated '{p}' (possible multi-turn)"
    for p in MULTI_TURN_OUTPUT_PATTERNS:
        if p in out:
            return True, f"output contains '{p!r}' (possible concatenated/multi-turn response)"
    if "User:" in out or "Assistant:" in inst:
        return True, "instruction or output contains turn markers (User:/Assistant:)"
    return False, None


def load_and_validate_dataset(
    sources: List[Dict[str, Any]],
    skip_suspicious_multi_turn: bool = False,
) -> List[Dict[str, Any]]:
    """
    Validate that each item has instruction and non-empty output. Skip invalid rows.
    When skip_suspicious_multi_turn is True, also skip items that look like multi-turn
    or concatenated Q/A (warn either way for first occurrence).
    sources: list of normalized dicts (from resolve_dataset_sources).
    """
    valid: List[Dict[str, Any]] = []
    warned_multi_turn = False
    skipped_multi_turn = 0
    for item in sources:
        inst = item.get("instruction", "").strip() if isinstance(item.get("instruction"), str) else ""
        out = item.get("output", "").strip() if isinstance(item.get("output"), str) else ""
        if not (inst and out):
            continue
        is_suspicious, reason = _looks_multi_turn_or_concatenated(item)
        if is_suspicious:
            if not warned_multi_turn:
                print(
                    "[WARN] Dataset contains rows that look like multi-turn or concatenated Q/A. "
                    "For single-turn training use one instruction and one response per row.",
                    file=sys.stderr,
                    flush=True,
                )
                warned_multi_turn = True
            if skip_suspicious_multi_turn:
                skipped_multi_turn += 1
                continue
        valid.append(item)
    if skipped_multi_turn > 0:
        print(
            f"[INFO] Skipped {skipped_multi_turn} examples (multi-turn/concatenated). "
            f"Using {len(valid)} examples.",
            file=sys.stderr,
            flush=True,
        )
    return valid


def serialize_for_model(
    items: List[Dict[str, Any]],
    tokenizer: Any,
    validation_split: float = 0.1,
) -> Tuple[List[str], List[str], List[int], List[int]]:
    """
    Build training text for model: roles/template only here (chat template or instruction template).
    Also computes instruction token length per example for response-only loss masking.
    Returns (train_texts, val_texts, train_instruction_lengths, val_instruction_lengths).
    """
    texts: List[str] = []
    instruction_lengths: List[int] = []
    has_chat = (
        getattr(tokenizer, "chat_template", None) is not None
    )
    for item in items:
        inst = item.get("instruction", "").strip()
        out = item.get("output", "").strip()
        system = (item.get("system") or "").strip()
        if has_chat:
            messages: List[Dict[str, str]] = []
            if system:
                messages.append({"role": "system", "content": system})
            if inst:
                messages.append({"role": "user", "content": inst})
            if out:
                messages.append({"role": "assistant", "content": out})
            if not messages:
                continue
            try:
                text = tokenizer.apply_chat_template(
                    messages,
                    tokenize=False,
                    add_generation_prompt=False,
                )
                text = _ensure_eos_at_end(text, tokenizer)
                instr_messages = [m for m in messages if m["role"] != "assistant"]
                instr_prefix = tokenizer.apply_chat_template(
                    instr_messages,
                    tokenize=False,
                    add_generation_prompt=True,
                )
                full_ids = tokenizer(text, add_special_tokens=False)["input_ids"]
                prefix_ids = tokenizer(instr_prefix, add_special_tokens=False)["input_ids"]
                instr_len = _instruction_length_from_text(text, full_ids, prefix_ids, tokenizer)
                instruction_lengths.append(instr_len)
            except Exception:
                text = f"### Instruction:\n{inst}\n\n### Response:\n{out}"
                text = _ensure_eos_at_end(text, tokenizer)
                instr_prefix = f"### Instruction:\n{inst}\n\n### Response:\n"
                full_ids = tokenizer(text, add_special_tokens=False)["input_ids"]
                prefix_ids = tokenizer(instr_prefix, add_special_tokens=False)["input_ids"]
                instr_len = _instruction_length_from_text(text, full_ids, prefix_ids, tokenizer)
                instruction_lengths.append(instr_len)
        else:
            text = f"### Instruction:\n{inst}\n\n### Response:\n{out}"
            text = _ensure_eos_at_end(text, tokenizer)
            instr_prefix = f"### Instruction:\n{inst}\n\n### Response:\n"
            full_ids = tokenizer(text, add_special_tokens=False)["input_ids"]
            prefix_ids = tokenizer(instr_prefix, add_special_tokens=False)["input_ids"]
            instr_len = _instruction_length_from_text(text, full_ids, prefix_ids, tokenizer)
            instruction_lengths.append(instr_len)
        texts.append(text)

    if not texts:
        return [], [], [], []

    split_idx = max(0, int(len(texts) * (1 - validation_split)))
    train_texts = texts[:split_idx]
    val_texts = texts[split_idx:] if split_idx < len(texts) else []
    train_instr_lens = instruction_lengths[:split_idx]
    val_instr_lens = instruction_lengths[split_idx:] if split_idx < len(texts) else []
    return train_texts, val_texts, train_instr_lens, val_instr_lens


# Used to warn once when pad_token_id and eos_token_id are both None
_pad_warned: bool = False


def _build_labels_then_left_truncate(
    text: str,
    tokenizer: Any,
    prefix_len: int,
    max_length: int,
) -> Tuple[List[int], List[int], List[int]]:
    """
    Reference-style: tokenize with a cap, build response-only labels,
    then left-truncate (keep last max_length tokens) so alignment is preserved.
    Caps full tokenization at 2*max_length (max 2048) to avoid OOM on long texts.
    Returns (input_ids, attention_mask, labels) padded to max_length.
    """
    global _pad_warned
    cap = min(2 * max_length, 2048)
    enc_full = tokenizer(
        text,
        add_special_tokens=False,
        truncation=True,
        max_length=cap,
        truncation_side="left",
    )
    full_ids = enc_full["input_ids"]
    prefix_len = min(prefix_len, len(full_ids))
    labels_full = [-100] * prefix_len + full_ids[prefix_len:]
    if len(full_ids) > max_length:
        input_ids = full_ids[-max_length:]
        labels = labels_full[-max_length:]
    else:
        input_ids = full_ids
        labels = labels_full
    pad_token_id = getattr(tokenizer, "pad_token_id", None) or getattr(
        tokenizer, "eos_token_id", None
    )
    if pad_token_id is None and not _pad_warned:
        _pad_warned = True
        print(
            "[WARN] pad_token_id and eos_token_id are None; using 0 for padding. "
            "Set tokenizer.pad_token to avoid wrong padding.",
            file=sys.stderr,
            flush=True,
        )
    pad_id = pad_token_id if pad_token_id is not None else 0
    pad_len = max_length - len(input_ids)
    input_ids = input_ids + [pad_id] * pad_len
    labels = labels + [-100] * pad_len
    attention_mask = [1] * (max_length - pad_len) + [0] * pad_len
    return input_ids, attention_mask, labels


class TrainingDataset(Dataset):
    """
    Dataset wrapper: list of strings, tokenizer, max_length; pre-tokenize or on __getitem__.
    When instruction_lengths is provided, uses reference-style: tokenize full text, build
    response-only labels, then left-truncate (keep last max_length) so alignment is preserved.
    Returns input_ids, attention_mask, labels (no instruction_length; labels already set).
    When instruction_lengths is None, returns input_ids, attention_mask, optional instruction_length
    for collator-based response-only masking.
    """

    def __init__(
        self,
        texts: List[str],
        tokenizer: Any,
        max_length: int = 512,
        pre_tokenize: bool = True,
        instruction_lengths: Optional[List[int]] = None,
    ):
        self.tokenizer = tokenizer
        self.max_length = max_length
        self.instruction_lengths = instruction_lengths
        if pre_tokenize and texts:
            self.encodings = {"input_ids": [], "attention_mask": []}
            if instruction_lengths is not None:
                self.encodings["labels"] = []
                self._n_skipped_no_response = 0
                for i in range(len(texts)):
                    text = texts[i]
                    prefix_len = instruction_lengths[i] if i < len(instruction_lengths) else 0
                    inp_ids, attn, labels = _build_labels_then_left_truncate(
                        text, tokenizer, prefix_len, max_length
                    )
                    # Skip examples with no response tokens in truncated window (reduces hallucination)
                    if all(l == -100 for l in labels):
                        self._n_skipped_no_response += 1
                        continue
                    self.encodings["input_ids"].append(inp_ids)
                    self.encodings["attention_mask"].append(attn)
                    self.encodings["labels"].append(labels)
            else:
                self._n_skipped_no_response = 0
                batch_size = min(1000, len(texts))
                for i in range(0, len(texts), batch_size):
                    batch = texts[i : i + batch_size]
                    enc = tokenizer(
                        batch,
                        truncation=True,
                        max_length=max_length,
                        padding=False,
                        return_tensors=None,
                    )
                    for inp_ids, attn in zip(enc["input_ids"], enc["attention_mask"]):
                        self.encodings["input_ids"].append(inp_ids)
                        self.encodings["attention_mask"].append(attn)
            self.texts = None
        else:
            self.texts = texts
            self.encodings = None

    def __len__(self) -> int:
        if self.encodings:
            return len(self.encodings["input_ids"])
        return len(self.texts)

    def __getitem__(self, idx: int) -> Dict[str, Any]:
        if self.encodings:
            out = {
                "input_ids": self.encodings["input_ids"][idx],
                "attention_mask": self.encodings["attention_mask"][idx],
            }
            if "labels" in self.encodings and self.encodings["labels"]:
                out["labels"] = self.encodings["labels"][idx]
            return out
        text = self.texts[idx]
        if self.instruction_lengths is not None and idx < len(self.instruction_lengths):
            prefix_len = self.instruction_lengths[idx]
            inp_ids, attn, labels = _build_labels_then_left_truncate(
                text, self.tokenizer, prefix_len, self.max_length
            )
            return {"input_ids": inp_ids, "attention_mask": attn, "labels": labels}
        enc = self.tokenizer(
            text,
            truncation=True,
            max_length=self.max_length,
            return_tensors=None,
            padding=False,
        )
        return {
            "input_ids": enc["input_ids"],
            "attention_mask": enc["attention_mask"],
        }


def export_to_chat_jsonl(
    items: List[Dict[str, Any]],
    output_dir: Path,
    validation_split: float = 0.1,
) -> Path:
    """
    Export instruction/output items to conversational JSONL (train.jsonl, valid.jsonl).

    Each line is a JSON object with
    "messages": [{"role":"user","content":...},{"role":"assistant","content":...}]
    which is the format TRL's SFTTrainer consumes directly.

    Returns output_dir.
    """
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    if not items:
        (output_dir / "train.jsonl").write_text("", encoding="utf-8")
        (output_dir / "valid.jsonl").write_text("", encoding="utf-8")
        return output_dir
    split_idx = max(0, int(len(items) * (1 - validation_split)))
    train_items = items[:split_idx]
    val_items = items[split_idx:] if split_idx < len(items) else []

    def to_messages(item: Dict[str, Any]) -> Dict[str, Any]:
        inst = (item.get("instruction") or item.get("question") or "").strip()
        out = (item.get("output") or item.get("answer") or "").strip()
        system = (item.get("system") or "").strip()
        messages: List[Dict[str, str]] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": inst})
        messages.append({"role": "assistant", "content": out})
        return {"messages": messages}

    for name, subset in [("train.jsonl", train_items), ("valid.jsonl", val_items)]:
        path = output_dir / name
        with open(path, "w", encoding="utf-8") as f:
            for item in subset:
                f.write(json.dumps(to_messages(item), ensure_ascii=False) + "\n")
    return output_dir
