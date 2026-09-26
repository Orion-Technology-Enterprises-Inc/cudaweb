#!/usr/bin/env python3
"""
Quick script to check if ETA/remainingTime is being saved in the database.
Usage: python check_eta_in_db.py <task_id> [db_path]
"""

import sys
import json
import sqlite3
from pathlib import Path

def check_eta_in_db(task_id: str, db_path: str = None):
    """Check if ETA is in database for a given task."""
    if not db_path:
        # Try to find database
        possible_paths = [
            Path.cwd() / 'prisma' / 'db.sqlite',
            Path.cwd() / 'local-db' / 'db.sqlite',
            Path.home() / 'AppData' / 'Roaming' / 'cudaweb' / 'local-db' / 'db.sqlite',  # Windows
            Path.home() / 'Library' / 'Application Support' / 'cudaweb' / 'local-db' / 'db.sqlite',  # macOS
            Path.home() / '.config' / 'cudaweb' / 'local-db' / 'db.sqlite',  # Linux
        ]
        
        for p in possible_paths:
            if p.exists():
                db_path = str(p)
                break
        
        if not db_path:
            print("ERROR: Database not found. Please provide db_path.")
            return
    
    if not Path(db_path).exists():
        print(f"ERROR: Database file not found: {db_path}")
        return
    
    try:
        conn = sqlite3.connect(db_path)
        cursor = conn.cursor()
        
        # Get task detail
        cursor.execute('SELECT detail FROM Task WHERE id = ?', (task_id,))
        result = cursor.fetchone()
        conn.close()
        
        if not result or not result[0]:
            print(f"ERROR: Task {task_id} not found or has no detail")
            return
        
        detail_str = result[0]
        try:
            detail = json.loads(detail_str)
        except json.JSONDecodeError as e:
            print(f"ERROR: Failed to parse detail JSON: {e}")
            print(f"Detail (first 500 chars): {detail_str[:500]}")
            return
        
        print(f"\n=== Task {task_id} Detail Analysis ===")
        print(f"Phase: {detail.get('phase', 'NOT_FOUND')}")
        print(f"Progress: {detail.get('progressPercentage', 'NOT_FOUND')}%")
        print(f"Current Step: {detail.get('currentStep', 'NOT_FOUND')}")
        print(f"Total Steps: {detail.get('totalSteps', 'NOT_FOUND')}")
        print(f"\n--- ETA Fields ---")
        print(f"eta: {detail.get('eta', 'NOT_FOUND')}")
        print(f"remainingTime: {detail.get('remainingTime', 'NOT_FOUND')}")
        
        # Check metrics dict
        metrics = detail.get('metrics', {})
        if isinstance(metrics, dict):
            print(f"\n--- Metrics Dict ---")
            print(f"metrics.eta: {metrics.get('eta', 'NOT_FOUND')}")
            print(f"All metrics keys: {list(metrics.keys())}")
        
        # Check if values match
        eta_direct = detail.get('eta')
        eta_from_metrics = metrics.get('eta') if isinstance(metrics, dict) else None
        remaining_time = detail.get('remainingTime')
        
        print(f"\n--- Verification ---")
        if eta_direct and eta_direct != 'NOT_FOUND':
            print(f"✅ eta field exists: {eta_direct}")
        else:
            print(f"❌ eta field missing or None")
        
        if remaining_time and remaining_time != 'NOT_FOUND':
            print(f"✅ remainingTime field exists: {remaining_time}")
        else:
            print(f"❌ remainingTime field missing or None")
        
        if eta_direct == remaining_time:
            print(f"✅ eta and remainingTime match")
        else:
            print(f"⚠️  eta and remainingTime don't match: {eta_direct} vs {remaining_time}")
        
        if eta_from_metrics:
            print(f"✅ metrics.eta exists: {eta_from_metrics}")
        else:
            print(f"⚠️  metrics.eta missing or None")
        
    except Exception as e:
        print(f"ERROR: {e}")
        import traceback
        traceback.print_exc()

if __name__ == '__main__':
    if len(sys.argv) < 2:
        print("Usage: python check_eta_in_db.py <task_id> [db_path]")
        sys.exit(1)
    
    task_id = sys.argv[1]
    db_path = sys.argv[2] if len(sys.argv) > 2 else None
    check_eta_in_db(task_id, db_path)
