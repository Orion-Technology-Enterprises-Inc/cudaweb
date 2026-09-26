#!/usr/bin/env python3
"""Machine-readable NVIDIA GPU stats for the Electron main process.

Replaces get_mps_memory.py. Emits one JSON object on stdout and always exits
0 for "I ran and here is what I found" - the caller distinguishes states by
reading `available`, not by exit code.

Prefers NVML (pynvml / nvidia-ml-py) because it reports per-process VRAM and
utilisation without shelling out. Falls back to `nvidia-smi`, then to torch.

Schema:
    {
      "available": bool,
      "error": str | null,
      "driver_version": str | null,
      "cuda_version": str | null,
      "source": "nvml" | "nvidia-smi" | "torch" | null,
      "device_count": int,
      "devices": [ {index, name, utilization, memory_used, memory_total,
                    memory_percentage, temperature, power_watts,
                    compute_capability} ],
      # aggregate over all devices, for the old single-GPU callers
      "memory_used": int, "memory_total": int, "memory_percentage": float,
      "utilization": float
    }
Byte counts are bytes. Percentages are 0-100 floats.
"""

import json
import subprocess
import sys


def _empty(error=None, source=None):
    return {
        "available": False,
        "error": error,
        "driver_version": None,
        "cuda_version": None,
        "source": source,
        "device_count": 0,
        "devices": [],
        "memory_used": 0,
        "memory_total": 0,
        "memory_percentage": 0.0,
        "utilization": 0.0,
    }


def _aggregate(result):
    devs = result["devices"]
    result["device_count"] = len(devs)
    if not devs:
        return result
    result["available"] = True
    used = sum(d["memory_used"] for d in devs)
    total = sum(d["memory_total"] for d in devs)
    result["memory_used"] = used
    result["memory_total"] = total
    result["memory_percentage"] = (used / total * 100.0) if total else 0.0
    result["utilization"] = sum(d["utilization"] for d in devs) / len(devs)
    return result


def _via_nvml():
    import pynvml

    pynvml.nvmlInit()
    try:
        out = _empty(source="nvml")
        try:
            out["driver_version"] = pynvml.nvmlSystemGetDriverVersion()
            if isinstance(out["driver_version"], bytes):
                out["driver_version"] = out["driver_version"].decode()
        except Exception:
            pass
        try:
            raw = pynvml.nvmlSystemGetCudaDriverVersion_v2()
            out["cuda_version"] = f"{raw // 1000}.{(raw % 1000) // 10}"
        except Exception:
            pass

        for i in range(pynvml.nvmlDeviceGetCount()):
            h = pynvml.nvmlDeviceGetHandleByIndex(i)
            name = pynvml.nvmlDeviceGetName(h)
            if isinstance(name, bytes):
                name = name.decode()
            mem = pynvml.nvmlDeviceGetMemoryInfo(h)

            def _try(fn, default=None):
                try:
                    return fn()
                except Exception:
                    return default

            util = _try(lambda: pynvml.nvmlDeviceGetUtilizationRates(h).gpu, 0) or 0
            temp = _try(lambda: pynvml.nvmlDeviceGetTemperature(h, pynvml.NVML_TEMPERATURE_GPU))
            power = _try(lambda: pynvml.nvmlDeviceGetPowerUsage(h) / 1000.0)
            cc = _try(lambda: "%d.%d" % pynvml.nvmlDeviceGetCudaComputeCapability(h))

            out["devices"].append({
                "index": i,
                "name": name,
                "utilization": float(util),
                "memory_used": int(mem.used),
                "memory_total": int(mem.total),
                "memory_percentage": (mem.used / mem.total * 100.0) if mem.total else 0.0,
                "temperature": temp,
                "power_watts": power,
                "compute_capability": cc,
            })
        return _aggregate(out)
    finally:
        try:
            pynvml.nvmlShutdown()
        except Exception:
            pass


def _via_smi():
    q = "index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,compute_cap"
    raw = subprocess.run(
        ["nvidia-smi", f"--query-gpu={q}", "--format=csv,noheader,nounits"],
        capture_output=True, text=True, timeout=10, check=True,
    ).stdout

    out = _empty(source="nvidia-smi")
    try:
        out["driver_version"] = subprocess.run(
            ["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"],
            capture_output=True, text=True, timeout=10, check=True,
        ).stdout.strip().splitlines()[0].strip()
    except Exception:
        pass

    for line in raw.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            continue

        def num(v, cast=float):
            try:
                return cast(v)
            except (TypeError, ValueError):
                return None

        # nvidia-smi reports memory in MiB with --nounits
        used = (num(parts[3], float) or 0) * 1024 * 1024
        total = (num(parts[4], float) or 0) * 1024 * 1024
        out["devices"].append({
            "index": num(parts[0], int) or 0,
            "name": parts[1],
            "utilization": num(parts[2]) or 0.0,
            "memory_used": int(used),
            "memory_total": int(total),
            "memory_percentage": (used / total * 100.0) if total else 0.0,
            "temperature": num(parts[5], int) if len(parts) > 5 else None,
            "power_watts": num(parts[6]) if len(parts) > 6 else None,
            "compute_capability": parts[7] if len(parts) > 7 else None,
        })
    return _aggregate(out)


def _via_torch():
    import torch

    if not torch.cuda.is_available():
        return _empty("no CUDA device visible to torch", source="torch")

    out = _empty(source="torch")
    out["cuda_version"] = torch.version.cuda
    for i in range(torch.cuda.device_count()):
        p = torch.cuda.get_device_properties(i)
        free, total = torch.cuda.mem_get_info(i)
        used = total - free
        out["devices"].append({
            "index": i,
            "name": p.name,
            "utilization": 0.0,  # torch cannot report SM utilisation
            "memory_used": int(used),
            "memory_total": int(total),
            "memory_percentage": (used / total * 100.0) if total else 0.0,
            "temperature": None,
            "power_watts": None,
            "compute_capability": f"{p.major}.{p.minor}",
        })
    return _aggregate(out)


def main():
    errors = []
    for probe in (_via_nvml, _via_smi, _via_torch):
        try:
            result = probe()
            if result["devices"]:
                print(json.dumps(result), flush=True)
                return 0
            if result.get("error"):
                errors.append(result["error"])
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{probe.__name__}: {type(exc).__name__}: {exc}")

    print(json.dumps(_empty("; ".join(errors) or "no NVIDIA GPU detected")), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
