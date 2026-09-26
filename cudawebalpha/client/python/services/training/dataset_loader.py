#!/usr/bin/env python3
"""
Dataset loading and conversion module for training script.
Handles loading datasets from files (JSON, JSONL, CSV, Arrow) and converting them to training format.
"""

import json
import os
import sys
from pathlib import Path
from typing import Dict, List, Any, Optional

# Import output for error reporting
try:
    from .output import emit_progress
except ImportError:
    def emit_progress(data):
        print(json.dumps(data), flush=True)


def validate_converted_dataset(
    datasets: List[Dict[str, Any]],
    source_format: str,
    conversion_confidence: float
) -> Dict[str, Any]:
    """
    Validate converted dataset quality.
    
    Args:
        datasets: List of converted dataset items
        source_format: Detected source format name
        conversion_confidence: Overall conversion confidence (0.0-1.0)
        
    Returns:
        {
            'valid': bool,
            'valid_count': int,
            'invalid_count': int,
            'warnings': List[str],
            'errors': List[str],
            'confidence': float,
            'sample_invalid': List[Dict]  # First few invalid items
        }
    """
    if not datasets:
        return {
            'valid': False,
            'valid_count': 0,
            'invalid_count': 0,
            'warnings': [],
            'errors': ['No datasets to validate'],
            'confidence': conversion_confidence,
            'sample_invalid': []
        }
    
    valid_count = 0
    invalid_count = 0
    warnings = []
    errors = []
    sample_invalid = []
    
    for item in datasets:
        is_valid = True
        item_issues = []
        
        # Check required fields
        question = item.get('question', '').strip()
        answer = item.get('answer', '').strip()
        
        if not question:
            is_valid = False
            item_issues.append('Missing question field')
        
        if not answer:
            is_valid = False
            item_issues.append('Missing answer field')
        
        # Check field quality
        if question and len(question) < 3:
            is_valid = False
            item_issues.append('Question too short (< 3 characters)')
        
        if answer and len(answer) < 1:
            is_valid = False
            item_issues.append('Answer too short (< 1 character)')
        
        if question and len(question) > 50000:
            warnings.append(f'Very long question detected ({len(question)} chars)')
        
        if answer and len(answer) > 100000:
            warnings.append(f'Very long answer detected ({len(answer)} chars)')
        
        if is_valid:
            valid_count += 1
        else:
            invalid_count += 1
            if len(sample_invalid) < 5:  # Keep first 5 invalid items
                sample_invalid.append({
                    'item': {k: str(v)[:100] for k, v in item.items()},  # Truncate for display
                    'issues': item_issues
                })
    
    # Calculate validation metrics
    total_count = len(datasets)
    invalid_ratio = invalid_count / total_count if total_count > 0 else 1.0
    
    # Determine overall validity
    valid = True
    if invalid_count == total_count:
        valid = False
        errors.append('All items failed validation')
    elif invalid_ratio > 0.5:
        valid = False
        errors.append(f'Too many invalid items: {invalid_count}/{total_count} ({invalid_ratio*100:.1f}%)')
    elif invalid_ratio > 0.1:
        warnings.append(f'High invalid ratio: {invalid_count}/{total_count} ({invalid_ratio*100:.1f}%)')
    
    # Check confidence
    if conversion_confidence < 0.1:
        valid = False
        errors.append(f'Very low conversion confidence: {conversion_confidence:.2f}')
    elif conversion_confidence < 0.3:
        warnings.append(f'Low conversion confidence: {conversion_confidence:.2f}')
    
    return {
        'valid': valid,
        'valid_count': valid_count,
        'invalid_count': invalid_count,
        'warnings': list(set(warnings)),  # Remove duplicates
        'errors': errors,
        'confidence': conversion_confidence,
        'sample_invalid': sample_invalid,
        'invalid_ratio': invalid_ratio
    }


