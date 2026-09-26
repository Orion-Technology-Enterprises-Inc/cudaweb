"""
Error classification and recovery service for training failures.
"""

import re
from typing import Dict, Any, Optional, Tuple
from enum import Enum


class ErrorType(Enum):
    """Error classification types."""
    TRANSIENT = "transient"  # Can retry (OOM, network, etc.)
    PERMANENT = "permanent"  # Cannot retry (invalid config, etc.)
    RECOVERABLE = "recoverable"  # Can adjust parameters and retry
    FATAL = "fatal"  # Cannot recover


class ErrorClassifier:
    """Classify errors and suggest recovery actions."""
    
    # Patterns for transient errors (can retry)
    TRANSIENT_ERROR_PATTERNS = [
        r"out of memory",
        r"OOM",
        r"CUDA out of memory",
        r"MPS backend out of memory",
        r"ConnectionError",
        r"TimeoutError",
        r"Resource temporarily unavailable",
        r"Temporary failure",
        r"Network is unreachable",
        r"Connection refused",
    ]
    
    # Patterns for recoverable errors (can adjust parameters)
    RECOVERABLE_ERROR_PATTERNS = [
        r"out of memory",
        r"OOM",
        r"CUDA out of memory",
        r"MPS backend out of memory",
        r"PYTORCH_MPS_HIGH_WATERMARK_RATIO",
        r"Tried to allocate.*MPS",
    ]
    
    # Patterns for permanent errors (cannot retry)
    PERMANENT_ERROR_PATTERNS = [
        r"Invalid.*config",
        r"Model.*not found",
        r"File.*not found",
        r"Permission denied",
        r"Invalid.*parameter",
        r"Unsupported.*operation",
    ]
    
    def classify_error(self, error: Exception) -> Dict[str, Any]:
        """
        Classify error type and suggest recovery action.
        
        Args:
            error: The exception that occurred
            
        Returns:
            Dictionary with classification and recovery suggestions
        """
        error_message = str(error).lower()
        error_type_name = type(error).__name__
        
        # Check for transient errors
        is_transient = any(
            re.search(pattern, error_message, re.IGNORECASE) 
            for pattern in self.TRANSIENT_ERROR_PATTERNS
        )
        
        # Check for recoverable errors
        is_recoverable = any(
            re.search(pattern, error_message, re.IGNORECASE) 
            for pattern in self.RECOVERABLE_ERROR_PATTERNS
        )
        
        # Check for permanent errors
        is_permanent = any(
            re.search(pattern, error_message, re.IGNORECASE) 
            for pattern in self.PERMANENT_ERROR_PATTERNS
        )
        
        # Determine error type
        if is_permanent:
            error_type = ErrorType.PERMANENT
            can_retry = False
        elif is_recoverable:
            error_type = ErrorType.RECOVERABLE
            can_retry = True
        elif is_transient:
            error_type = ErrorType.TRANSIENT
            can_retry = True
        else:
            # Unknown error - treat as potentially transient
            error_type = ErrorType.TRANSIENT
            can_retry = True
        
        # Generate recovery suggestions
        recovery_suggestions = self._get_recovery_suggestions(error_type, error_message, error_type_name)
        
        return {
            'error_type': error_type.value,
            'can_retry': can_retry,
            'is_recoverable': is_recoverable,
            'recovery_suggestions': recovery_suggestions,
            'error_class': error_type_name,
            'error_message': str(error)
        }
    
    def _get_recovery_suggestions(self, error_type: ErrorType, error_message: str, 
                                  error_class: str) -> Dict[str, Any]:
        """
        Get recovery suggestions based on error type.
        
        Args:
            error_type: Classified error type
            error_message: Error message
            error_class: Exception class name
            
        Returns:
            Dictionary with recovery suggestions
        """
        suggestions = {
            'action': 'retry',
            'parameter_adjustments': {},
            'max_retries': 3,
            'backoff_seconds': 2
        }
        
        error_lower = error_message.lower()
        
        # OOM errors - reduce batch size and sequence length
        if any(pattern in error_lower for pattern in ['out of memory', 'oom', 'mps backend out of memory']):
            suggestions['action'] = 'retry_with_adjustments'
            suggestions['parameter_adjustments'] = {
                'batchSize': 0.5,  # Reduce by 50%
                'maxLength': 0.8,  # Reduce by 20%
            }
            suggestions['max_retries'] = 3
            suggestions['backoff_seconds'] = 5
            suggestions['message'] = 'Out of memory detected. Will retry with reduced batch size and sequence length.'
        
        # Network errors - simple retry
        elif any(pattern in error_lower for pattern in ['connection', 'timeout', 'network']):
            suggestions['action'] = 'retry'
            suggestions['max_retries'] = 3
            suggestions['backoff_seconds'] = 2
            suggestions['message'] = 'Network error detected. Will retry after backoff.'
        
        # Permanent errors - cannot retry
        elif error_type == ErrorType.PERMANENT:
            suggestions['action'] = 'fail'
            suggestions['max_retries'] = 0
            suggestions['message'] = 'Permanent error detected. Cannot retry automatically.'
        
        # Unknown errors - conservative retry
        else:
            suggestions['action'] = 'retry'
            suggestions['max_retries'] = 2
            suggestions['backoff_seconds'] = 5
            suggestions['message'] = 'Unknown error. Will attempt retry with backoff.'
        
        return suggestions
    
    def should_retry(self, error: Exception, attempt: int, max_retries: int = 3) -> Tuple[bool, Optional[Dict[str, Any]]]:
        """
        Determine if we should retry an error.
        
        Args:
            error: The exception that occurred
            attempt: Current attempt number (0-indexed)
            max_retries: Maximum number of retries
            
        Returns:
            Tuple of (should_retry: bool, recovery_config: Optional[Dict])
        """
        if attempt >= max_retries:
            return False, None
        
        classification = self.classify_error(error)
        
        if not classification['can_retry']:
            return False, None
        
        recovery = classification['recovery_suggestions']
        
        # Check if we've exceeded max retries for this error type
        if attempt >= recovery['max_retries']:
            return False, None
        
        return True, recovery
    
    def adjust_parameters_for_retry(self, training_config: Dict[str, Any], 
                                    recovery_suggestions: Dict[str, Any]) -> Dict[str, Any]:
        """
        Adjust training parameters based on recovery suggestions.
        
        Args:
            training_config: Current training configuration
            recovery_suggestions: Recovery suggestions from error classification
            
        Returns:
            Adjusted training configuration
        """
        adjusted_config = training_config.copy()
        adjustments = recovery_suggestions.get('parameter_adjustments', {})
        
        for param, multiplier in adjustments.items():
            if param in adjusted_config:
                if isinstance(adjusted_config[param], (int, float)):
                    new_value = int(adjusted_config[param] * multiplier)
                    # Ensure minimum values
                    if param == 'batchSize' and new_value < 1:
                        new_value = 1
                    elif param == 'maxLength' and new_value < 128:
                        new_value = 128
                    adjusted_config[param] = new_value
        
        return adjusted_config








