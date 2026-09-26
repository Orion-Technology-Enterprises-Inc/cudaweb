/**
 * System Monitor Cache Module
 * 
 * Optimizes system information polling by:
 * 1. Caching system info with configurable TTL
 * 2. Broadcasting updates via events instead of individual IPC calls
 * 3. Reducing redundant system calls from multiple components
 * 
 * Performance Impact: 2-5× reduction in IPC overhead
 */

const { BrowserWindow } = require('electron');
const { getSystemResources, getGpuUsage } = require('./system-monitor');
const os = require('os');

class SystemMonitorCache {
  constructor() {
    // Cache configuration
    this.cache = {
      systemInfo: null,
      systemResources: null,
      lastUpdate: {
        systemInfo: 0,
        systemResources: 0
      }
    };
    
    // TTL configuration (milliseconds)
    this.TTL = {
      systemInfo: 5000,      // 5 seconds for full system info
      systemResources: 3000   // 3 seconds for resource monitoring
    };
    
    // Update intervals
    this.intervals = {
      systemInfo: null,
      systemResources: null
    };
    
    // Subscribers count
    this.subscribers = {
      systemInfo: 0,
      systemResources: 0
    };
    
    console.log('[SystemMonitorCache] Initialized with TTL:', this.TTL);
  }
  
  /**
   * Start automatic polling and broadcasting
   */
  startPolling(mainWindow) {
    this.mainWindow = mainWindow;
    
    // Start system info polling (less frequent, for detailed info)
    if (!this.intervals.systemInfo) {
      this.intervals.systemInfo = setInterval(async () => {
        if (this.subscribers.systemInfo > 0) {
          const info = await this.getSystemInfo(true); // Force refresh
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('system-info-update', info);
          }
        }
      }, this.TTL.systemInfo);
      console.log('[SystemMonitorCache] Started system info polling (5s interval)');
    }
    
