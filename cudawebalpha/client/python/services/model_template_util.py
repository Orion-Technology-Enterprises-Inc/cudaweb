"""
Shared util for Ollama chat templates and stop tokens by base model family.

Used when creating Ollama models from trained GGUF (Modelfile TEMPLATE and PARAMETER stop).
Also used by the local CUDA worker for prompt fallback and default stop tokens.
Single source of truth for model family -> template/stop mapping.
"""

from typing import Any, Dict, List, Optional, Tuple

# Model family keys; detection order matters (e.g. "tinyllama" before "llama")
FAMILY_QWEN = "qwen"
FAMILY_TINYLLAMA_ZEPHYR = "tinyllama_zephyr"
FAMILY_PHI3 = "phi3"
FAMILY_PHI4 = "phi4"
FAMILY_GEMMA = "gemma"
FAMILY_LLAMA3 = "llama3"
FAMILY_LLAMA_MISTRAL = "llama_mistral"
FAMILY_DEEPSEEK_R1 = "deepseek_r1"
FAMILY_DEFAULT = "default"


def _get_family(base_model: Optional[str]) -> str:
    """Return the template family for the given base model name or path."""
    base_lower = (base_model or "").lower()
    # Checked before qwen/llama: the R1 distills are named
    # "DeepSeek-R1-Distill-Qwen-7B", so a plain "qwen" test swallows them and
    # renders ChatML instead of DeepSeek's own turn markers.
    if "deepseek" in base_lower and "r1" in base_lower:
        return FAMILY_DEEPSEEK_R1
    # Qwen1-3.x, Qwen-VL and Qwen3.5/3.6 all use the ChatML <|im_start|> form.
    if "qwen" in base_lower:
        return FAMILY_QWEN
    if "tinyllama" in base_lower or "zephyr" in base_lower:
        return FAMILY_TINYLLAMA_ZEPHYR
    # Phi-4 moved to ChatML; Phi-3 and earlier use <|user|>/<|end|>.
    if "phi-4" in base_lower or "phi4" in base_lower:
        return FAMILY_PHI4
    if "phi" in base_lower:
        return FAMILY_PHI3
    if "gemma" in base_lower:
        return FAMILY_GEMMA
    # Llama 3+ uses header ids, NOT the Llama-2 [INST] form. Getting this
    # wrong produces fluent-looking output that ignores the system prompt.
    if "llama" in base_lower and any(
        v in base_lower for v in ("llama-3", "llama3", "llama-4", "llama4")
    ):
        return FAMILY_LLAMA3
    if any(x in base_lower for x in ("llama", "mistral", "mixtral", "pixtral")):
        return FAMILY_LLAMA_MISTRAL
    return FAMILY_DEFAULT


# Ollama Modelfile TEMPLATE strings (Go template syntax) per family
_OLLAMA_TEMPLATES: Dict[str, str] = {
    FAMILY_QWEN: """{{ if .System }}<|im_start|>system
{{ .System }}<|im_end|>
{{ end }}{{ if .Prompt }}<|im_start|>user
{{ .Prompt }}<|im_end|>
{{ end }}<|im_start|>assistant
""",
    FAMILY_TINYLLAMA_ZEPHYR: """<|system|>
{{ .System }}</s>
<|user|>
{{ .Prompt }}</s>
<|assistant|>
""",
    FAMILY_PHI3: """{{ if .System }}<|system|>
{{ .System }}<|end|>
{{ end }}<|user|>
{{ .Prompt }}<|end|>
<|assistant|>
""",
    FAMILY_GEMMA: """<start_of_turn>user
{{ .Prompt }}<end_of_turn>
<start_of_turn>model
""",
    FAMILY_PHI4: """{{ if .System }}<|im_start|>system
{{ .System }}<|im_end|>
{{ end }}<|im_start|>user
{{ .Prompt }}<|im_end|>
<|im_start|>assistant
""",
    FAMILY_LLAMA3: """<|begin_of_text|>{{ if .System }}<|start_header_id|>system<|end_header_id|>

{{ .System }}<|eot_id|>{{ end }}<|start_header_id|>user<|end_header_id|>

{{ .Prompt }}<|eot_id|><|start_header_id|>assistant<|end_header_id|>

""",
    FAMILY_DEEPSEEK_R1: """{{ if .System }}{{ .System }}
{{ end }}<｜User｜>{{ .Prompt }}<｜Assistant｜>""",
    FAMILY_LLAMA_MISTRAL: """{{ if .System }}[INST] <<SYS>>
{{ .System }}
<</SYS>>

{{ end }}{{ .Prompt }} [/INST]
""",
    FAMILY_DEFAULT: """{{ if .System }}### System:
{{ .System }}

{{ end }}### Instruction:
{{ .Prompt }}

### Response:
""",
}

