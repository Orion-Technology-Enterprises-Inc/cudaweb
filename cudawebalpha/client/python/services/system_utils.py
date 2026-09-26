"""
System resource detection and optimization utilities
"""
import os
import sys
from typing import Optional, Tuple

# Try to import psutil for better system resource detection
try:
    import psutil
    HAS_PSUTIL = True
except ImportError:
    HAS_PSUTIL = False


def get_cpu_count() -> int:
    """
    Get CPU core count (physical cores preferred, logical cores as fallback).
    
    Returns:
        Number of CPU cores
    """
    cpu_count = os.cpu_count() or 4
    
    if HAS_PSUTIL:
        try:
            # Try to get physical cores first
            physical_cores = psutil.cpu_count(logical=False)
            if physical_cores:
                return physical_cores
            # Fallback to logical cores
            logical_cores = psutil.cpu_count()
            if logical_cores:
                return logical_cores
        except Exception:
            pass
    
    return cpu_count


def get_available_memory_gb() -> Optional[float]:
    """
    Get available system memory in GB.
    
    Returns:
        Available memory in GB, or None if unable to determine
    """
    if HAS_PSUTIL:
        try:
            mem = psutil.virtual_memory()
            return mem.available / (1024 ** 3)  # Convert to GB
        except Exception:
            pass
    
    return None


def get_total_memory_gb() -> Optional[float]:
    """
    Get total system memory in GB.
    
    Returns:
        Total memory in GB, or None if unable to determine
    """
    if HAS_PSUTIL:
        try:
            mem = psutil.virtual_memory()
            return mem.total / (1024 ** 3)  # Convert to GB
        except Exception:
            pass
    
    return None


def detect_device() -> Tuple[bool, bool, bool]:
    """
    Detect available compute devices.
    
    Returns:
        Tuple of (is_cuda, is_mps, is_cpu) booleans
    """
    import platform
    
    try:
        import torch
        is_cuda = torch.cuda.is_available()
        
        # MPS is only available on macOS 12.3+
        is_mps = False
        if platform.system() == 'Darwin':
            is_mps = hasattr(torch.backends, 'mps') and torch.backends.mps.is_available()
        
        is_cpu = not (is_cuda or is_mps)
        return (is_cuda, is_mps, is_cpu)
    except ImportError:
        # PyTorch not available, assume CPU only
        return (False, False, True)


def get_optimal_dataloader_workers(device_type: str, cpu_count: Optional[int] = None) -> int:
    """
    Get optimal number of dataloader workers based on device and CPU cores.
    
    Args:
        device_type: 'cuda', 'mps', or 'cpu'
        cpu_count: Number of CPU cores (auto-detected if None)
        
    Returns:
        Optimal number of dataloader workers
    """
    if cpu_count is None:
        cpu_count = get_cpu_count()
    
    if device_type == 'mps':
        # MPS: Use fewer workers to avoid issues
        return min(2, max(1, cpu_count // 4))
    elif device_type == 'cuda':
        # CUDA: Can handle more workers, use up to half of CPU cores
        return min(8, max(2, cpu_count // 2))
    else:  # CPU
        # CPU: Use up to 75% of cores for data loading
        return min(8, max(2, int(cpu_count * 0.75)))


def estimate_optimal_sequence_length(
    device_type: str,
    available_memory_gb: Optional[float] = None,
    base_max_length: int = 512
) -> int:
    """
    Estimate optimal sequence length based on device and available memory.
    
    Args:
        device_type: 'cuda', 'mps', or 'cpu'
        available_memory_gb: Available memory in GB (auto-detected if None)
        base_max_length: Base maximum sequence length
        
    Returns:
        Optimal sequence length
    """
    if device_type == 'mps':
        # For MPS, use total memory instead of available memory
        # macOS memory management can free up memory when needed, so we should
        # base our estimate on total system capacity, not current free memory
        total_memory_gb = get_total_memory_gb()
        if total_memory_gb:
            # Estimate: ~2GB per 512 tokens for 7B model with LoRA
            # Use 50% of total memory for safety (allows for OS and other apps)
            safe_memory_gb = total_memory_gb * 0.5
            
            # Adjust based on total system RAM
            if total_memory_gb < 20:
                # For systems with <20GB total RAM (e.g., 18GB): be conservative
                estimated_max_length = int((safe_memory_gb / 2.5) * 512)  # More conservative estimate
                estimated_max_length = max(128, min(estimated_max_length, 256))  # Cap at 256, min 128
                print(f"[INFO] Total RAM: {total_memory_gb:.1f}GB. Using conservative sequence length: {estimated_max_length}", 
                      file=sys.stderr, flush=True)
            else:
                # For systems with >=20GB RAM: can use longer sequences
                estimated_max_length = int((safe_memory_gb / 2) * 512)
                estimated_max_length = max(256, min(estimated_max_length, 512))  # Cap at 512, min 256
                print(f"[INFO] Total RAM: {total_memory_gb:.1f}GB. Using sequence length: {estimated_max_length}", 
                      file=sys.stderr, flush=True)
            
            return min(base_max_length, estimated_max_length)
        else:
            # Fallback: use available memory if total memory detection fails
            if available_memory_gb is None:
                available_memory_gb = get_available_memory_gb()
            if available_memory_gb:
                safe_memory_gb = available_memory_gb * 0.4
                estimated_max_length = int((safe_memory_gb / 2.5) * 512)
                estimated_max_length = max(128, min(estimated_max_length, 256))
                print(f"[INFO] Using available memory ({available_memory_gb:.1f}GB). Sequence length: {estimated_max_length}", 
                      file=sys.stderr, flush=True)
                return min(base_max_length, estimated_max_length)
            return min(base_max_length, 128)
    
    if available_memory_gb is None:
        available_memory_gb = get_available_memory_gb()
    
    if device_type == 'cuda':
        if available_memory_gb:
            # For CUDA, try to use GPU memory
            try:
                import torch
                if torch.cuda.is_available():
                    gpu_memory_gb = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
                    # Use 60% of GPU memory for safety
                    safe_gpu_memory_gb = gpu_memory_gb * 0.6
                    estimated_max_length = int((safe_gpu_memory_gb / 2) * 512)
                    return min(base_max_length, max(256, estimated_max_length))
            except Exception:
                pass
        return base_max_length
    else:  # CPU
        if available_memory_gb:
            # Estimate: ~1GB per 512 tokens for 7B model with LoRA on CPU
            # Use 40% of available memory for safety
            safe_memory_gb = available_memory_gb * 0.4
            estimated_max_length = int((safe_memory_gb / 1) * 512)
            return min(base_max_length, max(128, min(estimated_max_length, 256)))
        else:
            return min(base_max_length, 256)



