#!/usr/bin/env python3
"""
API client module for training script.
Handles HTTP requests to Next.js API endpoints for database updates.
"""

import json
import sys
import time
from typing import Dict, Any, Optional
from urllib.parse import urljoin

# Try to use requests library if available, otherwise fall back to urllib
try:
    import requests
    REQUESTS_AVAILABLE = True
except ImportError:
    REQUESTS_AVAILABLE = False
    try:
        from urllib.request import Request, urlopen
        from urllib.error import URLError, HTTPError
    except ImportError:
        print("[ERROR] Neither requests nor urllib available for API calls", file=sys.stderr, flush=True)
        raise


class ApiClient:
    """HTTP client for calling Next.js API endpoints."""
    
    def __init__(self, base_url: str = "http://localhost:1717", timeout: float = 10.0, max_retries: int = 3):
        """
        Initialize API client.
        
        Args:
            base_url: Base URL of the Next.js API (default: http://localhost:1717)
            timeout: Request timeout in seconds (default: 10.0)
            max_retries: Maximum number of retry attempts (default: 3)
        """
        # Ensure base_url doesn't end with /
        self.base_url = base_url.rstrip('/')
        self.timeout = timeout
        self.max_retries = max_retries
        
    def _make_request(self, method: str, endpoint: str, data: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """
        Make HTTP request with retry logic.
        
        Args:
            method: HTTP method (GET, PATCH, etc.)
            endpoint: API endpoint path (e.g., '/api/training/taskId')
            data: Request body data (will be JSON serialized)
            
        Returns:
            Response data as dictionary
            
        Raises:
            Exception: If request fails after all retries
        """
        url = urljoin(self.base_url, endpoint.lstrip('/'))
        
        # Prepare request data
        json_data = None
        headers = {}
        if data is not None:
            json_data = json.dumps(data, ensure_ascii=False)
            headers['Content-Type'] = 'application/json'
        
        last_error = None
        
        # Retry with exponential backoff
        for attempt in range(self.max_retries):
            try:
                if REQUESTS_AVAILABLE:
                    # Use requests library
                    response = requests.request(
                        method=method,
                        url=url,
                        json=data if data is not None else None,
                        headers=headers,
                        timeout=self.timeout
                    )
                    response.raise_for_status()
                    result = response.json()
                    # Debug: Log if detail was sent but response doesn't have expected fields
                    if data and 'detail' in data and isinstance(data['detail'], dict):
                        detail_keys = list(data['detail'].keys())
                        has_training_data = any(k in detail_keys for k in ['epoch', 'loss', 'step', 'currentStep'])
                        if has_training_data:
                            print(f"[API Client] Sent detail with training data: {detail_keys}", file=sys.stderr, flush=True)
                    return result
                else:
                    # Use urllib
                    req = Request(url, data=json_data.encode('utf-8') if json_data else None, headers=headers)
                    req.get_method = lambda: method
                    
                    with urlopen(req, timeout=self.timeout) as response:
                        response_data = response.read().decode('utf-8')
                        return json.loads(response_data)
                        
            except (URLError, HTTPError, requests.RequestException, json.JSONDecodeError) as e:
                last_error = e
                if attempt < self.max_retries - 1:
                    # Exponential backoff: wait 0.1s, 0.2s, 0.4s, etc.
                    wait_time = 0.1 * (2 ** attempt)
                    print(f"[API Client] Request failed (attempt {attempt + 1}/{self.max_retries}), retrying in {wait_time:.1f}s: {e}", 
                          file=sys.stderr, flush=True)
                    time.sleep(wait_time)
                else:
                    # Final attempt failed
                    error_msg = f"[API Client] Request failed after {self.max_retries} attempts: {e}"
                    print(error_msg, file=sys.stderr, flush=True)
                    raise Exception(error_msg) from e
        
        # Should never reach here, but just in case
        raise Exception(f"Request failed: {last_error}") from last_error
    
    def update_task(
        self,
        task_id: str,
        detail: Optional[Dict[str, Any]] = None,
        completed_count: Optional[int] = None,
        total_count: Optional[int] = None,
        status: Optional[int] = None,
        note: Optional[str] = None,
        end_time: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Update training task via API.
        
        Args:
            task_id: Task ID
            detail: Task detail dictionary (will be merged with existing detail by API)
            completed_count: Completed count (current epoch)
            total_count: Total count (total epochs)
            status: Task status (0=processing, 1=completed, 2=failed, 3=cancelled, 4=paused)
            
        Returns:
            Updated task data from API response
        """
        # Build request body
        body = {}
        
        if detail is not None:
            body['detail'] = detail
        
        if completed_count is not None:
            body['completedCount'] = completed_count
        
        if total_count is not None:
            body['totalCount'] = total_count
        
        if status is not None:
            body['status'] = status
        
        if note is not None:
            body['note'] = note
        
        if end_time is not None:
            body['endTime'] = end_time
        
        if not body:
            raise ValueError("At least one field (detail, completedCount, totalCount, status, note, or endTime) must be provided")
        
        # Log what we're about to send
        print(f"[API Client] Task {task_id} - Preparing API call to {self.base_url}/api/training/{task_id}", file=sys.stderr, flush=True)
        print(f"[API Client] Task {task_id} - Request body keys: {list(body.keys())}", file=sys.stderr, flush=True)
        
        if detail is not None:
            if isinstance(detail, dict):
                detail_keys = list(detail.keys())
                has_training_data = any(k in detail_keys for k in ['epoch', 'loss', 'step', 'currentStep'])
                print(f"[API Client] Task {task_id} - Detail to send: keys={detail_keys}, hasTrainingData={has_training_data}", file=sys.stderr, flush=True)
                if has_training_data:
                    print(f"[API Client] Task {task_id} - Training data in detail: epoch={detail.get('epoch')}, loss={detail.get('loss')}, step={detail.get('step')}, currentStep={detail.get('currentStep')}", 
                          file=sys.stderr, flush=True)
            else:
                print(f"[API Client] Task {task_id} - Detail type: {type(detail)}", file=sys.stderr, flush=True)
        
        if completed_count is not None:
            print(f"[API Client] Task {task_id} - completedCount: {completed_count}", file=sys.stderr, flush=True)
        if status is not None:
            print(f"[API Client] Task {task_id} - status: {status}", file=sys.stderr, flush=True)
        
        # Make PATCH request
        endpoint = f'/api/training/{task_id}'
        try:
            print(f"[API Client] Task {task_id} - Making PATCH request to {endpoint}", file=sys.stderr, flush=True)
            response = self._make_request('PATCH', endpoint, body)
            print(f"[API Client] Task {task_id} - API call successful", file=sys.stderr, flush=True)
            
            # Log successful update (truncate detail if too long)
            if detail:
                detail_str = json.dumps(detail, ensure_ascii=False)
                log_detail = detail_str[:200] + '...' if len(detail_str) > 200 else detail_str
                print(f"[API Update] Task {task_id} detail: {log_detail}", file=sys.stderr, flush=True)
            
            return response.get('task', {})
            
        except Exception as e:
            # Log error but don't crash training
            print(f"[API Update] Failed to update task {task_id}: {e}", file=sys.stderr, flush=True)
            raise
    
    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        """
        Get training task via API.
        
        Args:
            task_id: Task ID
            
        Returns:
            Task data or None if not found
        """
        endpoint = f'/api/training/{task_id}'
        try:
            response = self._make_request('GET', endpoint)
            return response.get('task')
        except Exception as e:
            print(f"[API Client] Failed to get task {task_id}: {e}", file=sys.stderr, flush=True)
            return None
