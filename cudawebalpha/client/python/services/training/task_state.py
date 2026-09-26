#!/usr/bin/env python3
"""
Single place for task updates (ApiClient) and dataset reads (DB).
All task status/detail/note updates go through update_task (ApiClient only).
"""

from typing import Dict, Any, List, Optional

try:
    from .api_client import ApiClient
except ImportError:
    from api_client import ApiClient

try:
    from .database_manager import get_datasets_from_db
except ImportError:
    from database_manager import get_datasets_from_db


def get_task(task_id: str, api_url: str) -> Optional[Dict[str, Any]]:
    """Fetch task via API. Returns task dict or None."""
    client = ApiClient(base_url=api_url)
    return client.get_task(task_id)


def update_task(
    task_id: str,
    api_url: str,
    *,
    status: Optional[int] = None,
    detail: Optional[Dict[str, Any]] = None,
    note: Optional[str] = None,
    end_time: Optional[str] = None,
    completed_count: Optional[int] = None,
    total_count: Optional[int] = None,
) -> None:
    """
    Update task via ApiClient (single writer for real-time UI).
    """
    client = ApiClient(base_url=api_url)
    client.update_task(
        task_id=task_id,
        status=status,
        detail=detail,
        note=note,
        end_time=end_time,
        completed_count=completed_count,
        total_count=total_count,
    )


def get_datasets(db_path: str, dataset_ids: List[str]) -> List[Dict[str, Any]]:
    """
    Read datasets from DB (get_datasets_from_db). Returns list of row dicts.
    Caller normalizes to instruction/output.
    """
    return get_datasets_from_db(db_path, dataset_ids)
