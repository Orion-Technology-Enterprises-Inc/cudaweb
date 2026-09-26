"""
Module for scanning and managing trained models.
This module scans for trained GGUF models and provides functionality to load them into Ollama.

Uses centralized path utilities from path_utils to ensure consistent path resolution
across development and production environments.
"""

import os
import sys
import json
import sqlite3
from pathlib import Path
from typing import List, Dict, Any, Optional
from datetime import datetime
from path_utils import (
    get_user_data_dir,
    get_models_dir,
    get_db_path,
    get_candidate_trained_models_dirs,
    get_primary_trained_models_dir,
)
from model_template_util import get_model_template, get_model_stop_tokens


def get_task_info(db_path: str, task_id: str) -> Optional[Dict[str, Any]]:
    """Get task information from database."""
    try:
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        cursor.execute("SELECT * FROM Task WHERE id = ?", (task_id,))
        row = cursor.fetchone()

        if not row:
            conn.close()
            return None

        task = dict(row)
        conn.close()
        return task
    except Exception as e:
        print(f"[ERROR] Failed to get task info: {e}", file=sys.stderr, flush=True)
        return None


def scan_trained_models() -> List[Dict[str, Any]]:
    """
    Scan for all trained GGUF models across all possible locations.

    Scans multiple directories to find models regardless of where they were created~
    (development vs production, different app name variants, etc.).
    Deduplicates by task_id - first found location takes priority.

    Returns:
        List of model dictionaries with the following keys:
        - task_id: Task ID
        - model_id: Model identifier
        - gguf_path: Path to GGUF file
        - base_model: Base model name
        - model_path: Path to model directory
        - created_at: Creation timestamp
        - updated_at: Update timestamp
    """
    models = []
    seen_task_ids = set()  # Dedupe by task_id

    # Get all candidate directories to scan
    candidate_dirs = get_candidate_trained_models_dirs()

    if not candidate_dirs:
        print("[INFO] No trained models directories found", file=sys.stderr, flush=True)
        return models

    print(
        f"[INFO] Scanning {len(candidate_dirs)} directories for trained models",
        file=sys.stderr,
        flush=True,
    )
    for d in candidate_dirs:
        print(f"[INFO]   - {d}", file=sys.stderr, flush=True)

    # Get database path
    db_path = get_db_path()

    # Scan each candidate directory
    for trained_models_dir in candidate_dirs:
        print(f"[DEBUG] Scanning: {trained_models_dir}", file=sys.stderr, flush=True)

        try:
            task_dirs = list(trained_models_dir.iterdir())
        except PermissionError as e:
            print(
                f"[WARN] Permission denied accessing {trained_models_dir}: {e}",
                file=sys.stderr,
                flush=True,
            )
            continue
        except Exception as e:
            print(
                f"[WARN] Error listing {trained_models_dir}: {e}",
                file=sys.stderr,
                flush=True,
            )
            continue

        for task_dir in task_dirs:
            if not task_dir.is_dir():
                continue

            task_id = task_dir.name

            # Skip if we already found this task in a higher-priority location
            if task_id in seen_task_ids:
                print(
                    f"[DEBUG] Skipping duplicate task_id: {task_id}",
                    file=sys.stderr,
                    flush=True,
                )
                continue

            # Process this model with error handling per-model
            try:
                model_entry = _process_task_directory(task_dir, task_id, db_path)
                if model_entry:
                    seen_task_ids.add(task_id)
                    models.append(model_entry)
            except Exception as e:
                print(
                    f"[WARN] Error processing task {task_id}: {e}",
                    file=sys.stderr,
                    flush=True,
                )
                continue

    print(f"[INFO] Found {len(models)} trained models", file=sys.stderr, flush=True)
    return models