# Stop token lists per family (for Ollama PARAMETER stop and local generation)
_STOP_TOKENS: Dict[str, List[str]] = {
    FAMILY_QWEN: ["<|im_end|>", "<|im_start|>"],
    FAMILY_TINYLLAMA_ZEPHYR: ["</s>", "<|user|>", "<|assistant|>"],
    FAMILY_PHI3: ["<|end|>", "<|user|>", "<|assistant|>"],
    FAMILY_PHI4: ["<|im_end|>", "<|im_start|>"],
    FAMILY_LLAMA3: ["<|eot_id|>", "<|end_of_text|>", "<|start_header_id|>"],
    FAMILY_DEEPSEEK_R1: ["<｜end▁of▁sentence｜>", "<｜User｜>"],
    FAMILY_GEMMA: ["<end_of_turn>", "<start_of_turn>"],
    FAMILY_LLAMA_MISTRAL: ["[INST]", "[/INST]", "</s>"],
    FAMILY_DEFAULT: ["</s>", "<|endoftext|>", "\n\n### Response:", "\n\n### Instruction:"],
}


def get_model_template(base_model: Optional[str]) -> str:
    """
    Return the Ollama Modelfile TEMPLATE string for the given base model family.

    Used when creating an Ollama model from a GGUF so the model uses the same
    chat format it was trained with.

    Args:
        base_model: Model name or path (e.g. "Qwen2.5-7B", "Qwen/llama-3-8b").

    Returns:
        Go template string for the Modelfile TEMPLATE directive.
    """
    return _OLLAMA_TEMPLATES[_get_family(base_model)]


def get_model_stop_tokens(base_model: Optional[str]) -> List[str]:
    """
    Return the list of stop tokens for the given base model family.

    Args:
        base_model: Model name or path.

    Returns:
        List of stop strings to use for generation.
    """
    return _STOP_TOKENS[_get_family(base_model)].copy()


def _parse_messages(messages: List[Dict[str, Any]]) -> Tuple[str, str]:
    """Extract system and last user content from a messages list. Returns (system, user_text)."""
    system = ""
    user_text = ""
    for m in messages:
        role = ((m.get("role") or "user") if isinstance(m.get("role"), str) else "user").strip().lower()
        raw = m.get("content")
        content = (raw if isinstance(raw, str) else "").strip()
        if role == "system":
            system = content
        elif role == "user":
            user_text = content
        # Skip assistant messages; we only need the last user turn for the prompt tail
    if not user_text and system:
        user_text = system
        system = ""
    return system, user_text


def _render_prompt(system: str, user_text: str, family: str) -> str:
    """Render (system, user_text) into a single prompt string for the given family."""
    if family == FAMILY_QWEN:
        out = []
        if system:
            out.append(f"<|im_start|>system\n{system}<|im_end|>\n")
        out.append(f"<|im_start|>user\n{user_text}<|im_end|>\n<|im_start|>assistant\n")
        return "".join(out)
    if family == FAMILY_TINYLLAMA_ZEPHYR:
        out = [f"<|system|>\n{system}</s>\n"] if system else []
        out.append(f"<|user|>\n{user_text}</s>\n<|assistant|>\n")
        return "".join(out)
    if family == FAMILY_PHI3:
        out = []
        if system:
            out.append(f"<|system|>\n{system}<|end|>\n")
        out.append(f"<|user|>\n{user_text}<|end|>\n<|assistant|>\n")
        return "".join(out)
    if family == FAMILY_PHI4:
        out = []
        if system:
            out.append(f"<|im_start|>system\n{system}<|im_end|>\n")
        out.append(f"<|im_start|>user\n{user_text}<|im_end|>\n<|im_start|>assistant\n")
        return "".join(out)
    if family == FAMILY_LLAMA3:
        out = ["<|begin_of_text|>"]
        if system:
            out.append(f"<|start_header_id|>system<|end_header_id|>\n\n{system}<|eot_id|>")
        out.append(
            f"<|start_header_id|>user<|end_header_id|>\n\n{user_text}<|eot_id|>"
            f"<|start_header_id|>assistant<|end_header_id|>\n\n"
        )
        return "".join(out)
    if family == FAMILY_DEEPSEEK_R1:
        prefix = f"{system}\n" if system else ""
        return f"{prefix}<｜User｜>{user_text}<｜Assistant｜>"
    if family == FAMILY_GEMMA:
        return f"<start_of_turn>user\n{user_text}<end_of_turn>\n<start_of_turn>model\n"
    if family == FAMILY_LLAMA_MISTRAL:
        if system:
            return f"[INST] <<SYS>>\n{system}\n<</SYS>>\n\n{user_text} [/INST] "
        return f"[INST] {user_text} [/INST] "
    # FAMILY_DEFAULT (Alpaca-style)
    if system:
        return f"### System:\n{system}\n\n### Instruction:\n{user_text}\n\n### Response:\n"
    return f"### Instruction:\n{user_text}\n\n### Response:\n"


def messages_to_prompt(messages: List[Dict[str, Any]], base_model: Optional[str]) -> str:
    """
    Convert chat messages to a single prompt string using the format for this model family.

    Used by the local CUDA worker when tokenizer.apply_chat_template is missing or fails.
    Uses the same format as the Ollama template for that family.

    Args:
        messages: List of dicts with "role" (system/user/assistant) and "content" (str).
        base_model: Model name or path to select the template family.

    Returns:
        Prompt string ending at the assistant turn start (model generates the rest).
    """
    if not messages:
        return ""
    system, user_text = _parse_messages(messages)
    family = _get_family(base_model)
    return _render_prompt(system, user_text, family)
