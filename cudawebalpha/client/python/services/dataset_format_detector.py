"""
Format Detection and Field Mapping System

This module detects dataset formats and intelligently maps fields to canonical format.
Uses multiple strategies: format detection, pattern matching, and heuristics.
"""

from typing import Dict, List, Any, Tuple, Optional
import re


class FormatDetector:
    """Detects dataset format from structure and field names."""
    
    # Known format signatures
    FORMAT_SIGNATURES = {
        'alpaca': {
            'required_fields': ['instruction'],
            'common_fields': ['input', 'output'],
            'field_patterns': [r'instruction', r'input', r'output']
        },
        'sharegpt': {
            'required_fields': ['conversations'],
            'structure_check': lambda item: isinstance(item.get('conversations'), list)
        },
        'chat': {
            'required_fields': ['messages'],
            'structure_check': lambda item: isinstance(item.get('messages'), list)
        },
        'openassistant': {
            'required_fields': ['text', 'role'],
            'field_patterns': [r'text', r'role', r'parent_id']
        },
        'question_answer': {
            'field_patterns': [r'question', r'answer']
        },
        'custom': {}  # Fallback for unknown formats
    }
    
    @staticmethod
    def detect_format(sample_item: Dict[str, Any]) -> str:
        """
        Detect format from a sample item.
        
        Returns format name: 'alpaca', 'sharegpt', 'chat', 'openassistant', 
        'question_answer', or 'custom'
        """
        if not sample_item:
            return 'custom'
        
        item_keys = set(key.lower() for key in sample_item.keys())
        
        # Check for structured formats first (most specific)
        if 'conversations' in sample_item and isinstance(sample_item['conversations'], list):
            return 'sharegpt'
        
        if 'messages' in sample_item and isinstance(sample_item['messages'], list):
            return 'chat'
        
        # Check for OpenAssistant format
        if 'text' in item_keys and 'role' in item_keys:
            return 'openassistant'
        
        # Check for Alpaca format
        if 'instruction' in item_keys:
            return 'alpaca'
        
        # Check for question/answer format
        if 'question' in item_keys and 'answer' in item_keys:
            return 'question_answer'
        
        # Pattern matching for field names
        field_names = ' '.join(item_keys)
        
        if re.search(r'instruction|input|output', field_names):
            return 'alpaca'
        
        if re.search(r'question|answer', field_names):
            return 'question_answer'
        
        return 'custom'