def _process_task_directory(
    task_dir: Path, task_id: str, db_path: Optional[str]
) -> Optional[Dict[str, Any]]:
    """
    Process a single task directory and extract model information.

    Args:
        task_dir: Path to task directory
        task_id: Task ID (directory name)
        db_path: Path to database, or None

    Returns:
        Model dictionary, or None if not a valid model
    """
    # Models are saved in final_model subdirectory
    # Check both locations for backward compatibility:
    # 1. {task_dir}/final_model/model_manifest.json (current structure)
    # 2. {task_dir}/model_manifest.json (legacy structure)
    final_model_dir = task_dir / "final_model"
    manifest_path = None

    if final_model_dir.exists():
        # Current structure: manifest is in final_model subdirectory
        manifest_path = final_model_dir / "model_manifest.json"
        model_base_dir = final_model_dir
    else:
        # Legacy structure: manifest is in task directory root
        manifest_path = task_dir / "model_manifest.json"
        model_base_dir = task_dir

    # Try to load manifest, or fall back to training_config.json
    manifest = None
    if manifest_path.exists():
        try:
            with open(manifest_path, "r") as f:
                manifest = json.load(f)
            print(
                f"[DEBUG] Task {task_id}: Found manifest at {manifest_path}",
                file=sys.stderr,
                flush=True,
            )
        except Exception as e:
            print(
                f"[WARN] Failed to read manifest for {task_id}: {e}",
                file=sys.stderr,
                flush=True,
            )

    # If no manifest, try to create one from training_config.json
    if not manifest and final_model_dir.exists():
        training_config_path = final_model_dir / "training_config.json"
        if training_config_path.exists():
            try:
                with open(training_config_path, "r") as f:
                    training_config = json.load(f)
                # Create a minimal manifest from training_config
                model_info = training_config.get("model_info", {})
                training_cfg = training_config.get("training_config", {})
                manifest = {
                    "taskId": task_id,
                    "modelPath": str(model_base_dir),
                    "createdAt": None,  # Will try to get from file mtime
                    "metadata": {
                        "baseModel": model_info.get("modelId")
                        or model_info.get("modelName", "unknown")
                    },
                    "model_info": model_info,
                    "training_config": training_cfg,
                }
                # Try to get creation time from file
                try:
                    manifest["createdAt"] = datetime.fromtimestamp(
                        training_config_path.stat().st_mtime
                    ).isoformat()
                except:
                    pass
                print(
                    f"[INFO] Task {task_id}: Created manifest from training_config.json",
                    file=sys.stderr,
                    flush=True,
                )
            except Exception as e:
                print(
                    f"[WARN] Failed to read training_config.json for {task_id}: {e}",
                    file=sys.stderr,
                    flush=True,
                )

    if not manifest:
        print(
            f"[DEBUG] Task {task_id}: No manifest or training_config.json found, skipping",
            file=sys.stderr,
            flush=True,
        )
        return None

    print(
        f"[DEBUG]   Model base directory: {model_base_dir}", file=sys.stderr, flush=True
    )

    # Get GGUF path: priority 1 = task note (from conversion pipeline), 2 = manifest, 3 = filesystem
    gguf_path = None
    if db_path:
        task_info = get_task_info(db_path, task_id)
        if task_info and task_info.get("note"):
            try:
                note = task_info["note"]
                note_data = json.loads(note) if isinstance(note, str) else note
                if isinstance(note_data, dict) and note_data.get("ggufPath"):
                    p = Path(note_data["ggufPath"])
                    if p.exists() and p.is_file():
                        gguf_path = p
                        print(
                            f"[DEBUG] Task {task_id}: Using GGUF path from task note",
                            file=sys.stderr,
                            flush=True,
                        )
            except Exception:
                pass

    if not gguf_path or not gguf_path.exists():
        if "artifacts" in manifest and "gguf" in manifest["artifacts"]:
            gguf_relative = manifest["artifacts"]["gguf"]
            gguf_path = model_base_dir / gguf_relative
            if not gguf_path.exists():
                if os.path.isabs(gguf_relative):
                    if os.path.exists(gguf_relative):
                        gguf_path = Path(gguf_relative)
                    else:
                        gguf_path = None
                else:
                    gguf_path = task_dir / gguf_relative
                    if not gguf_path.exists():
                        gguf_path = None

    # If not in manifest, try to find GGUF files in gguf subdirectory
    if not gguf_path or not gguf_path.exists():
        gguf_dir = model_base_dir / "gguf"
        if not gguf_dir.exists():
            gguf_dir = task_dir / "gguf"
        if gguf_dir.exists():
            gguf_files = list(gguf_dir.glob("*.gguf"))
            if gguf_files:
                gguf_path = max(gguf_files, key=lambda p: p.stat().st_size)

    # Fallback: pipeline may write to task_dir/artifacts/merged_model_<ts>/gguf/
    if (not gguf_path or not gguf_path.exists()) and (task_dir / "artifacts").exists():
        for d in (task_dir / "artifacts").iterdir():
            if d.is_dir() and d.name.startswith("merged_model_"):
                art_gguf_dir = d / "gguf"
                if art_gguf_dir.exists():
                    gguf_files = list(art_gguf_dir.glob("*.gguf"))
                    if gguf_files:
                        gguf_path = max(
                            gguf_files,
                            key=lambda p: (p.stat().st_mtime, p.stat().st_size),
                        )
                        print(
                            f"[DEBUG] Task {task_id}: Using GGUF from artifacts: {gguf_path}",
                            file=sys.stderr,
                            flush=True,
                        )
                        break
            if gguf_path and gguf_path.exists():
                break

    # Note: We include models even without GGUF files so users can convert them
    if not gguf_path or not gguf_path.exists():
        gguf_path = None
        print(
            f"[INFO] Task {task_id}: No GGUF file found - model can be converted to GGUF",
            file=sys.stderr,
            flush=True,
        )

    # Get base model from manifest or training_config
    base_model = "unknown"

    # Priority 1: manifest metadata
    if "metadata" in manifest and "baseModel" in manifest["metadata"]:
        base_model = manifest["metadata"]["baseModel"]

    # Priority 2: manifest model_info
    if base_model == "unknown" and "model_info" in manifest:
        model_info = manifest.get("model_info", {})
        base_model = model_info.get("modelId") or model_info.get("modelName", "unknown")

    # Priority 3: training_config.json (if not already found)
    if base_model == "unknown" and (model_base_dir / "training_config.json").exists():
        try:
            with open(model_base_dir / "training_config.json", "r") as f:
                training_config = json.load(f)
                model_info = training_config.get("model_info", {})
                base_model = model_info.get("modelId") or model_info.get(
                    "modelName", "unknown"
                )
        except:
            pass

    # Clean up base_model: if it's a cache path, extract model name
    if base_model != "unknown" and "/.cache/huggingface/hub/models--" in base_model:
        # Extract model name from cache path: models--org--model
        try:
            parts = base_model.split("models--")
            if len(parts) > 1:
                model_part = parts[1].split("/")[0]
                # Convert models--org--model to org/model
                base_model = model_part.replace("--", "/")
        except:
            pass

    # Get task info from database if available
    model_id = task_id
    if db_path:
        task_info = get_task_info(db_path, task_id)
        if task_info:
            # Try to get model_id from note
            note = task_info.get("note")
            if note:
                try:
                    if isinstance(note, str):
                        note_data = json.loads(note)
                    else:
                        note_data = note
                    if "modelId" in note_data:
                        model_id = note_data["modelId"]
                except:
                    pass

    # Generate human-readable model name
    # Priority: base_model (Trained) > Model {task_id}
    #
    # base_model is frequently an absolute path - a model the app downloaded
    # lives under models/downloaded/Org/Name - so this produced names like
    # "C:/Users/.../downloaded/HuggingFaceTB/SmolLM2-135M-Instruct (Trained)".
    # In a narrow sidebar every trained model then looked identical up to the
    # last few characters, and the text ran off the row.
    model_name = None
    if base_model and base_model != "unknown":
        model_name = f"{short_model_label(base_model)} (Trained)"
    else:
        model_name = f"Model {task_id}"

    # Validate GGUF when present (for UI/API: loadable by Ollama = magic + tensor count > 0)
    gguf_valid = None
    if gguf_path and gguf_path.exists():
        try:
            from gguf_converter import is_gguf_valid_for_ollama
            gguf_valid, _ = is_gguf_valid_for_ollama(gguf_path)
        except ImportError:
            gguf_valid = None  # Unknown if gguf_converter not available

    # The merged HF model, when the GGUF export left one behind. This is what
    # makes the model usable without Ollama - see find_merged_hf_dir.
    merged_path = find_merged_hf_dir(model_base_dir, task_dir, gguf_path)

    gguf_size = None
    quantization = None
    if gguf_path and gguf_path.exists():
        try:
            gguf_size = gguf_path.stat().st_size
        except OSError:
            gguf_size = None
        quantization = quantization_from_filename(gguf_path.name)

    # Create model entry
    # Use model_base_dir for model_path (points to final_model if it exists, otherwise task_dir)
    model_entry = {
        "task_id": task_id,
        "model_id": model_id,
        "gguf_path": str(gguf_path.resolve()) if gguf_path else None,
        "base_model": base_model,
        "model_name": model_name,
        "model_path": str(model_base_dir.resolve()),
        "created_at": manifest.get("createdAt"),
        "updated_at": manifest.get("updatedAt"),
        "has_gguf": gguf_path is not None and gguf_path.exists(),
        "gguf_valid": gguf_valid,
        "merged_path": merged_path,
        "has_merged": merged_path is not None,
        # Reported rather than guessed. The UI used to print a hardcoded
        # "Q8_0" chip and a "0 B" size for every model, because neither field
        # was ever sent - confident, uniform, and wrong.
        "file_size": gguf_size,
        "quantization": quantization,
    }

    print(f"[DEBUG] Task {task_id}: Added model to list", file=sys.stderr, flush=True)
    print(f"[DEBUG]   GGUF path: {gguf_path}", file=sys.stderr, flush=True)
    print(f"[DEBUG]   Model path: {model_base_dir}", file=sys.stderr, flush=True)

    return model_entry


