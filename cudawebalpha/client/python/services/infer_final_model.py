#!/usr/bin/env python3
"""
Run inference with a trained final_model (Hugging Face format).
Usage: python infer_final_model.py [--model-path PATH] [--prompt "your question"]
"""

import argparse
import sys
from pathlib import Path

def main():
    parser = argparse.ArgumentParser(description="Inference with trained final_model")
    parser.add_argument(
        "--model-path",
        default="./output_qwen_train/final_model",
        help="Path to final_model directory (default: ./output_qwen_train/final_model)",
    )
    parser.add_argument(
        "--prompt",
        default="What is evaluated regarding lighting and signage as part of the exterior inspection in Appendix L?",
        help="User prompt for generation",
    )
    parser.add_argument("--max-new-tokens", type=int, default=256, help="Max new tokens (default: 256)")
    parser.add_argument("--temperature", type=float, default=0.7, help="Sampling temperature (default: 0.7)")
    args = parser.parse_args()

    model_path = Path(args.model_path).resolve()
    if not model_path.exists():
        print(f"[ERROR] Model not found: {model_path}", file=sys.stderr)
        sys.exit(1)

    try:
        from transformers import AutoModelForCausalLM, AutoTokenizer
        from peft import PeftModel
        import torch
    except ImportError as e:
        print(f"[ERROR] Install transformers, peft and torch: {e}", file=sys.stderr)
        sys.exit(1)

    tokenizer = AutoTokenizer.from_pretrained(str(model_path))
    # Check if this is LoRA adapters only (no full model weights)
    has_adapter = (model_path / "adapter_config.json").exists()
    has_weights = (model_path / "model.safetensors").exists() or (model_path / "pytorch_model.bin").exists()

    if has_adapter and not has_weights:
        # Load base model from training_config then apply adapters
        import json
        config_path = model_path / "training_config.json"
        if config_path.exists():
            with open(config_path) as f:
                base_id = json.load(f).get("model_info", {}).get("modelId", "Qwen/Qwen3-0.6B")
        else:
            base_id = "Qwen/Qwen3-0.6B"
        print(f"[INFO] Loading base model {base_id} + adapters from {model_path}...", file=sys.stderr, flush=True)
        model = AutoModelForCausalLM.from_pretrained(base_id, trust_remote_code=True)
        model = PeftModel.from_pretrained(model, str(model_path))
        model = model.merge_and_unload()
    else:
        print(f"[INFO] Loading full model from {model_path}...", file=sys.stderr, flush=True)
        model = AutoModelForCausalLM.from_pretrained(str(model_path))

    device = "cuda" if torch.cuda.is_available() else ("mps" if torch.backends.mps.is_available() else "cpu")
    model = model.to(device)
    print(f"[INFO] Using device: {device}", file=sys.stderr, flush=True)

    messages = [{"role": "user", "content": args.prompt}]
    text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = tokenizer(text, return_tensors="pt").to(device)

    print("[INFO] Generating...", file=sys.stderr, flush=True)
    with torch.no_grad():
        outputs = model.generate(
            **inputs,
            max_new_tokens=args.max_new_tokens,
            do_sample=True,
            temperature=args.temperature,
            pad_token_id=tokenizer.eos_token_id,
        )

    response = tokenizer.decode(outputs[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
    print("\n--- Response ---\n")
    print(response.strip())
    print("\n--- End ---")


if __name__ == "__main__":
    main()