class FieldMapper:
    """Maps fields from various formats to canonical format."""
    
    # Field name patterns (case-insensitive, supports variations)
    FIELD_PATTERNS = {
        'instruction': [
            'instruction', 'instructions', 'prompt', 'prompts',
            'query', 'queries', 'input', 'inputs',
            'question', 'questions', 'user_input', 'user_inputs',
            'task', 'tasks', 'instruction_text', 'prompt_text'
        ],
        'input': [
            'input', 'inputs', 'context', 'contexts',
            'additional_input', 'extra_input', 'input_text'
        ],
        'output': [
            'output', 'outputs', 'response', 'responses',
            'answer', 'answers', 'completion', 'completions',
            'target', 'targets', 'expected_output', 'expected_response'
        ],
        'system': [
            'system', 'system_prompt', 'system_message',
            'system_instruction', 'system_text', 'preface'
        ],
        'cot': [
            'cot', 'chain_of_thought', 'chain-of-thought',
            'reasoning', 'reasonings', 'explanation', 'explanations',
            'thinking', 'thinkings', 'rationale', 'rationales',
            'thought_process', 'thought_processes'
        ]
    }
    
    @staticmethod
    def find_field_by_pattern(field_name: str, target_type: str) -> bool:
        """Check if a field name matches patterns for target type."""
        field_lower = field_name.lower()
        patterns = FieldMapper.FIELD_PATTERNS.get(target_type, [])
        
        for pattern in patterns:
            if pattern in field_lower or field_lower == pattern:
                return True
        
        return False
    
    @staticmethod
    def map_fields_auto(item: Dict[str, Any], format_type: str) -> Dict[str, Optional[str]]:
        """
        Automatically map fields based on format detection.
        
        Returns mapping: {canonical_field: source_field_name}
        """
        mapping = {
            'instruction': None,
            'input': None,
            'output': None,
            'system': None,
            'cot': None
        }
        
        item_keys = list(item.keys())
        
        # Format-specific mapping
        if format_type == 'alpaca':
            mapping['instruction'] = 'instruction' if 'instruction' in item_keys else None
            mapping['input'] = 'input' if 'input' in item_keys else None
            mapping['output'] = 'output' if 'output' in item_keys else None
            mapping['system'] = 'system' if 'system' in item_keys else None
            mapping['cot'] = 'cot' if 'cot' in item_keys else None
        
        elif format_type == 'question_answer':
            mapping['instruction'] = 'question' if 'question' in item_keys else None
            mapping['output'] = 'answer' if 'answer' in item_keys else None
        
        elif format_type == 'sharegpt':
            # ShareGPT uses conversations array, handled separately
            pass
        
        elif format_type == 'chat':
            # Chat uses messages array, handled separately
            pass
        
        elif format_type == 'openassistant':
            # OpenAssistant needs pairing, handled separately
            pass
        
        # Pattern-based mapping (fallback and for custom formats)
        if not mapping['instruction']:
            for key in item_keys:
                if FieldMapper.find_field_by_pattern(key, 'instruction'):
                    mapping['instruction'] = key
                    break
        
        if not mapping['input']:
            for key in item_keys:
                if FieldMapper.find_field_by_pattern(key, 'input'):
                    mapping['input'] = key
                    break
        
        if not mapping['output']:
            for key in item_keys:
                if FieldMapper.find_field_by_pattern(key, 'output'):
                    mapping['output'] = key
                    break
        
        if not mapping['system']:
            for key in item_keys:
                if FieldMapper.find_field_by_pattern(key, 'system'):
                    mapping['system'] = key
                    break
        
        if not mapping['cot']:
            for key in item_keys:
                if FieldMapper.find_field_by_pattern(key, 'cot'):
                    mapping['cot'] = key
                    break
        
        return mapping
    
    @staticmethod
    def analyze_field_content(item: Dict[str, Any], field_name: str) -> Dict[str, Any]:
        """
        Analyze field content to help determine if it's instruction or output.
        
        Returns analysis: {type: 'instruction'|'output'|'unknown', confidence: float}
        """
        value = item.get(field_name, '')
        if not isinstance(value, str):
            value = str(value)
        
        value_lower = value.lower().strip()
        
        # Heuristics for instruction/question
        instruction_indicators = [
            len(value) < 500,  # Instructions are usually shorter
            value_lower.startswith(('what', 'how', 'why', 'when', 'where', 'who', 'can', 'should', 'is', 'are')),
            '?' in value,
            value.count(' ') < 50,  # Shorter sentences
        ]
        
        # Heuristics for output/answer
        output_indicators = [
            len(value) > 100,  # Answers are usually longer
            value.count('.') > 2,  # Multiple sentences
            value.count('\n') > 0,  # Multi-line
        ]
        
        instruction_score = sum(instruction_indicators)
        output_score = sum(output_indicators)
        
        if instruction_score > output_score:
            return {'type': 'instruction', 'confidence': instruction_score / len(instruction_indicators)}
        elif output_score > instruction_score:
            return {'type': 'output', 'confidence': output_score / len(output_indicators)}
        else:
            return {'type': 'unknown', 'confidence': 0.5}


