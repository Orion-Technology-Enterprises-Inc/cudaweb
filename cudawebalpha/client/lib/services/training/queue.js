/**
 * Training queue service for managing multiple training jobs
 */

/**
 * Training queue manager
 */
class TrainingQueue {
  constructor() {
    this.queue = [];
    this.activeTraining = null;
    this.priorityLevels = {
      high: 3,
      normal: 2,
      low: 1
    };
  }

  /**
   * Add a training job to the queue
   * @param {Object} trainingConfig - Training configuration
   * @param {string} priority - Priority level: 'high', 'normal', or 'low'
   * @returns {string} Queue position
   */
  async enqueue(trainingConfig, priority = 'normal') {
    const jobId = trainingConfig.taskId || `job_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    const job = {
      id: jobId,
      config: trainingConfig,
      priority: priority,
      priorityValue: this.priorityLevels[priority] || 2,
      queuedAt: new Date().toISOString(),
      status: 'queued'
    };

    // Insert job in priority order (higher priority first, then FIFO)
    const insertIndex = this.queue.findIndex(
      q => q.priorityValue < job.priorityValue
    );
    
    if (insertIndex === -1) {
      this.queue.push(job);
    } else {
      this.queue.splice(insertIndex, 0, job);
    }

    // Try to process queue
    await this.processQueue();

    return {
      jobId,
      queuePosition: this.queue.findIndex(j => j.id === jobId) + 1,
      estimatedWaitTime: this.estimateWaitTime(jobId)
    };
  }

  /**
   * Process the queue and start next job if available
   */
  async processQueue() {
    // If there's already an active training, don't start another
    if (this.activeTraining) {
      return;
    }

    // Get next job from queue
    const nextJob = this.queue.find(j => j.status === 'queued');
    if (!nextJob) {
      return;
    }

    // Mark job as starting
    nextJob.status = 'starting';
    this.activeTraining = nextJob;

    try {
      // Start training via Electron IPC
      if (typeof window !== 'undefined' && window.electron?.training) {
        await window.electron.training.startTraining(
          nextJob.id,
          nextJob.config
        );
      } else {
        // Fallback to API call
        const response = await fetch('/api/training', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(nextJob.config)
        });
        
        if (!response.ok) {
          throw new Error(`Failed to start training: ${response.statusText}`);
        }
      }

      // Remove from queue
      this.queue = this.queue.filter(j => j.id !== nextJob.id);
    } catch (error) {
      console.error(`[TrainingQueue] Failed to start job ${nextJob.id}:`, error);
      nextJob.status = 'failed';
      nextJob.error = error.message;
      
      // Remove failed job from queue
      this.queue = this.queue.filter(j => j.id !== nextJob.id);
    } finally {
      this.activeTraining = null;
      
      // Try to process next job
      await this.processQueue();
    }
  }

  /**
   * Mark training as completed
   * @param {string} jobId - Job ID
   */
  onTrainingComplete(jobId) {
    this.activeTraining = null;
    this.processQueue();
  }

  /**
   * Mark training as failed
   * @param {string} jobId - Job ID
   */
  onTrainingFailed(jobId) {
    this.activeTraining = null;
    this.processQueue();
  }

  /**
   * Get queue status
   * @returns {Object} Queue status information
   */
  getQueueStatus() {
    return {
      queueLength: this.queue.length,
      activeTraining: this.activeTraining ? {
        id: this.activeTraining.id,
        priority: this.activeTraining.priority,
        queuedAt: this.activeTraining.queuedAt
      } : null,
      queuedJobs: this.queue.map(job => ({
        id: job.id,
        priority: job.priority,
        queuedAt: job.queuedAt,
        status: job.status
      }))
    };
  }

  /**
   * Get queue position for a job
   * @param {string} jobId - Job ID
   * @returns {number} Queue position (1-based, 0 if not found)
   */
  getQueuePosition(jobId) {
    const index = this.queue.findIndex(j => j.id === jobId);
    return index === -1 ? 0 : index + 1;
  }

  /**
   * Estimate wait time for a job
   * @param {string} jobId - Job ID
   * @returns {number} Estimated wait time in seconds
   */
  estimateWaitTime(jobId) {
    const position = this.getQueuePosition(jobId);
    if (position === 0) {
      return 0; // Job not in queue or already started
    }

    // Rough estimate: 30 minutes per training job
    const avgTrainingTimeSeconds = 30 * 60;
    return (position - 1) * avgTrainingTimeSeconds;
  }

  /**
   * Remove a job from the queue
   * @param {string} jobId - Job ID
   * @returns {boolean} Success
   */
  removeFromQueue(jobId) {
    const index = this.queue.findIndex(j => j.id === jobId);
    if (index === -1) {
      return false;
    }

    this.queue.splice(index, 1);
    return true;
  }

  /**
   * Update job priority
   * @param {string} jobId - Job ID
   * @param {string} newPriority - New priority level
   * @returns {boolean} Success
   */
  updatePriority(jobId, newPriority) {
    const job = this.queue.find(j => j.id === jobId);
    if (!job) {
      return false;
    }

    job.priority = newPriority;
    job.priorityValue = this.priorityLevels[newPriority] || 2;

    // Re-sort queue
    this.queue.sort((a, b) => {
      if (a.priorityValue !== b.priorityValue) {
        return b.priorityValue - a.priorityValue; // Higher priority first
      }
      return new Date(a.queuedAt) - new Date(b.queuedAt); // FIFO for same priority
    });

    return true;
  }

  /**
   * Clear the queue
   */
  clearQueue() {
    this.queue = [];
  }
}

// Export singleton instance
let queueInstance = null;

export function getTrainingQueue() {
  if (!queueInstance) {
    queueInstance = new TrainingQueue();
  }
  return queueInstance;
}

export default getTrainingQueue;








