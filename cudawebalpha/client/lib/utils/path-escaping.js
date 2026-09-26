/**
 * Cross-platform path escaping and formatting utilities
 * Handles Windows, macOS, and Linux path escaping for shell commands and database URLs
 */

const os = require('os');

/**
 * Escape a file path for use in shell commands
 * Handles spaces, quotes, and special characters correctly for each platform
 * @param {string} filePath - File path to escape
 * @param {string} platform - Platform (defaults to process.platform)
 * @returns {string} Escaped file path
 */
function escapePathForShell(filePath, platform = process.platform) {
  if (!filePath) return filePath;

  if (platform === 'win32') {
    // Windows: Escape backslashes and quotes
    // SQLite on Windows can handle both backslashes and forward slashes
    // Using forward slashes is safer and more compatible
    let escaped = filePath.replace(/\\/g, '/');
    // Escape quotes
    escaped = escaped.replace(/"/g, '\\"');
    return escaped;
  } else {
    // Unix-like: Escape quotes and spaces
    let escaped = filePath.replace(/"/g, '\\"');
    escaped = escaped.replace(/ /g, '\\ ');
    return escaped;
  }
}

/**
 * Format a file path as a Prisma-compatible DATABASE_URL
 * Prisma prefers forward slashes on Windows for better compatibility
 * @param {string} filePath - File path to format
 * @returns {string} Prisma-compatible DATABASE_URL (file: protocol)
 */
function formatPrismaDatabaseUrl(filePath) {
  if (!filePath) {
    throw new Error('File path is required for DATABASE_URL');
  }

  // Prisma uses file: protocol for SQLite
  // On Windows, convert backslashes to forward slashes for better compatibility
  // Prisma documentation recommends forward slashes
  if (process.platform === 'win32') {
    // Convert backslashes to forward slashes
    const normalized = filePath.replace(/\\/g, '/');
    // Ensure we have a proper file: URL
    return `file:${normalized}`;
  } else {
    // Unix-like: Use as-is (already forward slashes)
    return `file:${filePath}`;
  }
}

/**
 * Escape a SQL query string for use in shell commands
 * @param {string} query - SQL query string
 * @returns {string} Escaped query string
 */
function escapeSqlQuery(query) {
  if (!query) return query;
  // Escape quotes in SQL query
  return query.replace(/"/g, '\\"');
}

module.exports = {
  escapePathForShell,
  formatPrismaDatabaseUrl,
  escapeSqlQuery
};
