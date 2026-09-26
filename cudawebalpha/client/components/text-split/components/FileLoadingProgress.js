'use client';

import { Box, Paper, Typography, keyframes } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import { useEffect, useState } from 'react';

import { handleLongFileName } from '@/lib/file/file-process';
import { useTranslation } from 'react-i18next';

// Use CSS variable so theme can override (--progress-pulse-color)
const pulse = keyframes`
  0% {
    box-shadow: 0 0 0 0 var(--progress-pulse-color);
  }
  70% {
    box-shadow: 0 0 0 15px var(--progress-pulse-color-end);
  }
  100% {
    box-shadow: 0 0 0 0 var(--progress-pulse-color-end);
  }
`;

const rotateAnimation = keyframes`
  0% { transform: rotate(0deg); }
  100% { transform: rotate(360deg); }
`;

const shimmer = keyframes`
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
`;

/**
 * 文件处理进度展示组件 - 美化版
 *
 * @param {Object} props
 * @param {Object} props.fileTask - 文件处理任务信息
 */
export default function FileLoadingProgress({ fileTask }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const [animationStep, setAnimationStep] = useState(0);

  const primaryMain = theme.palette.primary.main;
  const secondaryMain = theme.palette.secondary.main;
  const pulseColor = alpha(primaryMain, 0.2);
  const pulseColorEnd = alpha(primaryMain, 0);

  useEffect(() => {
    const interval = setInterval(() => {
      setAnimationStep(prev => (prev + 1) % 4);
    }, 600);
    return () => clearInterval(interval);
  }, []);

  if (!fileTask) {
    return null;
  }

  const pageProgress = (fileTask.current.processedPage / fileTask.current.totalPage) * 100;
  const filesProgress = (fileTask.processedFiles / fileTask.totalFiles) * 100;

  const getProgressIndicator = () => {
    const dots = '.';
    return dots.repeat(animationStep + 1);
  };

  return (
    <Paper
      elevation={0}
      sx={{
        '--progress-pulse-color': pulseColor,
        '--progress-pulse-color-end': pulseColorEnd,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: 'auto',
        minHeight: '25vh',
        width: '80%',
        maxWidth: '600px',
        margin: '0 auto',
        padding: 4,
        borderRadius: 2,
        position: 'relative',
        overflow: 'hidden',
        bgcolor: theme.palette.background.paper,
        border: `1px solid ${theme.palette.divider}`,
        animation: `${pulse} 2s infinite`
      }}
    >
      <Box
        sx={{
          position: 'absolute',
          top: '-50%',
          left: '-50%',
          width: '200%',
          height: '200%',
          background: `radial-gradient(circle, ${alpha(primaryMain, 0.06)} 0%, transparent 70%)`,
          animation: `${rotateAnimation} 15s linear infinite`,
          zIndex: 0
        }}
      />

      <Typography
        variant="h5"
        fontWeight="bold"
        sx={{
          mb: 3,
          position: 'relative',
          zIndex: 1,
          background: theme.palette.gradient?.primary ?? `linear-gradient(90deg, ${primaryMain} 0%, ${secondaryMain} 100%)`,
          backgroundClip: 'text',
          textFillColor: 'transparent',
          WebkitBackgroundClip: 'text',
          WebkitTextFillColor: 'transparent'
        }}
      >
        {t('textSplit.pdfProcessingLoading')}
        {getProgressIndicator()}
      </Typography>

      <Box sx={{ width: '90%', mt: 2, mb: 3, position: 'relative', zIndex: 1 }}>
        <ProgressSection
          theme={theme}
          label={t('textSplit.pdfPageProcessStatus', {
            fileName: handleLongFileName(fileTask.current.fileName),
            total: fileTask.current.totalPage,
            completed: fileTask.current.processedPage
          })}
          progress={pageProgress}
          color={primaryMain}
        />

        <ProgressSection
          theme={theme}
          label={t('textSplit.pdfProcessStatus', {
            total: fileTask.totalFiles,
            completed: fileTask.processedFiles
          })}
          progress={filesProgress}
          color={secondaryMain}
          mt={3}
        />
      </Box>
    </Paper>
  );
}

/**
 * 进度条区域组件
 */
function ProgressSection({ theme, label, progress, color, mt = 0 }) {
  const trackBg = theme.palette.mode === 'dark'
    ? theme.palette.background.subtle ?? alpha(theme.palette.common.white, 0.08)
    : alpha(theme.palette.common.black, 0.06);

  return (
    <Box sx={{ mt }}>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          mb: 1,
          alignItems: 'center'
        }}
      >
        <Typography
          variant="body2"
          fontWeight="medium"
          sx={{
            color: 'text.primary',
            fontSize: '0.9rem'
          }}
        >
          {label}
        </Typography>
        <Typography
          variant="h6"
          fontWeight="bold"
          sx={{
            color,
            fontSize: '1.1rem'
          }}
        >
          {Math.round(progress)}%
        </Typography>
      </Box>

      <Box
        sx={{
          height: 10,
          borderRadius: 5,
          bgcolor: trackBg,
          position: 'relative',
          overflow: 'hidden',
          border: theme.palette.mode === 'dark' ? 'none' : '1px solid',
          borderColor: 'divider'
        }}
      >
        <Box
          sx={{
            position: 'absolute',
            top: 0,
            left: 0,
            height: '100%',
            width: `${progress}%`,
            borderRadius: 5,
            background: `linear-gradient(90deg, ${color} 0%, ${alpha(color, 0.85)} 100%)`,
            transition: 'width 0.5s ease',
            backgroundSize: '200% 100%',
            animation: `${shimmer} 2s infinite linear`
          }}
        />
      </Box>
    </Box>
  );
}
