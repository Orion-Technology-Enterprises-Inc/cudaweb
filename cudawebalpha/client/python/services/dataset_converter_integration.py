"""
Integration helper for using dataset_format_detector with existing code.

This module provides drop-in replacements for existing field mapping logic.
"""

import sys
from typing import Dict, List, Any, Optional
from dataset_format_detector import (
    FormatDetector,
    FieldMapper,
    DatasetConverter,
    convert_dataset,
    convert_to_canonical
)


def convert_item_to_legacy_format(item: Dict[str, Any], format_type: Optional[str] = None) -> Dict[str, Any]:
    """
    Convert item to legacy format (question/answer) for backward compatibility.
    
    This function bridges the new canonical format with the existing codebase
    that expects 'question' and 'answer' fields.
    
    Args:
        item: Source data item
        format_type: Optional format type (auto-detected if not provided)
    
    Returns:
        Dict with 'question', 'answer', 'cot' fields (legacy format)
    """
    # Convert to canonical format
    canonical = convert_to_canonical(item, format_type)
    
    # Convert canonical to legacy format
    legacy = {
        'question': canonical.get('instruction', ''),
        'answer': canonical.get('output', ''),
        'cot': canonical.get('cot', '')
    }
    
    # If instruction is empty but we have input, use input as question
    if not legacy['question'] and canonical.get('input'):
        legacy['question'] = canonical['input']
    
    # Combine system + instruction if both exist
    if canonical.get('system') and legacy['question']:
        legacy['question'] = f"{canonical['system']}\n\n{legacy['question']}"
    elif canonical.get('system') and not legacy['question']:
        legacy['question'] = canonical['system']
    
    return legacy


def convert_dataset_to_legacy_format(
    datasets: List[Dict[str, Any]],
    format_type: Optional[str] = None
) -> List[Dict[str, Any]]:
    """
    Convert entire dataset to legacy format (question/answer).
    
    This is a drop-in replacement for the existing field mapping logic
    in train_model.py.
    
    Args:
        datasets: List of source data items
        format_type: Optional format type (auto-detected if not provided)
    
    Returns:
        List of items with 'question', 'answer', 'cot' fields
    """
    if not datasets:
        return []
    
    # Detect format from first item if not provided
    if not format_type:
        format_type = FormatDetector.detect_format(datasets[0])
        print(f"[INFO] Auto-detected format: {format_type}", file=sys.stderr, flush=True)
    
    # Convert each item
    converted = []
    for item in datasets:
        legacy_item = convert_item_to_legacy_format(item, format_type)
        
        # Only include items that have at least a question
        if legacy_item.get('question'):
            converted.append(legacy_item)
        else:
            print(f"[WARN] Skipping item with no question/instruction field", file=sys.stderr, flush=True)
    
    print(f"[INFO] Converted {len(converted)}/{len(datasets)} items to legacy format", file=sys.stderr, flush=True)
    
    return converted


def smart_field_mapping_for_json(
    data: List[Dict[str, Any]],
    is_oasst_format: bool = False
) -> List[Dict[str, Any]]:
    """
    Smart field mapping for JSON/JSONL data.
    
    This replaces the existing logic in train_model.py's load_local_dataset_files
    for handling JSON/JSONL files.
    
    Args:
        data: List of JSON items
        is_oasst_format: Whether this is OpenAssistant format (needs special handling)
    
    Returns:
        List of items in legacy format (question/answer)
    """
    if not data:
        return []
    
    # OpenAssistant format needs special pairing (keep existing logic)
    if is_oasst_format:
        # Use existing OpenAssistant pairing logic
        # (This is format-specific and works well, so keep it)
        return None  # Signal to use existing logic
    
    # For other formats, use new converter
    return convert_dataset_to_legacy_format(data)


def smart_field_mapping_for_csv(
    csv_rows: List[Dict[str, str]]
) -> List[Dict[str, Any]]:
    """
    Smart field mapping for CSV data.
    
    This replaces the existing CSV field mapping logic in train_model.py.
    
    Args:
        csv_rows: List of CSV rows (as dicts with column names as keys)
    
    Returns:
        List of items in legacy format (question/answer)
    """
    if not csv_rows:
        return []
    
    # Detect format from first row
    format_type = FormatDetector.detect_format(csv_rows[0])
    print(f"[INFO] CSV format detected: {format_type}", file=sys.stderr, flush=True)
    
    # Get field mapping
    field_mapping = FieldMapper.map_fields_auto(csv_rows[0], format_type)
    print(f"[INFO] CSV field mapping: {field_mapping}", file=sys.stderr, flush=True)
    
    # Convert each row
    converted = []
    for row in csv_rows:
        legacy_item = convert_item_to_legacy_format(row, format_type)
        
        if legacy_item.get('question'):
            converted.append(legacy_item)
    
    return converted


# Example usage in train_model.py:
"""
# OLD CODE (in load_local_dataset_files):
row_dict = {}
for key, value in item.items():
    if key.lower() in ['instruction', 'input', 'prompt']:
        row_dict['question'] = str(value) if value is not None else ''
    elif key.lower() in ['output', 'response', 'answer']:
        row_dict['answer'] = str(value) if value is not None else ''
    # ... etc

# NEW CODE (replace with):
from dataset_converter_integration import convert_item_to_legacy_format

legacy_item = convert_item_to_legacy_format(item)
if legacy_item.get('question'):
    datasets.append(legacy_item)
"""

