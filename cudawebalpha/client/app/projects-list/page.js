'use client';

import { Box, Button, Chip, Container, IconButton, InputAdornment, Paper, Stack, TextField, Typography, alpha, useTheme } from '@mui/material';
import { useEffect, useState } from 'react';

import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import ClearIcon from '@mui/icons-material/Clear';
import CreateProjectDialog from '@/components/home/CreateProjectDialog';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import MigrationDialog from '@/components/home/MigrationDialog';
import ProjectList from '@/components/home/ProjectList';
import SearchIcon from '@mui/icons-material/Search';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';

export default function ProjectsListPage() {
  const { t } = useTranslation();
  const theme = useTheme();
  const [projects, setProjects] = useState([]);
  const [filteredProjects, setFilteredProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [unmigratedProjects, setUnmigratedProjects] = useState([]);
  const [migrationDialogOpen, setMigrationDialogOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    async function fetchProjects() {
      try {
        setLoading(true);
        const response = await fetch(`/api/projects`);

        if (!response.ok) {
          throw new Error(t('projects.fetchFailed'));
        }

        const data = await response.json();
        setProjects(data);
        setFilteredProjects(data);
        await checkUnmigratedProjects();
      } catch (error) {
        console.error(t('projects.fetchError'), String(error));
        setError(String(error));
      } finally {
        setLoading(false);
      }
    }

    async function checkUnmigratedProjects() {
      try {
        const response = await fetch('/api/projects/unmigrated');

        if (!response.ok) {
          console.error('检查未迁移项目失败');
          return;
        }

        const { success, data } = await response.json();

        if (success && Array.isArray(data) && data.length > 0) {
          setUnmigratedProjects(data);
          setMigrationDialogOpen(true);
        }
      } catch (error) {
        console.error('检查未迁移项目出错', error);
      }
    }

    fetchProjects();
  }, []);

  // Filter projects based on search term
  useEffect(() => {
    if (!searchTerm.trim()) {
      setFilteredProjects(projects);
      return;
    }

    const filtered = projects.filter(project =>
      project.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (project.description && project.description.toLowerCase().includes(searchTerm.toLowerCase()))
    );
    setFilteredProjects(filtered);
  }, [searchTerm, projects]);

  const handleSearchClear = () => {
    setSearchTerm('');
  };

  const totalQuestions = projects.reduce((sum, p) => sum + (p._count?.Questions || 0), 0);
  const totalDatasets = projects.reduce((sum, p) => sum + (p._count?.Datasets || 0), 0);

  return (
    <>
      <Container maxWidth="xl" sx={{ py: 4 }}>
        {/* Header Section */}
        <Box sx={{ mb: 4 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 3, flexWrap: 'wrap', gap: 2 }}>
            <Box>
              <Typography variant="h4" fontWeight={700} sx={{ mb: 1 }}>
                {t('projects.title', 'Projects')}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {t('projects.subtitle', 'Manage and organize your datasets')}
              </Typography>
            </Box>
            <Button
              variant="contained"
              startIcon={<AddCircleOutlineIcon />}
              onClick={() => setCreateDialogOpen(true)}
              sx={{
                borderRadius: 1,
                textTransform: 'none',
                px: 3,
                py: 1.5,
                fontWeight: 600,
                boxShadow: theme.palette.mode === 'dark' 
                  ? '0 4px 12px rgba(139, 92, 246, 0.3)'
                  : '0 4px 12px rgba(139, 92, 246, 0.2)',
                '&:hover': {
                  boxShadow: theme.palette.mode === 'dark' 
                    ? '0 6px 16px rgba(139, 92, 246, 0.4)'
                    : '0 6px 16px rgba(139, 92, 246, 0.3)',
                  transform: 'translateY(-2px)'
                },
                transition: 'all 0.2s ease'
              }}
            >
              {t('projects.create', 'New Project')}
            </Button>
          </Box>

          {/* Stats and Search */}
          <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center', mb: 3 }}>
            <Stack direction="row" spacing={2}>
              <Chip
                label={`${projects.length} ${t('projects.projects', 'Projects')}`}
                color="primary"
                variant="outlined"
                sx={{ fontWeight: 600 }}
              />
              <Chip
                label={`${totalQuestions} ${t('projects.questions', 'Questions')}`}
                color="secondary"
                variant="outlined"
                sx={{ fontWeight: 600 }}
              />
              <Chip
                label={`${totalDatasets} ${t('projects.datasets', 'Datasets')}`}
                color="success"
                variant="outlined"
                sx={{ fontWeight: 600 }}
              />
            </Stack>
            <Box sx={{ flex: 1, minWidth: 300, maxWidth: 500 }}>
              <TextField
                fullWidth
                size="small"
                placeholder={t('projects.searchPlaceholder', 'Search projects...')}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                InputProps={{
                  startAdornment: (
                    <InputAdornment position="start">
                      <SearchIcon fontSize="small" color="action" />
                    </InputAdornment>
                  ),
                  endAdornment: searchTerm && (
                    <InputAdornment position="end">
                      <IconButton size="small" onClick={handleSearchClear} edge="end">
                        <ClearIcon fontSize="small" />
                      </IconButton>
                    </InputAdornment>
                  )
                }}
                sx={{
                  '& .MuiOutlinedInput-root': {
                    borderRadius: 1,
                    bgcolor: theme.palette.mode === 'dark' 
                      ? alpha(theme.palette.background.paper, 0.5)
                      : alpha(theme.palette.background.paper, 0.8),
                    '&:hover': {
                      bgcolor: theme.palette.mode === 'dark' 
                        ? alpha(theme.palette.background.paper, 0.7)
                        : alpha(theme.palette.background.paper, 0.9)
                    },
                    '&.Mui-focused': {
                      bgcolor: theme.palette.mode === 'dark' 
                        ? alpha(theme.palette.background.paper, 0.8)
                        : theme.palette.background.paper
                    }
                  }
                }}
              />
            </Box>
          </Box>
        </Box>

        {/* Content Section */}
        {loading && (
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              minHeight: 400,
              flexDirection: 'column',
              gap: 2
            }}
          >
            <Box
              sx={{
                width: 48,
                height: 48,
                border: `3px solid ${alpha(theme.palette.primary.main, 0.2)}`,
                borderTopColor: theme.palette.primary.main,
                borderRadius: '50%',
                animation: 'spin 1s linear infinite',
                '@keyframes spin': {
                  '0%': { transform: 'rotate(0deg)' },
                  '100%': { transform: 'rotate(360deg)' }
                }
              }}
            />
            <Typography variant="body2" color="text.secondary">
              {t('projects.loading')}
            </Typography>
          </Box>
        )}

        {error && !loading && (
          <Paper
            component={motion.div}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.3 }}
            sx={{
              p: 4,
              textAlign: 'center',
              bgcolor: theme.palette.mode === 'dark' 
                ? alpha(theme.palette.error.main, 0.1)
                : alpha(theme.palette.error.main, 0.05),
              border: `1px solid ${alpha(theme.palette.error.main, 0.2)}`,
              borderRadius: 1
            }}
          >
            <ErrorOutlineIcon sx={{ fontSize: 48, color: 'error.main', mb: 2 }} />
            <Typography variant="h6" color="error" gutterBottom>
              {t('projects.fetchFailed')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {error}
            </Typography>
          </Paper>
        )}

        {!loading && !error && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
          >
            <ProjectList 
              projects={filteredProjects} 
              onCreateProject={() => setCreateDialogOpen(true)}
              searchTerm={searchTerm}
            />
          </motion.div>
        )}
      </Container>

      <CreateProjectDialog open={createDialogOpen} onClose={() => setCreateDialogOpen(false)} />

      <MigrationDialog
        open={migrationDialogOpen}
        onClose={() => setMigrationDialogOpen(false)}
        projectIds={unmigratedProjects}
      />
    </>
  );
}
