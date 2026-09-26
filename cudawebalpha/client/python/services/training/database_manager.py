#!/usr/bin/env python3
"""
Database management module for training script.
Handles all SQLite database operations.
"""

import json
import sqlite3
import os
import sys
import math
from typing import Dict, List, Any, Optional
from pathlib import Path

# Import output for error reporting
try:
    from .output import emit_progress
except ImportError:
    def emit_progress(data):
        print(json.dumps(data), flush=True)


def get_db_connection(db_path: str, timeout: float = 5.0):
    """
    Create a SQLite database connection with timeout and WAL mode for better concurrency.
    
    Args:
        db_path: Path to SQLite database file
        timeout: Timeout in seconds for database operations (default: 5.0)
    
    Returns:
        sqlite3.Connection: Database connection with WAL mode enabled
    """
    conn = sqlite3.connect(db_path, timeout=timeout)
    conn.execute('PRAGMA journal_mode=WAL')
    return conn


def sanitize_json_for_db(data):
    """
    Sanitize data for JSON storage in database.
    Converts very large numbers to strings to avoid precision/encoding issues.
    Handles NaN and Inf values, and ensures all data is JSON-serializable.
    Also validates and cleans strings to ensure valid UTF-8 encoding.
    """
    if isinstance(data, dict):
        sanitized = {}
        for key, value in data.items():
            # Ensure key is a string
            if not isinstance(key, str):
                key = str(key)
            
            # Convert very large numbers to strings
            if isinstance(value, (int, float)):
                if abs(value) > 1e15:  # Very large numbers
                    sanitized[key] = str(value)
                elif isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
                    sanitized[key] = str(value)
                else:
                    sanitized[key] = value
            elif isinstance(value, dict):
                sanitized[key] = sanitize_json_for_db(value)
            elif isinstance(value, list):
                sanitized[key] = [sanitize_json_for_db(item) if isinstance(item, (dict, list)) else item for item in value]
            elif isinstance(value, str):
                # Ensure string is valid UTF-8 and doesn't contain control characters that break JSON
                # Remove or replace problematic characters
                try:
                    # Validate UTF-8 encoding
                    value.encode('utf-8').decode('utf-8')
                    # Remove control characters except newline, tab, carriage return
                    cleaned = ''.join(char for char in value if ord(char) >= 32 or char in '\n\t\r')
                    sanitized[key] = cleaned
                except (UnicodeEncodeError, UnicodeDecodeError):
                    # If encoding fails, replace with safe string
                    sanitized[key] = value.encode('utf-8', errors='replace').decode('utf-8')
            elif value is None:
                sanitized[key] = None
            else:
                # For other types, convert to string
                try:
                    sanitized[key] = str(value)
                except Exception:
                    sanitized[key] = ''
        return sanitized
    elif isinstance(data, list):
        return [sanitize_json_for_db(item) if isinstance(item, (dict, list)) else item for item in data]
    elif isinstance(data, str):
        # Ensure string is valid UTF-8
        try:
            data.encode('utf-8').decode('utf-8')
            return ''.join(char for char in data if ord(char) >= 32 or char in '\n\t\r')
        except (UnicodeEncodeError, UnicodeDecodeError):
            return data.encode('utf-8', errors='replace').decode('utf-8')
    return data


def validate_json_string(json_str: str) -> str:
    """
    Validate and sanitize a JSON string before storing in database.
    Returns a valid JSON string or empty string if validation fails.
    """
    if not isinstance(json_str, str):
        try:
            json_str = json.dumps(json_str)
        except Exception:
            return ''
    
    # Try to parse and re-stringify to ensure valid JSON
    try:
        parsed = json.loads(json_str)
        sanitized = sanitize_json_for_db(parsed)
        return json.dumps(sanitized, ensure_ascii=False)
    except (json.JSONDecodeError, TypeError, ValueError) as e:
        # If JSON is invalid, try to repair or return empty
        print(f"[WARN] Invalid JSON detected, attempting to sanitize: {str(e)}", file=sys.stderr, flush=True)
        try:
            # Try to sanitize the string itself
            cleaned = json_str.encode('utf-8', errors='replace').decode('utf-8')
            # Remove control characters
            cleaned = ''.join(char for char in cleaned if ord(char) >= 32 or char in '\n\t\r')
            # Try parsing again
            parsed = json.loads(cleaned)
            sanitized = sanitize_json_for_db(parsed)
            return json.dumps(sanitized, ensure_ascii=False)
        except Exception:
            # If all else fails, return empty JSON object
            print(f"[ERROR] Failed to sanitize JSON, using empty object: {str(e)}", file=sys.stderr, flush=True)
            return '{}'


