'use client';

import { useMemo } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts';
import { Box, Paper, Typography, useTheme } from '@mui/material';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import RemoveIcon from '@mui/icons-material/Remove';

/**
 * Training Metrics Chart Component
 * Displays loss curves and other training metrics over time
 */
export default function TrainingMetricsChart({ 
  data = [], 
  height = 300,
  showValidation = true,
  compact = false 
}) {
  const theme = useTheme();

  // Format data for chart
  const chartData = useMemo(() => {
    if (!data || data.length === 0) return [];
    
    return data.map((point, index) => ({
      ...point,
      // Use step as primary x-axis, fallback to epoch, then index
      xValue: point.step ?? (point.epoch !== null ? point.epoch : index),
      displayLabel: point.step !== null 
        ? `Step ${point.step}` 
        : point.epoch !== null 
          ? `Epoch ${point.epoch}` 
          : `Point ${index + 1}`
    }));
  }, [data]);

  // Calculate trend
  const trend = useMemo(() => {
    if (chartData.length < 2) return null;
    
    const losses = chartData
      .map(d => d.loss)
      .filter(l => l !== null && l !== undefined);
    
    if (losses.length < 2) return null;
    
    const firstQuarter = losses.slice(0, Math.ceil(losses.length * 0.25));
    const lastQuarter = losses.slice(-Math.ceil(losses.length * 0.25));
    const firstAvg = firstQuarter.reduce((a, b) => a + b, 0) / firstQuarter.length;
    const lastAvg = lastQuarter.reduce((a, b) => a + b, 0) / lastQuarter.length;
    const change = ((lastAvg - firstAvg) / firstAvg) * 100;
    
    if (change < -5) return 'decreasing';
    if (change > 5) return 'increasing';
    return 'stable';
  }, [chartData]);

  // Custom tooltip
  const CustomTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <Paper sx={{ p: 1.5, boxShadow: 3 }}>
          <Typography variant="caption" sx={{ fontWeight: 600, display: 'block', mb: 0.5 }}>
            {data.displayLabel}
          </Typography>
          {data.epoch !== null && (
            <Typography variant="caption" sx={{ display: 'block' }}>
              Epoch: {data.epoch}
            </Typography>
          )}
          {data.step !== null && (
            <Typography variant="caption" sx={{ display: 'block' }}>
              Step: {data.step}
            </Typography>
          )}
          {data.loss !== null && (
            <Typography variant="caption" sx={{ display: 'block', color: theme.palette.primary.main }}>
              Loss: {typeof data.loss === 'number' ? data.loss.toFixed(4) : data.loss}
            </Typography>
          )}
          {showValidation && data.validationLoss !== null && (
            <Typography variant="caption" sx={{ display: 'block', color: theme.palette.secondary.main }}>
              Val Loss: {typeof data.validationLoss === 'number' ? data.validationLoss.toFixed(4) : data.validationLoss}
            </Typography>
          )}
        </Paper>
      );
    }
    return null;
  };

  if (chartData.length === 0) {
    return (
      <Box 
        sx={{ 
          height, 
          display: 'flex', 
          alignItems: 'center', 
          justifyContent: 'center',
          border: `1px solid ${theme.palette.divider}`,
          borderRadius: 1,
          bgcolor: theme.palette.background.paper
        }}
      >
        <Typography variant="body2" color="text.secondary">
          No metrics data available yet
        </Typography>
      </Box>
    );
  }

  return (
    <Box>
      {!compact && trend && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <Typography variant="caption" color="text.secondary">
            Loss Trend:
          </Typography>
          {trend === 'decreasing' && (
            <>
              <TrendingDownIcon sx={{ fontSize: 16, color: theme.palette.success.main }} />
              <Typography variant="caption" sx={{ color: theme.palette.success.main }}>
                Decreasing
              </Typography>
            </>
          )}
          {trend === 'increasing' && (
            <>
              <TrendingUpIcon sx={{ fontSize: 16, color: theme.palette.error.main }} />
              <Typography variant="caption" sx={{ color: theme.palette.error.main }}>
                Increasing
              </Typography>
            </>
          )}
          {trend === 'stable' && (
            <>
              <RemoveIcon sx={{ fontSize: 16, color: theme.palette.text.secondary }} />
              <Typography variant="caption" color="text.secondary">
                Stable
              </Typography>
            </>
          )}
        </Box>
      )}
      <ResponsiveContainer width="100%" height={height}>
        <LineChart
          data={chartData}
          margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
          <XAxis 
            dataKey="xValue"
            stroke={theme.palette.text.secondary}
            tick={{ fill: theme.palette.text.secondary, fontSize: 12 }}
            label={!compact ? { value: 'Step', position: 'insideBottom', offset: -5, style: { fill: theme.palette.text.secondary } } : null}
          />
          <YAxis 
            stroke={theme.palette.text.secondary}
            tick={{ fill: theme.palette.text.secondary, fontSize: 12 }}
            label={!compact ? { value: 'Loss', angle: -90, position: 'insideLeft', style: { fill: theme.palette.text.secondary } } : null}
          />
          <Tooltip content={<CustomTooltip />} />
          {!compact && <Legend />}
          <Line
            type="monotone"
            dataKey="loss"
            stroke={theme.palette.primary.main}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4 }}
            name="Training Loss"
          />
          {showValidation && (
            <Line
              type="monotone"
              dataKey="validationLoss"
              stroke={theme.palette.secondary.main}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4 }}
              name="Validation Loss"
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </Box>
  );
}










