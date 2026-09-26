/**
 * sqlite3 CLI detection utility
 * Finds sqlite3 command with platform-aware path resolution
 */

const { execSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

/**
 * Find sqlite3 command with platform-aware detection
 * @returns {string|null} Path to sqlite3 command or null if not found
 */
function findSqlite3Command() {
  const platform = os.platform();
  
  if (platform === 'win32') {
    // Windows: Check common locations
    const possiblePaths = [
      'sqlite3.exe',
      path.join(process.cwd(), 'node_modules', '.bin', 'sqlite3.exe'),
      path.join(process.env.ProgramFiles || 'C:\\Program Files', 'sqlite3', 'sqlite3.exe'),
      path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'sqlite3', 'sqlite3.exe'),
      path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'sqlite3', 'sqlite3.exe'),
    ];
    
    // Check if file exists first
    for (const sqlitePath of possiblePaths) {
      if (fs.existsSync(sqlitePath)) {
        try {
          execSync(`"${sqlitePath}" --version`, { 
            stdio: 'ignore', 
            timeout: 1000,
            shell: true
          });
          return sqlitePath;
        } catch (e) {
          continue;
        }
      }
    }
    
    // Try PATH
    try {
      execSync('sqlite3.exe --version', { 
        stdio: 'ignore', 
        timeout: 1000,
        shell: true
      });
      return 'sqlite3.exe';
    } catch (e) {
      return null;
    }
  } else {
    // Unix-like: Check PATH
    try {
      execSync('sqlite3 --version', { 
        stdio: 'ignore', 
        timeout: 1000
      });
      return 'sqlite3';
    } catch (e) {
      // Try common Unix locations
      const unixPaths = [
        '/usr/bin/sqlite3',
        '/usr/local/bin/sqlite3',
        '/opt/local/bin/sqlite3',
      ];
      
      for (const sqlitePath of unixPaths) {
        if (fs.existsSync(sqlitePath)) {
          try {
            execSync(`"${sqlitePath}" --version`, { 
              stdio: 'ignore', 
              timeout: 1000
            });
            return sqlitePath;
          } catch (e) {
            continue;
          }
        }
      }
      
      return null;
    }
  }
}

/**
 * Get sqlite3 command or throw error with helpful message
 * @returns {string} Path to sqlite3 command
 * @throws {Error} If sqlite3 is not found
 */
function getSqlite3Command() {
  const cmd = findSqlite3Command();
  
  if (!cmd) {
    const platform = os.platform();
    let installInstructions = '';
    
    if (platform === 'win32') {
      installInstructions = 'Download from https://www.sqlite.org/download.html';
    } else if (platform === 'darwin') {
      installInstructions = 'Run: brew install sqlite';
    } else {
      // Linux: Detect distribution and provide appropriate command
      let installCmd = 'sudo apt-get install sqlite3'; // Default (Debian/Ubuntu)
      
      try {
        // Try to detect Linux distribution
        if (fs.existsSync('/etc/os-release')) {
          const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
          const idMatch = osRelease.match(/^ID=["']?([^"'\n]+)["']?/m);
          const idLikeMatch = osRelease.match(/^ID_LIKE=["']?([^"'\n]+)["']?/m);
          
          const id = (idMatch ? idMatch[1] : '').toLowerCase();
          const idLike = (idLikeMatch ? idLikeMatch[1] : '').toLowerCase();
          
          if (id.includes('fedora') || id.includes('rhel') || id.includes('centos') || idLike.includes('fedora')) {
            installCmd = 'sudo dnf install sqlite'; // Fedora/RHEL/CentOS
          } else if (id.includes('arch') || idLike.includes('arch')) {
            installCmd = 'sudo pacman -S sqlite'; // Arch Linux
          } else if (id.includes('opensuse') || idLike.includes('suse')) {
            installCmd = 'sudo zypper install sqlite3'; // openSUSE
          } else if (id.includes('alpine')) {
            installCmd = 'sudo apk add sqlite'; // Alpine Linux
          } else if (id.includes('debian') || id.includes('ubuntu') || idLike.includes('debian')) {
            installCmd = 'sudo apt-get install sqlite3'; // Debian/Ubuntu
          }
        }
      } catch (e) {
        // Fallback to default if detection fails
      }
      
      installInstructions = installCmd;
    }
    
    throw new Error(
      `sqlite3 command not found. Please install sqlite3:\n` +
      `  ${installInstructions}`
    );
  }
  
  return cmd;
}

module.exports = {
  findSqlite3Command,
  getSqlite3Command
};