def update_task_in_db(db_path: str, task_id: str, updates: Dict[str, Any]):
    """Update task in database."""
    try:
        # Use helper function for connection with timeout and WAL mode
        conn = get_db_connection(db_path)
        cursor = conn.cursor()
        
        # Check if Task table exists
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='Task'")
        if not cursor.fetchone():
            # Try lowercase 'task' as well
            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='task'")
            if not cursor.fetchone():
                # List all tables for debugging
                cursor.execute("SELECT name FROM sqlite_master WHERE type='table'")
                tables = [row[0] for row in cursor.fetchall()]
                error_msg = (
                    f"Task table not found in database: {db_path}\n"
                    f"Available tables: {', '.join(tables) if tables else 'none'}\n"
                    f"Database may not be initialized. Please ensure Prisma migrations have been run."
                )
                conn.close()
                raise sqlite3.OperationalError(error_msg)
        
        # Build update query
        set_clauses = []
        values = []
        
        if 'status' in updates:
            set_clauses.append('status = ?')
            values.append(updates['status'])
        
        if 'completedCount' in updates:
            set_clauses.append('"completedCount" = ?')
            values.append(updates['completedCount'])
        
        if 'detail' in updates:
            set_clauses.append('detail = ?')
            
            # Read existing detail to merge, not overwrite
            cursor.execute('SELECT detail FROM Task WHERE id = ?', (task_id,))
            existing_result = cursor.fetchone()
            existing_detail = {}
            if existing_result and existing_result[0]:
                try:
                    existing_detail = json.loads(existing_result[0])
                except:
                    pass  # If parse fails, use empty dict
            
            # Merge new detail into existing
            if isinstance(updates['detail'], dict):
                merged_detail = {**existing_detail, **updates['detail']}
            elif isinstance(updates['detail'], str):
                try:
                    new_detail = json.loads(updates['detail'])
                    merged_detail = {**existing_detail, **new_detail}
                except:
                    merged_detail = existing_detail  # Keep existing if new is invalid
            else:
                merged_detail = existing_detail  # Keep existing if type is wrong
            
            # Sanitize and serialize merged detail
            sanitized_detail = sanitize_json_for_db(merged_detail)
            detail_str = json.dumps(sanitized_detail, ensure_ascii=False)
            values.append(detail_str)
            # Log for debugging (truncate if too long)
            log_detail = detail_str[:200] + '...' if len(detail_str) > 200 else detail_str
            print(f"[DB Update] Task {task_id} detail: {log_detail}", file=sys.stderr, flush=True)
            
            # Debug: Check if eta/remainingTime are in the detail being saved
            if 'eta' in merged_detail or 'remainingTime' in merged_detail:
                eta_val = merged_detail.get('eta', 'NOT_FOUND')
                remaining_val = merged_detail.get('remainingTime', 'NOT_FOUND')
                print(f"[DB Update] Task {task_id} ETA values - eta={eta_val}, remainingTime={remaining_val}", 
                      file=sys.stderr, flush=True)
        
        if 'note' in updates:
            set_clauses.append('note = ?')
            # Type safety: Ensure note is a valid JSON string
            if isinstance(updates['note'], dict):
                sanitized_note = sanitize_json_for_db(updates['note'])
                note_str = json.dumps(sanitized_note, ensure_ascii=False)
            elif isinstance(updates['note'], str):
                # Validate and sanitize JSON string
                note_str = validate_json_string(updates['note'])
            else:
                # Convert to dict first, then sanitize
                try:
                    if hasattr(updates['note'], '__dict__'):
                        note_dict = updates['note'].__dict__
                    else:
                        note_dict = {'value': str(updates['note'])}
                    sanitized_note = sanitize_json_for_db(note_dict)
                    note_str = json.dumps(sanitized_note, ensure_ascii=False)
                except Exception as e:
                    print(f"[WARN] Failed to convert note to JSON, using empty: {e}", file=sys.stderr, flush=True)
                    note_str = '{}'
            values.append(note_str)
        
        if 'endTime' in updates:
            set_clauses.append('endTime = ?')
            values.append(updates['endTime'])
        
        if set_clauses:
            values.append(task_id)
            query = f'UPDATE Task SET {", ".join(set_clauses)} WHERE id = ?'
            cursor.execute(query, values)
            conn.commit()
            print(f"[DB Update] Task {task_id} updated successfully", file=sys.stderr, flush=True)
        else:
            print(f"[DB Update] No updates to apply for task {task_id}", file=sys.stderr, flush=True)
        
        conn.close()
    except Exception as e:
        error_msg = f'Failed to update task in database: {str(e)}'
        print(f"[DB Update Error] {error_msg}", file=sys.stderr, flush=True)
        emit_progress({
            'type': 'error',
            'message': error_msg
        })