def convert_item_with_confidence(
    item: Dict[str, Any],
    file_mapping: Optional[Dict] = None
) -> tuple:
    """
    Convert item and return confidence score (0.0-1.0).
    
    Args:
        item: Raw dataset item
        file_mapping: Optional field mapping dict
        
    Returns:
        (converted_item, confidence_score)
    """
    row_dict = {}
    confidence_scores = []
    
    # If explicit field mapping provided, use it (high confidence)
    if file_mapping:
        question_fields = file_mapping.get('question', [])
        answer_field = file_mapping.get('answer', '')
        cot_field = file_mapping.get('cot', '')
        
        # Map question
        if isinstance(question_fields, list) and len(question_fields) > 0:
            question_parts = [str(item.get(f, '')) for f in question_fields if f in item]
            row_dict['question'] = '\n'.join(filter(None, question_parts)).strip()
            confidence_scores.append(0.95)  # High confidence for explicit mapping
        elif question_fields:
            row_dict['question'] = str(item.get(question_fields, '')).strip()
            confidence_scores.append(0.95)
        
        # Map answer
        if answer_field:
            row_dict['answer'] = str(item.get(answer_field, '')).strip()
            confidence_scores.append(0.95)
        
        # Map cot
        if cot_field:
            row_dict['cot'] = str(item.get(cot_field, '')).strip()
    else:
        # Auto-detect with confidence scoring
        question_found = False
        answer_found = False
        
        # First pass: map known field patterns with confidence
        for key, value in item.items():
            key_lower = key.lower()
            
            # Question/instruction fields (priority order = confidence)
            if not question_found:
                if key_lower == 'instruction':
                    row_dict['question'] = str(value) if value is not None else ''
                    confidence_scores.append(0.9)  # Very high confidence
                    question_found = True
                elif key_lower == 'input':
                    row_dict['question'] = str(value) if value is not None else ''
                    confidence_scores.append(0.85)
                    question_found = True
                elif key_lower == 'prompt':
                    row_dict['question'] = str(value) if value is not None else ''
                    confidence_scores.append(0.8)  # High confidence (MBPP format)
                    question_found = True
                elif key_lower in ['query', 'task']:
                    row_dict['question'] = str(value) if value is not None else ''
                    confidence_scores.append(0.75)
                    question_found = True
            
            # Answer/output fields (priority order = confidence)
            if not answer_found:
                if key_lower == 'output':
                    row_dict['answer'] = str(value) if value is not None else ''
                    confidence_scores.append(0.9)  # Very high confidence
                    answer_found = True
                elif key_lower == 'response':
                    row_dict['answer'] = str(value) if value is not None else ''
                    confidence_scores.append(0.85)
                    answer_found = True
                elif key_lower == 'answer':
                    row_dict['answer'] = str(value) if value is not None else ''
                    confidence_scores.append(0.9)
                    answer_found = True
                elif key_lower == 'code':
                    row_dict['answer'] = str(value) if value is not None else ''
                    confidence_scores.append(0.8)  # High confidence (MBPP format)
                    answer_found = True
                elif key_lower in ['solution', 'completion']:
                    row_dict['answer'] = str(value) if value is not None else ''
                    confidence_scores.append(0.75)
                    answer_found = True
            
            # Chain of thought fields
            if key_lower in ['cot', 'chain_of_thought', 'chain-of-thought', 'reasoning', 'explanation']:
                row_dict['cot'] = str(value) if value is not None else ''
            
            # Keep other fields for reference
            if key not in ['question', 'answer', 'cot']:
                row_dict[key] = value
        
        # Special handling for MBPP format (prompt + code)
        if 'prompt' in item and 'code' in item:
            if 'question' not in row_dict:
                row_dict['question'] = str(item['prompt']) if item['prompt'] else ''
                confidence_scores.append(0.85)  # High confidence for MBPP
            if 'answer' not in row_dict:
                code = str(item['code']) if item.get('code') else ''
                if item.get('test_list'):
                    test_cases = '\n'.join(item['test_list']) if isinstance(item['test_list'], list) else str(item['test_list'])
                    row_dict['answer'] = f"{code}\n\n# Test cases:\n{test_cases}"
                else:
                    row_dict['answer'] = code
                confidence_scores.append(0.85)
        
        # If still no question, try to infer (low confidence)
        if 'question' not in row_dict:
            for key, value in row_dict.items():
                if isinstance(value, str) and len(value.strip()) > 10 and key != 'answer':
                    row_dict['question'] = value.strip()
                    confidence_scores.append(0.3)  # Low confidence for inference
                    break
        
        # If still no answer, try to infer (low confidence)
        if 'answer' not in row_dict:
            for key, value in row_dict.items():
                key_lower = key.lower()
                if isinstance(value, str) and len(value.strip()) > 5:
                    if any(term in key_lower for term in ['code', 'solution', 'output', 'result']):
                        row_dict['answer'] = value.strip()
                        confidence_scores.append(0.3)  # Low confidence for inference
                        break
    
    # Calculate overall confidence (average of field confidences, or 0 if no fields)
    overall_confidence = sum(confidence_scores) / len(confidence_scores) if confidence_scores else 0.0
    
    return row_dict, overall_confidence


