#!/usr/bin/env node
/**
 * Network Utilities - Shared module for network error detection and handling
 * Used by bootstrap scripts to handle network/DNS errors gracefully
 */

const fs = require('fs');
const path = require('path');

/**
 * Check if error output indicates a network/DNS error
 * @param {string} errorOutput - Error output from pip or other command
 * @returns {boolean} True if error is network-related
 */
function isNetworkError(errorOutput) {
  if (!errorOutput) return false;
  
  const networkErrorPatterns = [
    /nodename nor servname/i,
    /Name or service not known/i,
    /Failed to establish/i,
    /Connection refused/i,
    /Network is unreachable/i,
    /Temporary failure in name resolution/i,
    /getaddrinfo ENOTFOUND/i,
    /ETIMEDOUT/i,
    /ECONNREFUSED/i,
    /ENOTFOUND/i,
    /DNS.*error/i,
    /resolve.*host/i
  ];
  
  const errorString = typeof errorOutput === 'string' 
    ? errorOutput 
    : errorOutput.toString();
  
  return networkErrorPatterns.some(pattern => pattern.test(errorString));
}

/**
 * Create fallback requirements file without PyTorch index URLs
 * This helps when DNS/network issues prevent accessing PyTorch index
 * @param {string} originalFile - Path to original requirements file
 * @param {string} outputDir - Directory to save fallback file
 * @returns {string} Path to fallback requirements file
 */
function createFallbackRequirements(originalFile, outputDir) {
  if (!fs.existsSync(originalFile)) {
    throw new Error(`Original requirements file not found: ${originalFile}`);
  }
  
  const fallbackFile = path.join(outputDir, 'requirements_fallback.txt');
  
  // Read original file and remove index URL lines
  const content = fs.readFileSync(originalFile, 'utf8');
  const lines = content.split('\n');
  
  const filteredLines = lines.filter(line => {
    const trimmed = line.trim();
    return !trimmed.startsWith('--extra-index-url') && 
           !trimmed.startsWith('--index-url') &&
           trimmed.length > 0; // Keep non-empty lines
  });
  
  if (filteredLines.length === 0) {
    throw new Error('Fallback requirements file would be empty');
  }
  
  // Ensure output directory exists
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  fs.writeFileSync(fallbackFile, filteredLines.join('\n'), 'utf8');
  
  return fallbackFile;
}

/**
 * Check internet connectivity
 * @returns {Promise<boolean>} True if internet is available
 */
function checkInternetConnectivity() {
  return new Promise((resolve) => {
    // Try DNS lookup first (lightweight)
    const dns = require('dns');
    dns.lookup('pypi.org', (err) => {
      if (!err) {
        resolve(true);
        return;
      }
      
      // Fallback: try ping (if available)
      const { spawn } = require('child_process');
      const ping = spawn('ping', ['-c', '1', '-W', '2', '8.8.8.8'], {
        stdio: 'ignore'
      });
      
      ping.on('close', (code) => {
        resolve(code === 0);
      });
      
      ping.on('error', () => {
        resolve(false);
      });
      
      // Timeout after 3 seconds
      setTimeout(() => {
        ping.kill();
        resolve(false);
      }, 3000);
    });
  });
}

module.exports = {
  isNetworkError,
  createFallbackRequirements,
  checkInternetConnectivity
};
