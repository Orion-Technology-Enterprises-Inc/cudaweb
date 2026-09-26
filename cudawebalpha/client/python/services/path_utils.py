"""
Cross-platform path utilities for training service.

IMPORTANT: This module provides centralized path resolution for the cudaweb application.
The single source of truth for user data paths is Electron's app.getPath('userData'),
which is passed to Python via the CUDAWEB_USER_DATA environment variable.

All components should use these functions to ensure consistent path resolution
across development and production environments.
"""
import os
import sys
from pathlib import Path
from typing import Optional, List


# Known app name variants (in priority order for scanning)
# - 'CudaWeb': Production Electron app (capitalized)
# - 'cudaweb': Default/legacy lowercase
# - 'cudaweb-client': Development variant
# - 'Electron': Development Electron wrapper
APP_NAME_VARIANTS = ['CudaWeb', 'cudaweb', 'cudaweb-client', 'Electron']

# Environment variable set by Electron with the authoritative user data path
USER_DATA_ENV_VAR = 'CUDAWEB_USER_DATA'

# Cache for env var lookup (env vars don't change during process lifetime)
_env_user_data_cache: Optional[Path] = None
_env_user_data_checked: bool = False


def get_user_data_from_env() -> Optional[Path]:
    """
    Get user data directory from environment variable (set by Electron).
    This is the single source of truth when running under Electron.
    Result is cached since env vars don't change during process lifetime.
    
    Returns:
        Path from CUDAWEB_USER_DATA env var, or None if not set
    """
    global _env_user_data_cache, _env_user_data_checked
    
    if _env_user_data_checked:
        return _env_user_data_cache
    
    env_path = os.environ.get(USER_DATA_ENV_VAR)
    if env_path and env_path.strip():
        _env_user_data_cache = Path(env_path)
    else:
        _env_user_data_cache = None
    
    _env_user_data_checked = True
    return _env_user_data_cache


def get_user_data_dir_for_app(app_name: str) -> Path:
    """
    Get platform-appropriate user data directory for a specific app name.
    This is a low-level function - prefer get_primary_user_data_dir() for writing
    and get_candidate_user_data_dirs() for reading.
    
    Args:
        app_name: Application name for directory structure
        
    Returns:
        Path to user data directory
    """
    if os.name == 'nt':  # Windows
        # Windows: Use AppData\Roaming
        app_data = os.getenv('APPDATA', Path.home() / 'AppData' / 'Roaming')
        return Path(app_data) / app_name
    elif sys.platform == 'darwin':  # macOS
        # macOS: Use ~/Library/Application Support
        return Path.home() / 'Library' / 'Application Support' / app_name
    else:  # Linux and other Unix-like
        # Linux: Use ~/.local/share (XDG_DATA_HOME)
        xdg_data_home = os.getenv('XDG_DATA_HOME', Path.home() / '.local' / 'share')
        return Path(xdg_data_home) / app_name


def get_primary_user_data_dir() -> Path:
    """
    Get THE primary user data directory for writing.
    Uses CUDAWEB_USER_DATA env var if set (Electron), otherwise defaults to 'cudaweb'.
    
    This should be used for all WRITE operations to ensure consistency.
    
    Returns:
        Path to primary user data directory
    """
    env_path = get_user_data_from_env()
    if env_path:
        return env_path
    return get_user_data_dir_for_app('cudaweb')


def get_candidate_user_data_dirs() -> List[Path]:
    """
    Get all candidate user data directories for reading/scanning.
    Checks env var first, then all known app name variants.
    Deduplicates and returns only existing directories.
    
    This should be used for all READ/SCAN operations to ensure we find
    data regardless of where it was created.
    
    Returns:
        List of existing user data directories to scan
    """
    candidates = []
    seen = set()
    
    def add_if_exists(path: Path) -> None:
        # Use str() directly for deduplication - paths are already absolute
        path_str = str(path)
        if path_str in seen:
            return
        seen.add(path_str)
        # Single filesystem call: exists() implies is_dir() check is needed
        try:
            if path.is_dir():
                candidates.append(path)
        except OSError:
            # Permission denied or other OS error - skip this path
            pass
    
    # Priority 1: Environment variable (Electron's authoritative path)
    env_path = get_user_data_from_env()
    if env_path:
        add_if_exists(env_path)
    
    # Priority 2: All known app name variants
    for app_name in APP_NAME_VARIANTS:
        add_if_exists(get_user_data_dir_for_app(app_name))
    
    return candidates