def generate_conversion_report(
    file_path: Path,
    items_parsed: int,
    items_converted: int,
    validation_result: Dict[str, Any],
    sample_item: Dict[str, Any],
    detected_format: str = 'unknown'
) -> str:
    """Generate detailed conversion report for user."""
    report_lines = []
    report_lines.append(f"Dataset Conversion Report: {file_path.name}")
    report_lines.append("=" * 60)
    report_lines.append(f"Format detected: {detected_format}")
    report_lines.append(f"Items parsed: {items_parsed}")
    report_lines.append(f"Items converted: {items_converted}")
    report_lines.append(f"Conversion confidence: {validation_result.get('confidence', 0.0):.2f}")
    report_lines.append("")
    
    if validation_result.get('valid'):
        report_lines.append("✓ Validation: PASSED")
    else:
        report_lines.append("✗ Validation: FAILED")
    
    report_lines.append(f"Valid items: {validation_result.get('valid_count', 0)}")
    report_lines.append(f"Invalid items: {validation_result.get('invalid_count', 0)}")
    
    if validation_result.get('errors'):
        report_lines.append("")
        report_lines.append("Errors:")
        for error in validation_result['errors']:
            report_lines.append(f"  - {error}")
    
    if validation_result.get('warnings'):
        report_lines.append("")
        report_lines.append("Warnings:")
        for warning in validation_result['warnings']:
            report_lines.append(f"  - {warning}")
    
    if sample_item:
        report_lines.append("")
        report_lines.append("Sample item fields:")
        for key in list(sample_item.keys())[:10]:  # Show first 10 fields
            report_lines.append(f"  - {key}")
    
    if validation_result.get('sample_invalid'):
        report_lines.append("")
        report_lines.append("Sample invalid items:")
        for i, invalid_item in enumerate(validation_result['sample_invalid'][:3], 1):
            report_lines.append(f"  Item {i}:")
            for issue in invalid_item.get('issues', []):
                report_lines.append(f"    - {issue}")
    
    return "\n".join(report_lines)