def quantization_from_filename(filename: str):
    """The output type a converted GGUF was written with, from its name.

    convert_hf_to_gguf.py is invoked as model-<outtype>.gguf, so the name is
    authoritative for anything this app produced. Returns None rather than a
    guess for a file named some other way - an unknown value is better left
    blank than stated wrongly.
    """
    if not filename:
        return None
    stem = str(filename).rsplit(".", 1)[0]
    known = ("f32", "f16", "bf16", "q8_0", "q6_k", "q5_k_m", "q4_k_m", "q4_0", "tq1_0", "tq2_0")
    lowered = stem.lower()
    for name in sorted(known, key=len, reverse=True):
        if lowered.endswith("-" + name) or lowered == name:
            return name.upper() if name.startswith("q") or name.startswith("t") else name
    return None


def short_model_label(name: str) -> str:
    """The last meaningful segment of a model id or path, for display.

    "Qwen/Qwen2.5-3B-Instruct" keeps its shape; an absolute path is reduced to
    its final directory. HF cache decoration and snapshot revisions are
    unwound so the answer is a name rather than a checksum.
    """
    if not name:
        return ""
    text = str(name).strip().replace("\\", "/")
    if "models--" in text:
        return text.split("models--")[-1].split("/")[0].replace("--", "/")
    segments = [seg for seg in text.split("/") if seg and seg != "snapshots"]
    # A 40-character hex segment is a git revision, never a name.
    segments = [
        seg
        for seg in segments
        if not (len(seg) == 40 and all(c in "0123456789abcdef" for c in seg.lower()))
    ]
    if not segments:
        return str(name)
    # A plain "org/name" id is already the friendly form; keep both halves.
    if len(segments) == 2 and "/" in text and ":" not in text and not text.startswith("/"):
        return "/".join(segments)
    return segments[-1]