class DatasetConverter:
    """Converts datasets to canonical format with intelligent field mapping."""
    
    @staticmethod
    def convert_item(
        item: Dict[str, Any],
        format_type: Optional[str] = None,
        field_mapping: Optional[Dict[str, str]] = None
    ) -> Dict[str, Any]:
        """
        Convert a single item to canonical format.
        
        Args:
            item: Source data item
            format_type: Detected or specified format type
            field_mapping: Explicit field mapping (overrides auto-detection)
        
        Returns:
            Canonical format: {instruction, input, output, system, cot}
        """
        canonical = {
            'instruction': '',
            'input': '',
            'output': '',
            'system': '',
            'cot': ''
        }
        
        # Use explicit mapping if provided
        if field_mapping:
            for canonical_field, source_field in field_mapping.items():
                if source_field and source_field in item:
                    value = item[source_field]
                    canonical[canonical_field] = str(value).strip() if value is not None else ''
            return canonical
        
        # Auto-detect format if not provided
        if not format_type:
            format_type = FormatDetector.detect_format(item)
        
        # Format-specific conversion
        if format_type == 'alpaca':
            canonical['instruction'] = str(item.get('instruction', '')).strip()
            canonical['input'] = str(item.get('input', '')).strip()
            canonical['output'] = str(item.get('output', '')).strip()
            canonical['system'] = str(item.get('system', '')).strip()
            canonical['cot'] = str(item.get('cot', '')).strip()
        
        elif format_type == 'question_answer':
            canonical['instruction'] = str(item.get('question', '')).strip()
            canonical['output'] = str(item.get('answer', '')).strip()
            canonical['cot'] = str(item.get('cot', '')).strip()
        
        elif format_type == 'sharegpt':
            conversations = item.get('conversations', [])
            system_msg = ''
            instruction = ''
            output = ''
            
            for conv in conversations:
                role = conv.get('from', '').lower()
                value = str(conv.get('value', '')).strip()
                
                if role == 'system':
                    system_msg = value
                elif role in ['human', 'user']:
                    instruction = value
                elif role in ['gpt', 'assistant']:
                    output = value
                    break  # Take first assistant response
            
            canonical['system'] = system_msg
            canonical['instruction'] = instruction
            canonical['output'] = output
        
        elif format_type == 'chat':
            messages = item.get('messages', [])
            system_msg = ''
            instruction = ''
            output = ''
            
            for msg in messages:
                role = msg.get('role', '').lower()
                content = str(msg.get('content', '')).strip()
                
                if role == 'system':
                    system_msg = content
                elif role in ['user', 'prompter']:
                    instruction = content
                elif role == 'assistant':
                    output = content
                    break  # Take first assistant response
            
            canonical['system'] = system_msg
            canonical['instruction'] = instruction
            canonical['output'] = output
        
        elif format_type == 'openassistant':
            # OpenAssistant format needs pairing (handled separately in load_local_dataset_files)
            # This is a fallback for single items
            canonical['instruction'] = str(item.get('text', '')).strip()
            if item.get('role', '').lower() == 'assistant':
                canonical['output'] = canonical['instruction']
                canonical['instruction'] = ''
        
        else:
            # Custom/unknown format - use pattern matching
            auto_mapping = FieldMapper.map_fields_auto(item, format_type)
            
            for canonical_field, source_field in auto_mapping.items():
                if source_field and source_field in item:
                    value = item[source_field]
                    canonical[canonical_field] = str(value).strip() if value is not None else ''
            
            # If still no instruction/output found, use content analysis
            if not canonical['instruction'] and not canonical['output']:
                # Analyze all string fields
                for key, value in item.items():
                    if isinstance(value, str) and value.strip():
                        analysis = FieldMapper.analyze_field_content(item, key)
                        if analysis['type'] == 'instruction' and not canonical['instruction']:
                            canonical['instruction'] = value.strip()
                        elif analysis['type'] == 'output' and not canonical['output']:
                            canonical['output'] = value.strip()
        
        return canonical
    
    @staticmethod
    def convert_dataset(
        datasets: List[Dict[str, Any]],
        format_type: Optional[str] = None,
        field_mapping: Optional[Dict[str, str]] = None
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        """
        Convert entire dataset to canonical format.
        
        Returns:
            (converted_datasets, conversion_info)
        """
        if not datasets:
            return [], {'format': 'unknown', 'total': 0, 'converted': 0}
        
        # Detect format from first item if not provided
        if not format_type:
            format_type = FormatDetector.detect_format(datasets[0])
        
        # Detect field mapping if not provided
        detected_mapping = None
        if not field_mapping:
            detected_mapping = FieldMapper.map_fields_auto(datasets[0], format_type)
            # Only use detected mapping if we found at least instruction or output
            if detected_mapping.get('instruction') or detected_mapping.get('output'):
                field_mapping = detected_mapping
        
        converted = []
        for item in datasets:
            canonical_item = DatasetConverter.convert_item(item, format_type, field_mapping)
            converted.append(canonical_item)
        
        conversion_info = {
            'format': format_type,
            'total': len(datasets),
            'converted': len(converted),
            'field_mapping': field_mapping or detected_mapping,
            'has_instruction': any(item.get('instruction') for item in converted),
            'has_output': any(item.get('output') for item in converted)
        }
        
        return converted, conversion_info


# Convenience functions
def detect_format(sample_item: Dict[str, Any]) -> str:
    """Detect format from a sample item."""
    return FormatDetector.detect_format(sample_item)


def convert_to_canonical(
    item: Dict[str, Any],
    format_type: Optional[str] = None,
    field_mapping: Optional[Dict[str, str]] = None
) -> Dict[str, Any]:
    """Convert item to canonical format."""
    return DatasetConverter.convert_item(item, format_type, field_mapping)


def convert_dataset(
    datasets: List[Dict[str, Any]],
    format_type: Optional[str] = None,
    field_mapping: Optional[Dict[str, str]] = None
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """Convert dataset to canonical format."""
    return DatasetConverter.convert_dataset(datasets, format_type, field_mapping)