def load_local_dataset_files(file_paths: List[str], field_mappings: Optional[Dict[str, Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    """
    Load datasets from local files (JSON, JSONL, CSV, Arrow).
    
    Args:
        file_paths: List of file paths
        field_mappings: Optional dict mapping file paths to field mappings
                       { '/path/to/file.json': { 'question': 'instruction', 'answer': 'output' } }
    """
    if field_mappings is None:
        field_mappings = {}
    datasets = []
    
    for file_path_str in file_paths:
        # Convert to Path for cross-platform handling
        file_path = Path(file_path_str)
        
        # Check if file exists
        if not file_path.exists():
            error_msg = f'File not found: {file_path} (absolute: {file_path.absolute()})'
            print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
            emit_progress({
                'type': 'error',
                'message': error_msg
            })
            continue
        
        # Check if file is readable
        if not os.access(file_path, os.R_OK):
            error_msg = f'File is not readable: {file_path}'
            print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
            emit_progress({
                'type': 'error',
                'message': error_msg
            })
            continue
        
        # Check if file is not empty
        if file_path.stat().st_size == 0:
            error_msg = f'File is empty: {file_path}'
            print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
            emit_progress({
                'type': 'error',
                'message': error_msg
            })
            continue
        
        print(f"[INFO] Loading dataset from file: {file_path} ({file_path.stat().st_size / 1024:.2f} KB)", 
              file=sys.stderr, flush=True)
        
        # Get field mapping for this file (if provided)
        file_mapping = field_mappings.get(file_path_str) if field_mappings else None
        if file_mapping:
            print(f"[INFO] Using field mapping for {file_path_str}: {file_mapping}", file=sys.stderr, flush=True)
        
        file_ext = file_path.suffix.lower()
        
        try:
            if file_ext == '.arrow':
                # Load Arrow file using PyArrow
                try:
                    import pyarrow as pa
                    from datasets import Dataset
                    
                    # Try loading as Arrow IPC file
                    try:
                        # Read Arrow IPC file
                        with open(str(file_path), 'rb') as f:
                            reader = pa.ipc.open_file(f)
                            table = reader.read_all()
                        
                        # Convert to list of dicts
                        # Arrow table columns become dict keys
                        column_names = table.column_names
                        num_rows = len(table)
                        
                        for i in range(num_rows):
                            row_dict = {}
                            for col_name in column_names:
                                value = table[col_name][i].as_py()
                                # Handle different column names (instruction, input, output, etc.)
                                if col_name.lower() in ['instruction', 'input', 'prompt']:
                                    row_dict['question'] = str(value) if value is not None else ''
                                elif col_name.lower() in ['output', 'response', 'answer']:
                                    row_dict['answer'] = str(value) if value is not None else ''
                                elif col_name.lower() in ['cot', 'chain_of_thought', 'reasoning']:
                                    row_dict['cot'] = str(value) if value is not None else ''
                                else:
                                    # Map other columns directly
                                    row_dict[col_name] = value
                            
                            # Ensure we have at least question or answer
                            if 'question' not in row_dict and 'answer' not in row_dict:
                                # Try to infer from other fields
                                for key, value in row_dict.items():
                                    if isinstance(value, str) and len(value) > 10:
                                        if 'question' not in row_dict:
                                            row_dict['question'] = str(value)
                                            break
                            
                            datasets.append(row_dict)
                        
                        print(f"[INFO] Loaded {num_rows} examples from Arrow file: {file_path}", file=sys.stderr, flush=True)
                    except Exception as arrow_error:
                        # Try using datasets library as fallback
                        try:
                            dataset = Dataset.from_file(str(file_path))
                            for item in dataset:
                                # Convert to our format
                                row_dict = {}
                                for key, value in item.items():
                                    if key.lower() in ['instruction', 'input', 'prompt']:
                                        row_dict['question'] = str(value) if value is not None else ''
                                    elif key.lower() in ['output', 'response', 'answer']:
                                        row_dict['answer'] = str(value) if value is not None else ''
                                    elif key.lower() in ['cot', 'chain_of_thought', 'reasoning']:
                                        row_dict['cot'] = str(value) if value is not None else ''
                                    else:
                                        row_dict[key] = value
                                
                                if 'question' not in row_dict:
                                    # Use first string field as question
                                    for key, value in row_dict.items():
                                        if isinstance(value, str) and len(value) > 10:
                                            row_dict['question'] = str(value)
                                            break
                                
                                datasets.append(row_dict)
                            
                            print(f"[INFO] Loaded {len(dataset)} examples from Arrow file using datasets library: {file_path}", file=sys.stderr, flush=True)
                        except Exception as datasets_error:
                            raise Exception(f"Failed to load Arrow file with both methods. Arrow error: {str(arrow_error)}, Datasets error: {str(datasets_error)}")
                
                except ImportError:
                    raise ImportError("PyArrow or datasets library is required to load .arrow files. Install with: pip install pyarrow datasets")
                except Exception as e:
                    emit_progress({
                        'type': 'error',
                        'message': f'Failed to load Arrow file {file_path}: {str(e)}'
                    })
                    continue
            
            elif file_ext in ['.json', '.jsonl']:
                # Load JSON/JSONL file
                with open(str(file_path), 'r', encoding='utf-8') as f:
                    if file_ext == '.json':
                        data = json.load(f)
                        if not isinstance(data, list):
                            data = [data]
                    else:
                        data = [json.loads(line) for line in f if line.strip()]
                    
                    items_parsed = len(data)
                    print(f"[INFO] Parsed {items_parsed} items from {file_ext} file: {file_path}", 
                          file=sys.stderr, flush=True)
                    
                    # Detect format
                    detected_format = 'unknown'
                    sample_item = data[0] if data else {}
                    
                    if len(data) > 0:
                        item_keys = set(key.lower() for key in data[0].keys())
                        if 'text' in item_keys and 'role' in item_keys:
                            detected_format = 'openassistant'
                        elif 'prompt' in item_keys and 'code' in item_keys:
                            detected_format = 'mbpp'
                        elif 'instruction' in item_keys:
                            detected_format = 'alpaca'
                        elif 'messages' in data[0]:
                            detected_format = 'sharegpt'
                        elif 'conversations' in data[0]:
                            detected_format = 'sharegpt'
                        elif 'question' in item_keys and 'answer' in item_keys:
                            detected_format = 'question_answer'
                    
                    print(f"[INFO] Detected format: {detected_format}", file=sys.stderr, flush=True)
                    
                    # Check if this is OpenAssistant format (has 'text' and 'role' fields)
                    is_oasst_format = detected_format == 'openassistant'
                    
                    if is_oasst_format:
                        # Handle OpenAssistant format: pair prompter/assistant messages
                        print(f"[INFO] Detected OpenAssistant format - converting to chat pairs", file=sys.stderr, flush=True)
                        previous_row = None
                        valid_pairs = 0
                        
                        for item in data:
                            text = item.get('text', '').strip()
                            role = item.get('role', '').lower()
                            
                            if not text or not role:
                                continue
                            
                            current_row = {'text': text, 'role': role}
                            
                            # Check if we have a valid pair: previous was prompter, current is assistant
                            if previous_row is not None:
                                if previous_row['role'] == 'prompter' and current_row['role'] == 'assistant':
                                    # Valid pair found - create training sample
                                    row_dict = {
                                        'question': previous_row['text'],
                                        'answer': current_row['text']
                                    }
                                    datasets.append(row_dict)
                                    valid_pairs += 1
                            
                            previous_row = current_row
                        
                        print(f"[INFO] Converted {valid_pairs} prompter-assistant pairs from OpenAssistant format", file=sys.stderr, flush=True)
                    else:
                        # Standard format handling with confidence tracking
                        confidence_scores = []
                        skipped_items = []
                        
                        for item in data:
                            # Check if it's chat format (has 'messages' field) - handle separately with high confidence
                            if 'messages' in item and isinstance(item['messages'], list):
                                # Handle chat format (ShareGPT style)
                                messages = item['messages']
                                user_msg = next((m.get('content', '') for m in messages if m.get('role', '').lower() in ['user', 'prompter']), '')
                                assistant_msg = next((m.get('content', '') for m in messages if m.get('role', '').lower() == 'assistant'), '')
                                
                                if user_msg and assistant_msg:
                                    row_dict = {
                                        'question': user_msg,
                                        'answer': assistant_msg
                                    }
                                    datasets.append(row_dict)
                                    confidence_scores.append(0.9)  # High confidence for chat format
                                    continue
                            
                            # Convert with confidence scoring
                            row_dict, item_confidence = convert_item_with_confidence(item, file_mapping)
                            confidence_scores.append(item_confidence)
                            
                            # Only add if we have both question and answer
                            if row_dict.get('question') and row_dict.get('answer'):
                                datasets.append(row_dict)
                            elif row_dict.get('question'):
                                # If only question, skip (would create empty responses)
                                skipped_items.append({
                                    'item': {k: str(v)[:100] for k, v in item.items()},
                                    'reason': 'Missing answer field'
                                })
                            elif row_dict.get('answer'):
                                # If only answer, create a generic question
                                row_dict['question'] = "Complete the following task:"
                                datasets.append(row_dict)
                                confidence_scores[-1] = max(0.2, confidence_scores[-1] - 0.2)  # Lower confidence
                            else:
                                # No question or answer found
                                skipped_items.append({
                                    'item': {k: str(v)[:100] for k, v in item.items()},
                                    'reason': 'Missing both question and answer fields'
                                })
                
                    # Calculate overall conversion confidence
                    overall_confidence = sum(confidence_scores) / len(confidence_scores) if confidence_scores else 0.0
                    
                    # Validate converted dataset
                    validation_result = validate_converted_dataset(
                        datasets,
                        detected_format,
                        overall_confidence
                    )
                    
                    # Generate and log conversion report
                    conversion_report = generate_conversion_report(
                        file_path,
                        items_parsed,
                        len(datasets),
                        validation_result,
                        sample_item,
                        detected_format
                    )
                    print(f"\n{conversion_report}\n", file=sys.stderr, flush=True)
                    
                    # Report progress with validation info
                    emit_progress({
                        'type': 'dataset_conversion',
                        'file': str(file_path),
                        'format_detected': detected_format,
                        'items_parsed': items_parsed,
                        'items_converted': len(datasets),
                        'confidence': overall_confidence,
                        'warnings': validation_result.get('warnings', []),
                        'errors': validation_result.get('errors', []),
                        'validation': {
                            'valid': validation_result.get('valid', False),
                            'valid_count': validation_result.get('valid_count', 0),
                            'invalid_count': validation_result.get('invalid_count', 0)
                        }
                    })
                    
                    # Check validation thresholds
                    validation_config = {
                        'strict_validation': False,  # Can be made configurable
                        'min_confidence': 0.3,
                        'max_invalid_ratio': 0.1
                    }
                    
                    should_fail = False
                    if validation_config['strict_validation']:
                        if not validation_result.get('valid', False):
                            should_fail = True
                        if overall_confidence < validation_config['min_confidence']:
                            should_fail = True
                        if validation_result.get('invalid_ratio', 0) > validation_config['max_invalid_ratio']:
                            should_fail = True
                    
                    if should_fail:
                        error_msg = f"Dataset validation failed for {file_path.name}:\n"
                        error_msg += f"  - Valid: {validation_result.get('valid', False)}\n"
                        error_msg += f"  - Confidence: {overall_confidence:.2f} (min: {validation_config['min_confidence']})\n"
                        error_msg += f"  - Invalid ratio: {validation_result.get('invalid_ratio', 0):.1%} (max: {validation_config['max_invalid_ratio']:.1%})\n"
                        if validation_result.get('errors'):
                            error_msg += f"  - Errors: {', '.join(validation_result['errors'])}\n"
                        error_msg += "\n" + conversion_report
                        print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
                        emit_progress({
                            'type': 'error',
                            'message': error_msg
                        })
                        continue  # Skip this file
                    
                    # Show warnings if any
                    if validation_result.get('warnings'):
                        for warning in validation_result['warnings']:
                            print(f"[WARN] {warning}", file=sys.stderr, flush=True)
                    
                    print(f"[INFO] Successfully converted {len(datasets)} datasets from {file_path} (confidence: {overall_confidence:.2f})", 
                          file=sys.stderr, flush=True)
            
            elif file_ext == '.csv':
                # Load CSV file with confidence tracking
                import csv
                confidence_scores = []
                skipped_items = []
                items_parsed = 0
                
                with open(str(file_path), 'r', encoding='utf-8') as f:
                    reader = csv.DictReader(f)
                    rows = list(reader)
                    items_parsed = len(rows)
                    
                    # Detect format from CSV headers
                    detected_format = 'unknown'
                    sample_item = rows[0] if rows else {}
                    if rows:
                        item_keys = set(key.lower() for key in rows[0].keys())
                        if 'instruction' in item_keys:
                            detected_format = 'alpaca'
                        elif 'prompt' in item_keys and 'code' in item_keys:
                            detected_format = 'mbpp'
                        elif 'question' in item_keys and 'answer' in item_keys:
                            detected_format = 'question_answer'
                    
                    print(f"[INFO] Parsed {items_parsed} items from CSV file: {file_path}", file=sys.stderr, flush=True)
                    print(f"[INFO] Detected format: {detected_format}", file=sys.stderr, flush=True)
                    
                    for row in rows:
                        # Convert with confidence scoring
                        row_dict, item_confidence = convert_item_with_confidence(row, file_mapping)
                        confidence_scores.append(item_confidence)
                        
                        # Only add if we have both question and answer
                        if row_dict.get('question') and row_dict.get('answer'):
                            datasets.append(row_dict)
                        elif row_dict.get('question'):
                            skipped_items.append({
                                'item': {k: str(v)[:100] for k, v in row.items()},
                                'reason': 'Missing answer field'
                            })
                        elif row_dict.get('answer'):
                            row_dict['question'] = "Complete the following task:"
                            datasets.append(row_dict)
                            confidence_scores[-1] = max(0.2, confidence_scores[-1] - 0.2)
                        else:
                            skipped_items.append({
                                'item': {k: str(v)[:100] for k, v in row.items()},
                                'reason': 'Missing both question and answer fields'
                            })
                
                # Calculate overall conversion confidence
                overall_confidence = sum(confidence_scores) / len(confidence_scores) if confidence_scores else 0.0
                
                # Validate converted dataset
                validation_result = validate_converted_dataset(
                    datasets,
                    detected_format,
                    overall_confidence
                )
                
                # Generate and log conversion report
                conversion_report = generate_conversion_report(
                    file_path,
                    items_parsed,
                    len(datasets),
                    validation_result,
                    sample_item,
                    detected_format
                )
                print(f"\n{conversion_report}\n", file=sys.stderr, flush=True)
                
                # Report progress with validation info
                emit_progress({
                    'type': 'dataset_conversion',
                    'file': str(file_path),
                    'format_detected': detected_format,
                    'items_parsed': items_parsed,
                    'items_converted': len(datasets),
                    'confidence': overall_confidence,
                    'warnings': validation_result.get('warnings', []),
                    'errors': validation_result.get('errors', []),
                    'validation': {
                        'valid': validation_result.get('valid', False),
                        'valid_count': validation_result.get('valid_count', 0),
                        'invalid_count': validation_result.get('invalid_count', 0)
                    }
                })
                
                # Show warnings if any
                if validation_result.get('warnings'):
                    for warning in validation_result['warnings']:
                        print(f"[WARN] {warning}", file=sys.stderr, flush=True)
                
                print(f"[INFO] Successfully converted {len(datasets)} datasets from CSV file {file_path} (confidence: {overall_confidence:.2f})", 
                      file=sys.stderr, flush=True)
            
            else:
                emit_progress({
                    'type': 'error',
                    'message': f'Unsupported file format: {file_ext} for file {file_path}'
                })
                continue
        
        except Exception as e:
            error_msg = f'Failed to load file {file_path}: {str(e)}'
            print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
            import traceback
            traceback.print_exc()
            emit_progress({
                'type': 'error',
                'message': error_msg
            })
            continue
    
    print(f"[INFO] Total datasets loaded from local files: {len(datasets)}", file=sys.stderr, flush=True)
    
    if len(datasets) == 0 and len(file_paths) > 0:
        print(f"[ERROR] Failed to load any datasets from {len(file_paths)} file(s). Check file paths and formats.", 
              file=sys.stderr, flush=True)
    
    return datasets