def get_user_data_dir(app_name: str = 'cudaweb') -> Path:
    """
    Get platform-appropriate user data directory.
    
    DEPRECATED: Use get_primary_user_data_dir() for writing or 
    get_candidate_user_data_dirs() for reading. This function is kept
    for backward compatibility but now checks CUDAWEB_USER_DATA first.
    
    Args:
        app_name: Application name for directory structure (ignored if env var set)
        
    Returns:
        Path to user data directory
    """
    # Check env var first (single source of truth from Electron)
    env_path = get_user_data_from_env()
    if env_path:
        return env_path
    
    # Fallback to app_name-based path
    return get_user_data_dir_for_app(app_name)


def _get_candidate_subdirs(subpath: str) -> List[Path]:
    """
    Internal helper to get candidate subdirectories under user data dirs.
    Deduplicates and returns only existing directories.
    
    Args:
        subpath: Relative path under user data dir (e.g., 'models/trained')
        
    Returns:
        List of existing directories
    """
    candidates = []
    seen = set()
    
    for user_data_dir in get_candidate_user_data_dirs():
        target_dir = user_data_dir / subpath
        # Use str() directly - no need for resolve() since parent was already checked
        path_str = str(target_dir)
        if path_str not in seen:
            seen.add(path_str)
            if target_dir.exists() and target_dir.is_dir():
                candidates.append(target_dir)
    
    return candidates


def get_candidate_trained_models_dirs() -> List[Path]:
    """
    Get all candidate directories where trained models might exist.
    
    Returns:
        List of existing trained models directories to scan
    """
    return _get_candidate_subdirs('models/trained')


def get_candidate_downloaded_models_dirs() -> List[Path]:
    """
    Get all candidate directories where downloaded HuggingFace models might exist.
    
    Returns:
        List of existing downloaded models directories to scan
    """
    return _get_candidate_subdirs('models/downloaded')


def get_primary_trained_models_dir() -> Path:
    """
    Get THE primary directory for storing trained models.
    
    Returns:
        Path to trained models directory (may not exist yet)
    """
    return get_primary_user_data_dir() / 'models' / 'trained'


def get_primary_downloaded_models_dir() -> Path:
    """
    Get THE primary directory for storing downloaded HuggingFace models.
    
    Returns:
        Path to downloaded models directory (may not exist yet)
    """
    return get_primary_user_data_dir() / 'models' / 'downloaded'


def get_models_dir(task_id: str, app_name: str = 'cudaweb') -> Path:
    """
    Get platform-appropriate models directory for a task.
    Uses CUDAWEB_USER_DATA env var if set, otherwise falls back to app_name.
    
    Args:
        task_id: Task ID
        app_name: Application name (ignored if env var set)
        
    Returns:
        Path to models directory for the task
    """
    # Use primary user data dir (checks env var first)
    base_dir = get_primary_user_data_dir() / 'models' / 'trained' / task_id
    
    # Handle Windows long paths (MAX_PATH = 260 chars)
    # Use extended path prefix if path is too long
    if os.name == 'nt' and len(str(base_dir)) > 200:
        # Use \\?\ prefix for extended path support (requires Windows 10 1607+)
        base_dir_str = str(base_dir)
        if not base_dir_str.startswith('\\\\?\\'):
            base_dir = Path('\\\\?\\' + base_dir_str)
    
    return base_dir


def find_task_models_dir(task_id: str) -> Optional[Path]:
    """
    Find an existing trained model directory for a task across all candidate locations.
    
    Args:
        task_id: Task ID to find
        
    Returns:
        Path to existing task directory, or None if not found
    """
    for trained_models_dir in get_candidate_trained_models_dirs():
        task_dir = trained_models_dir / task_id
        if task_dir.exists() and task_dir.is_dir():
            return task_dir
    return None