def find_merged_hf_dir(model_base_dir: Path, task_dir: Path, gguf_path=None):
    """The merged Hugging Face model a GGUF export leaves behind, if there is one.

    Converting to GGUF merges the LoRA adapters into the base weights and writes
    a complete HF model - config, safetensors, tokenizer - next to the .gguf.
    Ollama cannot read that directory, but this app's own Local HF provider can,
    which is the difference between a trained model being usable on a machine
    with no Ollama installed and not being usable at all.

    Returns an absolute path string, or None when no loadable directory exists.
    """
    candidates = []
    if gguf_path:
        candidates.append(Path(gguf_path).parent / "merged")
    candidates.append(model_base_dir / "gguf" / "merged")
    candidates.append(task_dir / "gguf" / "merged")
    candidates.append(model_base_dir / "merged")

    artifacts = task_dir / "artifacts"
    if artifacts.exists():
        try:
            for d in sorted(artifacts.iterdir()):
                if d.is_dir() and d.name.startswith("merged_model_"):
                    candidates.append(d / "gguf" / "merged")
                    candidates.append(d)
        except OSError:
            pass

    seen = set()
    for cand in candidates:
        try:
            resolved = cand.resolve()
        except OSError:
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        if is_loadable_hf_dir(resolved):
            return str(resolved)
    return None


