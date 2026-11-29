'use client';

import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Grid,
  Paper,
  Typography,
  alpha,
  useTheme
} from '@mui/material';

import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import FolderOpenIcon from '@mui/icons-material/FolderOpen';
import ProjectCard from './ProjectCard';
import { motion } from 'framer-motion';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

export default function ProjectList({ projects, onCreateProject, searchTerm = '' }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState(null);
  const [loading, setLoading] = useState(false);

  const handleOpenDeleteDialog = (event, project) => {
    setProjectToDelete(project);
    setDeleteDialogOpen(true);
  };

  const handleCloseDeleteDialog = () => {
    setDeleteDialogOpen(false);
    setProjectToDelete(null);
  };

  const handleDeleteProject = async () => {
    if (!projectToDelete) return;

    try {
      setLoading(true);
      const response = await fetch(`/api/projects/${projectToDelete.id}`, {
        method: 'DELETE'
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || t('projects.deleteFailed'));
      }

      window.location.reload();
    } catch (error) {
      console.error('删除项目失败:', error);
      toast.error(error.message || t('projects.deleteFailed'));
    } finally {
      setLoading(false);
      handleCloseDeleteDialog();
    }
  };

  if (projects.length === 0) {
    return (
      <Paper
        component={motion.div}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        sx={{
          p: 6,
          textAlign: 'center',
          borderRadius: 1,
          bgcolor: theme.palette.mode === 'dark' 
            ? alpha(theme.palette.background.paper, 0.5)
            : alpha(theme.palette.background.paper, 0.8),
          border: `1px dashed ${theme.palette.divider}`
        }}
      >
        <FolderOpenIcon 
          sx={{ 
            fontSize: 64, 
            color: 'text.secondary', 
            mb: 2,
            opacity: 0.5
          }} 
        />
        <Typography variant="h5" fontWeight={600} gutterBottom>
          {searchTerm 
            ? t('projects.noSearchResults', 'No projects found')
            : t('projects.noProjects', 'No projects yet')
          }
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 3, maxWidth: 400, mx: 'auto' }}>
          {searchTerm
            ? t('projects.noSearchResultsDesc', 'Try adjusting your search terms')
            : t('projects.noProjectsDesc', 'Create your first project to get started with dataset management')
          }
        </Typography>
        {!searchTerm && (
          <Button
            variant="contained"
            size="large"
            onClick={onCreateProject}
            startIcon={<AddCircleOutlineIcon />}
            sx={{
              borderRadius: 1,
              textTransform: 'none',
              px: 4,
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
            {t('projects.createFirst', 'Create Your First Project')}
          </Button>
        )}
      </Paper>
    );
  }

  return (
    <>
      <Grid container spacing={3}>
        {projects.map((project, index) => (
          <Grid item xs={12} sm={6} lg={4} key={project.id}>
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3, delay: index * 0.05 }}
            >
              <ProjectCard project={project} onDeleteClick={handleOpenDeleteDialog} />
            </motion.div>
          </Grid>
        ))}
      </Grid>

      <Dialog
        open={deleteDialogOpen}
        onClose={handleCloseDeleteDialog}
        aria-labelledby="delete-dialog-title"
        aria-describedby="delete-dialog-description"
        PaperProps={{
          sx: {
            borderRadius: 1
          }
        }}
      >
        <DialogTitle id="delete-dialog-title" sx={{ fontWeight: 600 }}>
          {t('projects.deleteConfirmTitle')}
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="delete-dialog-description">
            {projectToDelete && (
              <>
                {t('projects.deleteConfirm')}
                <br />
                <Typography component="span" fontWeight="bold" sx={{ mt: 1, display: 'inline-block' }}>
                  {projectToDelete.name}
                </Typography>
              </>
            )}
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={handleCloseDeleteDialog} disabled={loading} sx={{ textTransform: 'none' }}>
            {t('common.cancel')}
          </Button>
          <Button 
            onClick={handleDeleteProject} 
            color="error" 
            variant="contained" 
            disabled={loading}
            sx={{ textTransform: 'none' }}
          >
            {loading ? t('common.deleting') : t('common.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