def normalize_path(path_str: str) -> Path:
    """
    Normalize a path string, handling ~ expansion and relative paths.
    
    Args:
        path_str: Path string to normalize
        
    Returns:
        Normalized Path object
    """
    if not path_str:
        raise ValueError("Path string cannot be empty")
    
    # Expand ~ to home directory
    if path_str.startswith('~'):
        path_str = os.path.expanduser(path_str)
    
    # Convert to Path and resolve
    path_obj = Path(path_str)
    
    # Resolve relative paths
    if not path_obj.is_absolute():
        path_obj = Path.cwd() / path_obj
    
    return path_obj.resolve()


def ensure_dir_exists(dir_path: Path) -> None:
    """
    Ensure a directory exists, creating it if necessary.
    Raises PermissionError if creation fails due to permissions.
    
    Args:
        dir_path: Directory path to ensure exists
        
    Raises:
        PermissionError: If directory cannot be created due to permissions
        OSError: If directory cannot be created for other reasons
    """
    try:
        dir_path.mkdir(parents=True, exist_ok=True)
    except PermissionError as e:
        raise PermissionError(
            f"Cannot create directory {dir_path}: Permission denied. "
            f"Please check directory permissions or run with appropriate privileges."
        ) from e
    except OSError as e:
        raise OSError(
            f"Cannot create directory {dir_path}: {e}"
        ) from e


def get_candidate_db_paths(prioritized_path: Optional[str] = None):
    """
    Return a list of database paths to try, in order.
    Matches resolution order used by Next.js (lib/db/index.js) and Electron
    so we can find the task regardless of which process created it.
    If prioritized_path is given and exists, it is first.
    """
    candidates = []
    seen = set()

    def add(p: Optional[str]) -> None:
        if not p or p in seen:
            return
        seen.add(p)
        if Path(p).exists():
            candidates.append(p)

    add(prioritized_path)
    add(os.environ.get('DB_PATH'))

    # Project root: from env in dev (set by Electron); else __file__-based fallback
    project_root_env = os.environ.get('PROJECT_ROOT')
    if project_root_env and project_root_env.strip():
        project_root = Path(project_root_env).resolve()
    else:
        project_root = Path(__file__).resolve().parent.parent.parent
    add(str(project_root / 'prisma' / 'db.sqlite'))
    add(str(project_root / 'local-db' / 'db.sqlite'))

    # Check CUDAWEB_USER_DATA first (single source of truth from Electron)
    env_user_data = get_user_data_from_env()
    if env_user_data:
        add(str(env_user_data / 'local-db' / 'db.sqlite'))
        add(str(env_user_data / 'prisma' / 'db.sqlite'))

    # User data dirs (all known variants for backward compatibility)
    for app_name in APP_NAME_VARIANTS:
        add(str(get_user_data_dir_for_app(app_name) / 'local-db' / 'db.sqlite'))
        add(str(get_user_data_dir_for_app(app_name) / 'prisma' / 'db.sqlite'))

    return candidates


def get_db_path() -> Optional[str]:
    """
    Get database path from environment or default location.
    Checks both cudaweb-client (dev mode) and cudaweb (production) directories.
    
    Returns:
        Path to database file, or None if not found
    """
    for path in get_candidate_db_paths(prioritized_path=os.environ.get('DB_PATH')):
        return path
    return None


def normalize_and_save_path(path_str: str) -> str:
    """
    Normalize a path for saving to database (production-safe).
    
    Resolves relative paths to absolute and resolves symlinks to get canonical path.
    This ensures paths are consistent and reliable for storage/retrieval.
    
    Args:
        path_str: Path string to normalize
        
    Returns:
        Normalized absolute path string suitable for storage
    """
    if not path_str:
        return path_str
    
    # Resolve to absolute path (handles relative paths and symlinks)
    # This is safe - it only resolves the path string, doesn't write files
    return str(Path(path_str).resolve())
