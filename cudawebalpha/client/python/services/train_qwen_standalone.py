#!/usr/bin/env python3
"""
Standalone script to train a Hugging Face Qwen model (non-Local HF (CUDA)) on a local dataset.

Uses the same training pipeline as the app (LoRA, response-only loss) but reads
data from a single JSON or JSONL file. No database or Electron required.

Dataset format: each line (JSONL) or each item (JSON array) must have:
  - "instruction" or "question"  (prompt)
  - "output" or "answer"         (target response)
  Optional: "system", "input"

Example:
  python train_qwen_standalone.py --data ./my_data.jsonl --output-dir ./out
  python train_qwen_standalone.py --data ./data.json --model Qwen/Qwen3-0.6B --epochs 2
"""

import argparse
import json
import sys
from pathlib import Path

# Ensure services dir is on path
_services_dir = Path(__file__).resolve().parent
if str(_services_dir) not in sys.path:
    sys.path.insert(0, str(_services_dir))

# No-op progress/API so we can use train_core without a running app
def _noop(*args, **kwargs):
    pass


def main():
    parser = argparse.ArgumentParser(
        description="Train Hugging Face Qwen (non-Local HF (CUDA)) on a local JSON/JSONL dataset."
    )
    parser.add_argument(
        "--model",
        default="Qwen/Qwen3-0.6B",
        help="HuggingFace model id (default: Qwen/Qwen3-0.6B)",
    )
    parser.add_argument(
        "--data",
        required=True,
        help="Path to dataset: .json or .jsonl with instruction/question and output/answer",
    )
    parser.add_argument(
        "--output-dir",
        default="./output_qwen_train",
        help="Directory for checkpoints and final model (default: ./output_qwen_train)",
    )
    parser.add_argument("--epochs", type=int, default=1, help="Number of epochs (default: 1)")
    parser.add_argument("--batch-size", type=int, default=4, help="Batch size (default: 4)")
    parser.add_argument("--max-length", type=int, default=512, help="Max sequence length (default: 512)")
    parser.add_argument(
        "--learning-rate",
        type=float,
        default=2e-5,
        help="Learning rate (default: 2e-5)",
    )
    parser.add_argument(
        "--validation-split",
        type=float,
        default=0.1,
        help="Validation fraction 0..1 (default: 0.1)",
    )
    parser.add_argument(
        "--lora-rank",
        type=int,
        default=16,
        help="LoRA rank (default: 16)",
    )
    parser.add_argument(
        "--lora-alpha",
        type=int,
        default=32,
        help="LoRA alpha (default: 32)",
    )
    args = parser.parse_args()

    data_path = Path(args.data).resolve()
    if not data_path.exists():
        print(f"[ERROR] Dataset not found: {data_path}", file=sys.stderr)
        sys.exit(1)
    if data_path.suffix.lower() not in (".json", ".jsonl"):
        print(
            "[ERROR] Dataset must be .json or .jsonl. Use keys: instruction/question, output/answer.",
            file=sys.stderr,
        )
        sys.exit(1)

    output_dir = Path(args.output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    # Patch so train_core doesn't call the app API
    try:
        import training.task_state as task_state
        import training.output as output
        task_state.update_task = _noop
        output.emit_progress = _noop
    except ImportError as e:
        print(f"[WARN] Could not patch task_state/output: {e}", file=sys.stderr)

    try:
        from training.config import get_training_config
        from training.train_core import (
            load_model_and_tokenizer,
            load_and_prepare_data,
            train,
            save_model,
        )
    except ImportError as e:
        print(f"[ERROR] Missing dependencies: {e}. Install torch, transformers, peft.", file=sys.stderr)
        sys.exit(1)

    training_config = get_training_config({
        "epochs": args.epochs,
        "batchSize": args.batch_size,
        "maxLength": args.max_length,
        "learningRate": args.learning_rate,
        "validationSplit": args.validation_split,
        "loraRank": args.lora_rank,
        "loraAlpha": args.lora_alpha,
        "autoConvertToGGUF": False,
    })
    config = {
        "modelInfo": {"modelId": args.model},
        "trainingConfig": training_config,
        "localDatasetFiles": [str(data_path)],
        "datasetIds": [],
    }

    print("[INFO] Loading model and tokenizer...", file=sys.stderr, flush=True)
    model, tokenizer = load_model_and_tokenizer(config, config["modelInfo"])

    print("[INFO] Loading dataset...", file=sys.stderr, flush=True)
    # db_path unused when only localDatasetFiles is set
    train_ds, val_ds = load_and_prepare_data(config, tokenizer, db_path="")
    if len(train_ds) == 0:
        print("[ERROR] No valid training examples. Check instruction/output (or question/answer) in your data.", file=sys.stderr)
        sys.exit(1)
    print(f"[INFO] Training examples: {len(train_ds)}, validation: {len(val_ds) if val_ds else 0}", file=sys.stderr, flush=True)

    print("[INFO] Starting training...", file=sys.stderr, flush=True)
    final_logs = train(
        config,
        model,
        tokenizer,
        train_ds,
        val_ds,
        task_id="standalone",
        api_url="",
        models_dir=output_dir,
        progress_file_path=None,
    )
    final_metrics = {}
    if final_logs:
        last = final_logs[-1] if isinstance(final_logs, list) else final_logs
        if isinstance(last, dict):
            final_metrics = {"train_loss": last.get("loss"), "final_loss": last.get("loss")}

    model_path = save_model(
        model,
        tokenizer,
        config["modelInfo"],
        training_config,
        output_dir,
        final_metrics,
    )
    print(f"[INFO] Done. Model saved to: {model_path}", file=sys.stderr, flush=True)
    print(model_path)


if __name__ == "__main__":
    main()