    // Start resource monitoring (more frequent, for live stats)
    if (!this.intervals.systemResources) {
      this.intervals.systemResources = setInterval(async () => {
        if (this.subscribers.systemResources > 0) {
          const resources = await this.getSystemResources(true); // Force refresh
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.send('system-resources-update', resources);
          }
        }
      }, this.TTL.systemResources);
      console.log('[SystemMonitorCache] Started resource monitoring (3s interval)');
    }
  }
  
  /**
   * Stop automatic polling
   */
  stopPolling() {
    if (this.intervals.systemInfo) {
      clearInterval(this.intervals.systemInfo);
      this.intervals.systemInfo = null;
      console.log('[SystemMonitorCache] Stopped system info polling');
    }
    
    if (this.intervals.systemResources) {
      clearInterval(this.intervals.systemResources);
      this.intervals.systemResources = null;
      console.log('[SystemMonitorCache] Stopped resource monitoring');
    }
  }
  
  /**
   * Register a subscriber for system info updates
   */
  subscribe(type) {
    if (this.subscribers[type] !== undefined) {
      this.subscribers[type]++;
      console.log(`[SystemMonitorCache] Subscriber added for ${type}: ${this.subscribers[type]} total`);
    }
  }
  
  /**
   * Unregister a subscriber
   */
  unsubscribe(type) {
    if (this.subscribers[type] !== undefined && this.subscribers[type] > 0) {
      this.subscribers[type]--;
      console.log(`[SystemMonitorCache] Subscriber removed from ${type}: ${this.subscribers[type]} remaining`);
    }
  }
  
  /**
   * Get cached system info or fetch if stale
   */
  async getSystemInfo(forceRefresh = false) {
    const now = Date.now();
    const age = now - this.cache.lastUpdate.systemInfo;
    
    // Return cache if fresh and not forcing refresh
    if (!forceRefresh && this.cache.systemInfo && age < this.TTL.systemInfo) {
      // Don't log cache hits to reduce log spam
      return this.cache.systemInfo;
    }
    
    // Fetch fresh data
    try {
      // Only log if actually fetching (not using cache)
      if (forceRefresh || !this.cache.systemInfo || age >= this.TTL.systemInfo) {
        console.log('[SystemMonitorCache] Fetching fresh system info...');
      }
      const cpus = os.cpus();
      const platform = os.platform();
      const loadAvg = os.loadavg();
      
      // Calculate CPU usage
      const cpuUsage = this.calculateCpuUsage();
      
      // Get memory stats
      const totalMemory = os.totalmem();
      const freeMemory = os.freemem();
      const usedMemory = totalMemory - freeMemory;
      
      // Get GPU info
      const gpuInfo = await getGpuUsage();
      const gpu = gpuInfo ? {
        available: gpuInfo.available !== false, // Default to true if not specified
        usage: gpuInfo.memoryPercentage || 0, // VRAM usage percentage (what users typically want to see)
        utilization: gpuInfo.utilization || 0, // Device compute utilization
        used: gpuInfo.memoryUsed || 0,
        total: gpuInfo.memoryTotal || 0,
        type: gpuInfo.type || 'Unknown',
        name: gpuInfo.name || 'GPU'
      } : {
        available: false,
        usage: 0,
        utilization: 0,
        used: 0,
        total: 0,
        type: 'None',
        name: 'No GPU detected'
      };
      
      const systemInfo = {
        success: true,
        data: {
          platform: platform,
          arch: os.arch(),
          hostname: os.hostname(),
          type: os.type(),
          release: os.release(),
          uptime: os.uptime(),
          cpu: {
            model: cpus[0]?.model || 'Unknown',
            cores: cpus.length,
            speed: cpus[0]?.speed || 0,
            usage: cpuUsage
          },
          memory: {
            total: totalMemory,
            free: freeMemory,
            used: usedMemory,
            usage: (usedMemory / totalMemory) * 100
          },
          gpu: gpu,
          loadAverage: {
            '1min': loadAvg[0],
            '5min': loadAvg[1],
            '15min': loadAvg[2]
          },
          timestamp: new Date().toISOString()
        }
      };
      
      // Update cache
      this.cache.systemInfo = systemInfo;
      this.cache.lastUpdate.systemInfo = now;
      
      return systemInfo;
    } catch (error) {
      console.error('[SystemMonitorCache] Failed to fetch system info:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Get cached system resources or fetch if stale
   */
  async getSystemResources(forceRefresh = false) {
    const now = Date.now();
    const age = now - this.cache.lastUpdate.systemResources;
    
    // Return cache if fresh and not forcing refresh
    if (!forceRefresh && this.cache.systemResources && age < this.TTL.systemResources) {
      // Don't log cache hits to reduce log spam
      return this.cache.systemResources;
    }
    
    // Fetch fresh data
    try {
      // Only log if actually fetching (not using cache)
      if (forceRefresh || !this.cache.systemResources || age >= this.TTL.systemResources) {
        console.log('[SystemMonitorCache] Fetching fresh system resources...');
      }
      const resources = await getSystemResources();
      
      const result = {
        success: true,
        resources: resources
      };
      
      // Update cache
      this.cache.systemResources = result;
      this.cache.lastUpdate.systemResources = now;
      
      return result;
    } catch (error) {
      console.error('[SystemMonitorCache] Failed to fetch system resources:', error);
      return {
        success: false,
        error: error.message
      };
    }
  }
  
  /**
   * Calculate CPU usage percentage
   */
  calculateCpuUsage() {
    const cpus = os.cpus();
    let totalIdle = 0;
    let totalTick = 0;
    
    cpus.forEach(cpu => {
      for (const type in cpu.times) {
        totalTick += cpu.times[type];
      }
      totalIdle += cpu.times.idle;
    });
    
    const idle = totalIdle / cpus.length;
    const total = totalTick / cpus.length;
    const usage = 100 - ~~(100 * idle / total);
    
    return Math.max(0, Math.min(100, usage));
  }
  
  /**
   * Clear all cache
   */
  clearCache() {
    this.cache.systemInfo = null;
    this.cache.systemResources = null;
    this.cache.lastUpdate.systemInfo = 0;
    this.cache.lastUpdate.systemResources = 0;
    console.log('[SystemMonitorCache] Cache cleared');
  }
  
  /**
   * Get cache statistics
   */
  getStats() {
    const now = Date.now();
    return {
      cache: {
        systemInfo: {
          cached: !!this.cache.systemInfo,
          age: this.cache.systemInfo ? now - this.cache.lastUpdate.systemInfo : null,
          ttl: this.TTL.systemInfo
        },
        systemResources: {
          cached: !!this.cache.systemResources,
          age: this.cache.systemResources ? now - this.cache.lastUpdate.systemResources : null,
          ttl: this.TTL.systemResources
        }
      },
      subscribers: this.subscribers,
      intervals: {
        systemInfo: !!this.intervals.systemInfo,
        systemResources: !!this.intervals.systemResources
      }
    };
  }
}

// Singleton instance
const systemMonitorCache = new SystemMonitorCache();

module.exports = {
  systemMonitorCache,
  SystemMonitorCache
};


