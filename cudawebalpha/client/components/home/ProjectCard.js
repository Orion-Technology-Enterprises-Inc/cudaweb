'use client';

import {
  Card,
  Box,
  CardActionArea,
  CardContent,
  Typography,
  Chip,
  IconButton,
  Tooltip,
  useTheme,
  alpha,
  Stack
} from '@mui/material';
import Link from 'next/link';
import DataObjectIcon from '@mui/icons-material/DataObject';
import DeleteIcon from '@mui/icons-material/Delete';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import VisibilityIcon from '@mui/icons-material/Visibility';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { motion } from 'framer-motion';
import { toast } from 'sonner';

export default function ProjectCard({ project, onDeleteClick }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [processingId, setProcessingId] = useState(false);
  const [hovered, setHovered] = useState(false);

  const handleOpenDirectory = async event => {
    event.stopPropagation();
    event.preventDefault();

    if (processingId) return;

    try {
      setProcessingId(true);
      const response = await fetch('/api/projects/open-directory', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ projectId: project.id })
      });

      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error || t('migration.openDirectoryFailed'));
      }
    } catch (error) {
      console.error('打开目录错误:', error);
      toast.error(error.message);
    } finally {
      setProcessingId(false);
    }
  };

  const handleDeleteClick = event => {
    event.stopPropagation();
    event.preventDefault();
    onDeleteClick(event, project);
  };

  return (
    <Card
      component={motion.div}
      whileHover={{ y: -4 }}
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 1, // 8px - matches dashboard cards
        transition: 'all 0.2s ease',
        position: 'relative',
        overflow: 'hidden',
        boxShadow: 'none', // matches dashboard cards
        '&:hover': {
          boxShadow: 'none', // matches dashboard cards
          bgcolor: theme.palette.mode === 'dark'
            ? 'rgba(255, 255, 255, 0.02)'
            : 'rgba(0, 0, 0, 0.01)'
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <Link href={`/projects/${project.id}`} passHref style={{ textDecoration: 'none', color: 'inherit', flex: 1, display: 'flex', flexDirection: 'column' }}>
        <CardActionArea component="div" sx={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
          <CardContent sx={{ flex: 1, display: 'flex', flexDirection: 'column', p: 2.5 }}>
            {/* Header */}
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography 
                  variant="h6" 
                  component="div" 
                  fontWeight={600}
                  sx={{ 
                    mb: 1,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    fontSize: '1.125rem',
                    lineHeight: 1.4
                  }}
                >
                  {project.name}
                </Typography>
                {project.description && (
                  <Typography 
                    variant="body2" 
                    color="text.secondary"
                    sx={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      lineHeight: 1.5,
                      minHeight: 40,
                      fontSize: '0.875rem'
                    }}
                  >
                    {project.description}
                  </Typography>
                )}
              </Box>
            </Box>

            {/* Stats Chips */}
            <Stack direction="row" spacing={1} sx={{ mb: 2, flexWrap: 'wrap', gap: 1 }}>
              <Chip
                size="small"
                icon={<DataObjectIcon sx={{ fontSize: 14 }} />}
                label={`${project._count?.Questions || 0} ${t('projects.questions')}`}
                color="primary"
                variant="outlined"
                sx={{ 
                  fontWeight: 600,
                  borderRadius: 1, // 8px - matches theme
                  fontSize: '0.75rem',
                  height: 24,
                  borderColor: alpha(theme.palette.primary.main, 0.3),
                  bgcolor: theme.palette.mode === 'dark'
                    ? alpha(theme.palette.primary.main, 0.1)
                    : alpha(theme.palette.primary.main, 0.05),
                  '& .MuiChip-icon': {
                    color: 'primary.main',
                    marginLeft: '6px'
                  },
                  '&:hover': {
                    borderColor: theme.palette.primary.main,
                    bgcolor: theme.palette.mode === 'dark'
                      ? alpha(theme.palette.primary.main, 0.15)
                      : alpha(theme.palette.primary.main, 0.08)
                  }
                }}
              />
              <Chip
                size="small"
                icon={<DataObjectIcon sx={{ fontSize: 14 }} />}
                label={`${project._count?.Datasets || 0} ${t('projects.datasets')}`}
                color="secondary"
                variant="outlined"
                sx={{ 
                  fontWeight: 600,
                  borderRadius: 1, // 8px - matches theme
                  fontSize: '0.75rem',
                  height: 24,
                  borderColor: alpha(theme.palette.secondary.main, 0.3),
                  bgcolor: theme.palette.mode === 'dark'
                    ? alpha(theme.palette.secondary.main, 0.1)
                    : alpha(theme.palette.secondary.main, 0.05),
                  '& .MuiChip-icon': {
                    color: 'secondary.main',
                    marginLeft: '6px'
                  },
                  '&:hover': {
                    borderColor: theme.palette.secondary.main,
                    bgcolor: theme.palette.mode === 'dark'
                      ? alpha(theme.palette.secondary.main, 0.15)
                      : alpha(theme.palette.secondary.main, 0.08)
                  }
                }}
              />
            </Stack>

            {/* Footer */}
            <Box sx={{ 
              mt: 'auto', 
              display: 'flex', 
              justifyContent: 'space-between', 
              alignItems: 'center', 
              pt: 2, 
              borderTop: `1px solid ${alpha(theme.palette.divider, 0.3)}` 
            }}>
              <Typography 
                variant="caption" 
                color="text.secondary" 
                sx={{ 
                  fontSize: '0.75rem',
                  fontWeight: 500
                }}
              >
                {new Date(project.updateAt).toLocaleDateString('en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric'
                })}
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
                <Tooltip title={t('projects.viewDetails')} arrow>
                  <IconButton 
                    size="small" 
                    color="primary"
                    sx={{ 
                      borderRadius: 1, // 8px
                      width: 32,
                      height: 32,
                      '&:hover': {
                        bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.2 : 0.1)
                      }
                    }}
                  >
                    <VisibilityIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={t('projects.openDirectory')} arrow>
                  <IconButton
                    size="small"
                    color="primary"
                    onClick={handleOpenDirectory}
                    disabled={processingId}
                    sx={{ 
                      borderRadius: 1, // 8px
                      width: 32,
                      height: 32,
                      '&:hover': {
                        bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.2 : 0.1)
                      },
                      '&:disabled': {
                        opacity: 0.5
                      }
                    }}
                  >
                    <FolderOpenIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={t('common.delete')} arrow>
                  <IconButton 
                    size="small" 
                    color="error"
                    onClick={handleDeleteClick}
                    sx={{ 
                      borderRadius: 1, // 8px
                      width: 32,
                      height: 32,
                      '&:hover': {
                        bgcolor: alpha(theme.palette.error.main, theme.palette.mode === 'dark' ? 0.2 : 0.1)
                      }
                    }}
                  >
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Box>
            </Box>
          </CardContent>
        </CardActionArea>
      </Link>
    </Card>
  );
}