def get_datasets_from_db(db_path: str, dataset_ids: List[str]) -> List[Dict[str, Any]]:
    """Fetch datasets from database."""
    try:
        if not db_path or not os.path.exists(db_path):
            error_msg = f"Database file not found: {db_path}"
            print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
            emit_progress({
                'type': 'error',
                'message': error_msg
            })
            return []
        
        # Use helper function for connection with timeout and WAL mode
        conn = get_db_connection(db_path)
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        
        # Check if Datasets table exists
        cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='Datasets'")
        if not cursor.fetchone():
            # Try lowercase 'datasets' as well
            cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='datasets'")
            if not cursor.fetchone():
                # List all tables for debugging
                cursor.execute("SELECT name FROM sqlite_master WHERE type='table'")
                tables = [row[0] for row in cursor.fetchall()]
                error_msg = (
                    f"Datasets table not found in database: {db_path}\n"
                    f"Available tables: {', '.join(tables) if tables else 'none'}\n"
                    f"Database may not be initialized. Please ensure Prisma migrations have been run."
                )
                print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
                conn.close()
                emit_progress({
                    'type': 'error',
                    'message': error_msg
                })
                return []
        
        placeholders = ','.join(['?'] * len(dataset_ids))
        query = f'SELECT * FROM Datasets WHERE id IN ({placeholders})'
        cursor.execute(query, dataset_ids)
        
        rows = cursor.fetchall()
        datasets = [dict(row) for row in rows]
        
        print(f"[INFO] Loaded {len(datasets)} datasets from database (requested {len(dataset_ids)} IDs)", 
              file=sys.stderr, flush=True)
        
        if len(datasets) < len(dataset_ids):
            missing_ids = set(dataset_ids) - {d.get('id') for d in datasets}
            print(f"[WARN] {len(missing_ids)} dataset IDs not found in database: {missing_ids}", 
                  file=sys.stderr, flush=True)
        
        conn.close()
        return datasets
    except Exception as e:
        error_msg = f'Failed to fetch datasets from database: {str(e)}'
        print(f"[ERROR] {error_msg}", file=sys.stderr, flush=True)
        import traceback
        traceback.print_exc()
        emit_progress({
            'type': 'error',
            'message': error_msg
        })
        return []


class DatabaseManager:
    """Encapsulates database operations."""
    
    def __init__(self, db_path: str):
        """Initialize database manager."""
        self.db_path = db_path
    
    def update_task(self, task_id: str, updates: Dict[str, Any]):
        """Update task in database."""
        update_task_in_db(self.db_path, task_id, updates)
    
    def get_datasets(self, dataset_ids: List[str]) -> List[Dict[str, Any]]:
        """Fetch datasets from database."""
        return get_datasets_from_db(self.db_path, dataset_ids)
    
    def get_task_status(self, task_id: str) -> int:
        """Get task status from database."""
        try:
            # Use helper function for connection with timeout and WAL mode
            conn = get_db_connection(self.db_path)
            cursor = conn.cursor()
            cursor.execute('SELECT status FROM Task WHERE id = ?', (task_id,))
            result = cursor.fetchone()
            conn.close()
            return result[0] if result else None
        except Exception as e:
            print(f"[WARN] Could not get task status: {e}", file=sys.stderr, flush=True)
            return None
    
    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        """Get task from database."""
        try:
            conn = get_db_connection(self.db_path)
            conn.row_factory = sqlite3.Row
            cursor = conn.cursor()
            cursor.execute('SELECT * FROM Task WHERE id = ?', (task_id,))
            result = cursor.fetchone()
            conn.close()
            return dict(result) if result else None
        except Exception as e:
            print(f"[WARN] Could not get task: {e}", file=sys.stderr, flush=True)
            return None