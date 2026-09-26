#!/usr/bin/env python3
"""Human-readable CUDA capability check for a CudaWeb node.

Replaces the Apple-Silicon check_mps.py. Run this to verify a machine can
join the fleet as a worker:

    python check_cuda.py

Exit codes: 0 = usable GPU, 1 = torch missing/broken, 2 = no CUDA device.
"""

import sys

BAR = "=" * 66


def _fmt_gb(n_bytes: int) -> str:
    return f"{n_bytes / (1024 ** 3):.2f} GB"


def main() -> int:
    try:
        import torch
    except ImportError:
        print("ERROR: PyTorch is not installed.")
        print("Install it with: pip install -r requirements-cuda.txt")
        return 1

    print(BAR)
    print("CudaWeb - CUDA capability check")
    print(BAR)
    print(f"PyTorch        : {torch.__version__}")
    print(f"Built for CUDA : {torch.version.cuda or 'CPU-only build'}")
    print(f"cuDNN          : {torch.backends.cudnn.version() or 'n/a'}")

    if not torch.cuda.is_available():
        print("\n[x] No CUDA device visible.")
        print("    - Is an NVIDIA GPU present?")
        print("    - Is the driver installed? Run: nvidia-smi")
        print("    - This may be a CPU-only PyTorch build; reinstall with")
        print("      requirements-cuda.txt.")
        return 2

    count = torch.cuda.device_count()
    print(f"\n[ok] {count} CUDA device(s) visible\n")

    total_vram = 0
    for i in range(count):
        p = torch.cuda.get_device_properties(i)
        free, total = torch.cuda.mem_get_info(i)
        total_vram += total
        print(f"  cuda:{i}  {p.name}")
        print(f"          compute capability : sm_{p.major}{p.minor}")
        print(f"          VRAM total / free  : {_fmt_gb(total)} / {_fmt_gb(free)}")
        print(f"          multiprocessors    : {p.multi_processor_count}")

    print(f"\n  fleet-visible VRAM on this node: {_fmt_gb(total_vram)}")

    # Prove a kernel actually launches - a visible device is not the same as
    # a working one (driver/runtime mismatch shows up right here).
    try:
        a = torch.randn(512, 512, device="cuda")
        b = (a @ a).sum().item()
        assert b == b  # NaN check
        torch.cuda.synchronize()
        print("  [ok] test matmul executed on device")
    except Exception as exc:
        print(f"  [x] device is visible but a kernel failed to run: {exc}")
        return 2

    bf16 = torch.cuda.is_bf16_supported()
    print(f"  bfloat16 supported : {bf16}")

    try:
        import flash_attn  # noqa: F401
        attn = "flash_attention_2"
    except ImportError:
        attn = "sdpa"
    print(f"  attention backend  : {attn}")

    print(f"\n{BAR}")
    print("Fine-tuning outlook")
    print(BAR)
    gb = total_vram / (1024 ** 3)
    if gb >= 40:
        print("  LoRA on 30B-70B class models, or full fine-tune up to ~7B.")
    elif gb >= 20:
        print("  QLoRA on 30B class, LoRA on 7B-14B comfortably.")
    elif gb >= 10:
        print("  QLoRA on 7B-14B. VLM fine-tuning at small image resolution.")
    elif gb >= 6:
        print("  QLoRA on 1B-7B only. Expect to lean on gradient checkpointing.")
    else:
        print("  Under 6 GB - viable as a cudawebDC block server, marginal for training.")
    if not bf16:
        print("  Note: no bfloat16 (pre-Ampere) - training falls back to fp16.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"ERROR: {exc}")
        import traceback
        traceback.print_exc()
        raise SystemExit(1)
