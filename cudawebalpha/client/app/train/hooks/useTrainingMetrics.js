import { useState, useEffect, useCallback, useRef } from 'react';

/**
 * Hook for managing training metrics history
 * Stores loss values, steps, epochs over time for charting
 */
export function useTrainingMetrics(taskId) {
  const [metrics, setMetrics] = useState([]);
  const [isActive, setIsActive] = useState(false);
  const metricsRef = useRef([]);
  const lastUpdateTimeRef = useRef(null);

  // Load persisted metrics from database and localStorage on mount
  useEffect(() => {
    if (!taskId) return;

    // Load from database (source of truth)
    const loadFromDatabase = async () => {
      try {
        const response = await fetch(`/api/training?taskId=${taskId}`);
        if (response.ok) {
          const data = await response.json();
          if (data.tasks && data.tasks.length > 0) {
            const task = data.tasks[0];
            if (task.detail) {
              let detail = {};
              try {
                detail = typeof task.detail === 'string' ? JSON.parse(task.detail) : task.detail;
              } catch (e) {
                console.warn('Failed to parse task detail:', e);
              }
              
              if (detail.metricsHistory && Array.isArray(detail.metricsHistory)) {
                // Merge with localStorage cache (database takes precedence)
                const dbMetrics = detail.metricsHistory;
                const cachedMetrics = (() => {
                  try {
                    const stored = localStorage.getItem(`training-metrics-${taskId}`);
                    return stored ? JSON.parse(stored) : [];
                  } catch {
                    return [];
                  }
                })();
                
                // Merge: use database metrics, but keep any newer cached metrics that aren't in DB yet
                const dbTimestamps = new Set(dbMetrics.map(m => m.timestamp));
                const newCachedMetrics = cachedMetrics.filter(m => 
                  m.timestamp && !dbTimestamps.has(m.timestamp)
                );
                
                const mergedMetrics = [...dbMetrics, ...newCachedMetrics].sort((a, b) => 
                  (a.timestamp || 0) - (b.timestamp || 0)
                );
                
                metricsRef.current = mergedMetrics;
                setMetrics(mergedMetrics);
                
                // Update localStorage cache
                try {
                  localStorage.setItem(`training-metrics-${taskId}`, JSON.stringify(mergedMetrics));
                } catch (e) {
                  console.warn('Failed to update localStorage cache:', e);
                }
                
                return;
              }
            }
          }
        }
      } catch (error) {
        console.warn('Failed to load metrics from database:', error);
      }
      
      // Fallback to localStorage if database load fails
      try {
        const stored = localStorage.getItem(`training-metrics-${taskId}`);
        if (stored) {
          const parsed = JSON.parse(stored);
          metricsRef.current = parsed;
          setMetrics(parsed);
        }
      } catch (error) {
        console.warn('Failed to load persisted metrics from localStorage:', error);
      }
    };

    loadFromDatabase();
  }, [taskId]);

  // Persist metrics to localStorage
  const persistMetrics = useCallback(() => {
    if (!taskId) return;
    try {
      localStorage.setItem(`training-metrics-${taskId}`, JSON.stringify(metricsRef.current));
    } catch (error) {
      console.warn('Failed to persist metrics:', error);
    }
  }, [taskId]);

  // Add a new metric point
  const addMetric = useCallback((metricData) => {
    if (!taskId) return;

    const timestamp = Date.now();
    const metric = {
      timestamp,
      epoch: metricData.epoch ?? null,
      step: metricData.step ?? null,
      loss: metricData.loss ?? null,
      validationLoss: metricData.validationLoss ?? null,
      learningRate: metricData.learningRate ?? null,
      metrics: metricData.metrics ?? {},
      ...metricData
    };

    metricsRef.current = [...metricsRef.current, metric];
    setMetrics(metricsRef.current);
    lastUpdateTimeRef.current = timestamp;
    persistMetrics();
  }, [taskId, persistMetrics]);

  // Update the latest metric
  const updateLatestMetric = useCallback((updates) => {
    if (!taskId || metricsRef.current.length === 0) return;

    const updated = [...metricsRef.current];
    const lastIndex = updated.length - 1;
    updated[lastIndex] = { ...updated[lastIndex], ...updates };
    
    metricsRef.current = updated;
    setMetrics(updated);
    persistMetrics();
  }, [taskId, persistMetrics]);

  // Clear metrics (when training completes or is cancelled)
  const clearMetrics = useCallback(() => {
    metricsRef.current = [];
    setMetrics([]);
    setIsActive(false);
    if (taskId) {
      try {
        localStorage.removeItem(`training-metrics-${taskId}`);
      } catch (error) {
        console.warn('Failed to clear persisted metrics:', error);
      }
    }
  }, [taskId]);

  // Set active state
  const setActive = useCallback((active) => {
    setIsActive(active);
  }, []);

  // Get latest metric
  const getLatestMetric = useCallback(() => {
    return metricsRef.current.length > 0 
      ? metricsRef.current[metricsRef.current.length - 1]
      : null;
  }, []);

  // Get metrics for charting (formatted for recharts)
  const getChartData = useCallback(() => {
    return metricsRef.current.map((m, index) => ({
      index,
      epoch: m.epoch,
      step: m.step,
      loss: m.loss,
      validationLoss: m.validationLoss,
      learningRate: m.learningRate,
      timestamp: m.timestamp,
      // For x-axis, use step if available, otherwise epoch, otherwise index
      x: m.step ?? (m.epoch !== null ? m.epoch * 1000 : index)
    }));
  }, []);

  // Calculate derived metrics
  const getDerivedMetrics = useCallback(() => {
    if (metricsRef.current.length === 0) {
      return {
        averageLoss: null,
        minLoss: null,
        maxLoss: null,
        lossTrend: null, // 'decreasing', 'increasing', 'stable'
        totalSteps: 0,
        totalEpochs: 0
      };
    }

    const losses = metricsRef.current
      .map(m => m.loss)
      .filter(l => l !== null && l !== undefined);

    if (losses.length === 0) {
      return {
        averageLoss: null,
        minLoss: null,
        maxLoss: null,
        lossTrend: null,
        totalSteps: metricsRef.current.length,
        totalEpochs: Math.max(...metricsRef.current.map(m => m.epoch ?? 0))
      };
    }

    const averageLoss = losses.reduce((a, b) => a + b, 0) / losses.length;
    const minLoss = Math.min(...losses);
    const maxLoss = Math.max(...losses);

    // Calculate trend (compare first 25% to last 25%)
    let lossTrend = 'stable';
    if (losses.length >= 4) {
      const firstQuarter = losses.slice(0, Math.ceil(losses.length * 0.25));
      const lastQuarter = losses.slice(-Math.ceil(losses.length * 0.25));
      const firstAvg = firstQuarter.reduce((a, b) => a + b, 0) / firstQuarter.length;
      const lastAvg = lastQuarter.reduce((a, b) => a + b, 0) / lastQuarter.length;
      const change = ((lastAvg - firstAvg) / firstAvg) * 100;
      
      if (change < -5) lossTrend = 'decreasing';
      else if (change > 5) lossTrend = 'increasing';
    }

    const maxEpoch = Math.max(...metricsRef.current.map(m => m.epoch ?? 0));
    const maxStep = Math.max(...metricsRef.current.map(m => m.step ?? 0));

    return {
      averageLoss,
      minLoss,
      maxLoss,
      lossTrend,
      totalSteps: maxStep,
      totalEpochs: maxEpoch
    };
  }, []);

  return {
    metrics,
    isActive,
    addMetric,
    updateLatestMetric,
    clearMetrics,
    setActive,
    getLatestMetric,
    getChartData,
    getDerivedMetrics
  };
}