def is_loadable_hf_dir(path: Path) -> bool:
    """A directory transformers can actually load: config, weights, tokenizer.

    Checked rather than assumed, because half a merge - a config.json written
    before the process died - would otherwise be offered to the user as a
    working model and fail minutes later inside the worker.
    """
    try:
        if not path.is_dir():
            return False
        if not (path / "config.json").is_file():
            return False
        has_weights = any(path.glob("*.safetensors")) or any(path.glob("*.bin"))
        if not has_weights:
            return False
        has_tokenizer = any(
            (path / name).is_file()
            for name in (
                "tokenizer.json",
                "tokenizer_config.json",
                "tokenizer.model",
                "vocab.json",
            )
        )
        return has_tokenizer
    except OSError:
        return False


def load_model_into_ollama(model_dict: Dict[str, Any]) -> bool:
    """
    Load a GGUF model into Ollama via Ollama API or CLI fallback.
    Uses stdlib urllib only (no extra dependencies).
    """
    from urllib.request import Request, urlopen
    from urllib.error import URLError, HTTPError

    try:
        gguf_path = model_dict.get("gguf_path")
        model_id = model_dict.get("model_id")
        base_model = model_dict.get("base_model", "model")

        if not gguf_path or not os.path.exists(gguf_path):
            print(
                f"[ERROR] GGUF file not found: {gguf_path}", file=sys.stderr, flush=True
            )
            return False

        # Validate GGUF (magic + structure + tensor count > 0) before loading into Ollama
        try:
            from gguf_converter import is_gguf_valid_for_ollama
            valid, msg = is_gguf_valid_for_ollama(gguf_path)
            if not valid:
                print(
                    f"[ERROR] GGUF file invalid for Ollama: {msg}", file=sys.stderr, flush=True
                )
                return False
        except ImportError:
            pass  # Skip validation if gguf_converter not available

        if not model_id:
            print(f"[ERROR] model_id is required", file=sys.stderr, flush=True)
            return False

        # Ollama API endpoint
        # OLLAMA_ENGINE_ENDPOINT is this machine's own engine, set by the app.
        # It differs from 11434 when NVIDIA PAIR is installed: PAIR's router
        # there may send a create to a different paired machine.
        ollama_endpoint = (
            os.environ.get("OLLAMA_ENGINE_ENDPOINT")
            or os.environ.get("OLLAMA_ENDPOINT")
            or "http://localhost:11434"
        )

        # Resolve GGUF path to absolute path for Modelfile
        gguf_absolute = str(Path(gguf_path).resolve())

        # Get appropriate template and stop tokens based on base model
        template = get_model_template(base_model)
        stop_tokens = get_model_stop_tokens(base_model)

        print(f"[INFO] Base model: {base_model}", file=sys.stderr, flush=True)
        print(
            f"[INFO] Using chat template for: {'qwen' if 'qwen' in base_model.lower() else base_model}",
            file=sys.stderr,
            flush=True,
        )

        # Create Modelfile content with proper template and parameters
        # Quote FROM path when it contains spaces to avoid 400 Bad Request from Ollama API
        from_line = f'FROM "{gguf_absolute}"' if " " in gguf_absolute else f"FROM {gguf_absolute}"
        modelfile_content = f"{from_line}\n"
        modelfile_content += f'\nTEMPLATE """{template}"""\n'

        # Add stop tokens as PARAMETER directives
        for token in stop_tokens:
            # Escape quotes in stop tokens
            escaped_token = token.replace('"', '\\"')
            modelfile_content += f'PARAMETER stop "{escaped_token}"\n'

        # Add reasonable default parameters for fine-tuned models
        modelfile_content += "PARAMETER temperature 0.7\n"
        modelfile_content += "PARAMETER repeat_penalty 1.2\n"

        # Use ollama create API with Modelfile
        create_url = f"{ollama_endpoint}/api/create"

        # Check if Ollama API is reachable (optional; we can fall back to CLI)
        api_available = False
        try:
            with urlopen(f"{ollama_endpoint}/api/tags", timeout=5) as resp:
                api_available = resp.status == 200
        except (URLError, HTTPError, OSError) as e:
            print(
                f"[WARN] Ollama API not reachable at {ollama_endpoint}: {e}. Will try CLI.",
                file=sys.stderr,
                flush=True,
            )

        # Try Ollama API first if reachable, then fall back to CLI
        if api_available:
            try:
                data = {"name": model_id, "modelfile": modelfile_content}
                print(
                    f"[INFO] Creating model {model_id} in Ollama from {gguf_absolute}...",
                    file=sys.stderr,
                    flush=True,
                )
                req = Request(
                    create_url,
                    data=json.dumps(data).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(req, timeout=600) as resp:
                    if resp.status == 200:
                        buffer = b""
                        while True:
                            chunk = resp.read(4096)
                            if not chunk:
                                break
                            buffer += chunk
                            while b"\n" in buffer:
                                line, buffer = buffer.split(b"\n", 1)
                                if line:
                                    try:
                                        progress = json.loads(line.decode("utf-8"))
                                        if "status" in progress:
                                            print(
                                                f"[INFO] {progress['status']}",
                                                file=sys.stderr,
                                                flush=True,
                                            )
                                    except Exception:
                                        pass
                        print(
                            f"[INFO] Successfully created model {model_id} in Ollama",
                            file=sys.stderr,
                            flush=True,
                        )
                        return True
                    err_body = resp.read().decode("utf-8", errors="replace")
                    print(
                        f"[WARN] Ollama API failed HTTP {resp.status}: {err_body}. Trying CLI.",
                        file=sys.stderr,
                        flush=True,
                    )
            except (URLError, HTTPError, OSError) as e:
                print(
                    f"[WARN] Ollama API failed: {e}. Trying CLI.",
                    file=sys.stderr,
                    flush=True,
                )

        # Fallback: ollama CLI (resolve binary so it works in packaged app where PATH is minimal)
        try:
            import shutil
            import subprocess
            import tempfile

            ollama_bin = shutil.which("ollama")
            if not ollama_bin and sys.platform == "darwin":
                for candidate in (
                    "/usr/local/bin/ollama",
                    "/Applications/Ollama.app/Contents/Resources/ollama",
                    "/opt/homebrew/bin/ollama",
                ):
                    if os.path.isfile(candidate) or (
                        os.path.islink(candidate) and os.path.exists(candidate)
                    ):
                        ollama_bin = candidate
                        break
            if not ollama_bin and sys.platform == "win32":
                for candidate in (
                    os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\ollama.exe"),
                    os.path.expandvars(r"%ProgramFiles%\Ollama\ollama.exe"),
                ):
                    if candidate and os.path.isfile(candidate):
                        ollama_bin = candidate
                        break
            if not ollama_bin:
                print(
                    "[ERROR] 'ollama' not found. Install Ollama and ensure it's in PATH or at /usr/local/bin/ollama (macOS).",
                    file=sys.stderr,
                    flush=True,
                )
                return False

            # Create temporary Modelfile
            with tempfile.NamedTemporaryFile(
                mode="w", suffix=".modelfile", delete=False
            ) as modelfile:
                modelfile.write(modelfile_content)
                modelfile_path = modelfile.name

            try:
                # Call ollama create command
                print(
                    f"[INFO] Using CLI to create model {model_id}...",
                    file=sys.stderr,
                    flush=True,
                )
                cli_env = dict(os.environ)
                cli_env["OLLAMA_HOST"] = ollama_endpoint
                result = subprocess.run(
                    [ollama_bin, "create", model_id, "-f", modelfile_path],
                    capture_output=True,
                    text=True,
                    timeout=600,
                    env=cli_env,
                )

                if result.returncode == 0:
                    print(
                        f"[INFO] Successfully created model {model_id} in Ollama via CLI",
                        file=sys.stderr,
                        flush=True,
                    )
                    return True
                else:
                    print(
                        f"[ERROR] CLI command failed: {result.stderr}",
                        file=sys.stderr,
                        flush=True,
                    )
                    return False
            finally:
                # Clean up temp file
                try:
                    os.unlink(modelfile_path)
                except:
                    pass

        except FileNotFoundError:
            print(
                f"[ERROR] 'ollama' command not found. Is Ollama installed and in PATH?",
                file=sys.stderr,
                flush=True,
            )
            return False
        except subprocess.TimeoutExpired:
            print(
                f"[ERROR] CLI command timed out after 10 minutes",
                file=sys.stderr,
                flush=True,
            )
            return False
        except Exception as e:
            print(f"[ERROR] CLI method also failed: {e}", file=sys.stderr, flush=True)
            import traceback

            traceback.print_exc()
            return False

    except Exception as e:
        print(
            f"[ERROR] Failed to load model into Ollama: {e}",
            file=sys.stderr,
            flush=True,
        )
        import traceback

        traceback.print_exc()
        return False


def validate_recent_trained_model() -> Dict[str, Any]:
    """
    Find the most recently updated trained model that has a GGUF and validate it.
    Returns dict with: task_id, gguf_path, model_name, valid (bool), message (str).
    """
    models = scan_trained_models()
    with_gguf = [m for m in models if m.get("gguf_path") and m.get("has_gguf")]
    if not with_gguf:
        return {
            "task_id": None,
            "gguf_path": None,
            "model_name": None,
            "valid": False,
            "message": "No trained model with a GGUF file found.",
        }
    # Sort by updated_at descending (most recent first); fallback to created_at
    def sort_key(m):
        u = m.get("updated_at") or m.get("created_at") or ""
        return (u if isinstance(u, (int, float)) else str(u)) or "0"

    with_gguf.sort(key=sort_key, reverse=True)
    recent = with_gguf[0]
    gguf_path = recent.get("gguf_path")
    valid, message = False, "Unknown"
    tensor_count, kv_count = None, None
    try:
        from gguf_converter import is_gguf_valid_for_ollama, get_gguf_tensor_and_kv_count
        valid, message = is_gguf_valid_for_ollama(gguf_path)
        tensor_count, kv_count = get_gguf_tensor_and_kv_count(gguf_path)
        if valid:
            message = f"GGUF valid for Ollama (tensors={tensor_count}, kv_count={kv_count})."
    except ImportError:
        message = "Cannot validate: gguf_converter not available."
    result = {
        "task_id": recent.get("task_id"),
        "gguf_path": gguf_path,
        "model_name": recent.get("model_name"),
        "valid": valid,
        "message": message,
    }
    if tensor_count is not None:
        result["tensor_count"] = tensor_count
    if kv_count is not None:
        result["kv_count"] = kv_count
    return result


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="Scan trained models / validate recent GGUF")
    parser.add_argument("--validate-recent", action="store_true", help="Validate the most recent trained model's GGUF")
    args = parser.parse_args()
    if args.validate_recent:
        result = validate_recent_trained_model()
        print(json.dumps(result, indent=2))
        sys.exit(0 if result.get("valid") else 1)
    # Default: list models (same as API)
    print(json.dumps(scan_trained_models(), indent=2))
