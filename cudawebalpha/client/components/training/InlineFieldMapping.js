'use client';

/**
 * Simplified inline field mapping component
 * Can be used directly in the training page without a dialog
 */

import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography
} from '@mui/material';

import FieldMappingStep from '../datasets/import/FieldMappingStep';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Inline field mapping for a single file
 * Shows a button that opens FieldMappingStep in a dialog
 */
export default function InlineFieldMapping({ file, filePreview, onMappingComplete, onError }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [mapping, setMapping] = useState(null);

  const handleMappingComplete = (newMapping) => {
    setMapping(newMapping);
    setOpen(false);
    if (onMappingComplete) {
      onMappingComplete(newMapping);
    }
  };

  return (
    <Box>
      <Button
        size="small"
        variant={mapping ? 'outlined' : 'contained'}
        color={mapping ? 'success' : 'primary'}
        onClick={() => setOpen(true)}
      >
        {mapping ? t('training.mapping.mapped', 'Mapped') : t('training.mapping.mapFields', 'Map Fields')}
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          {t('training.mapping.mapFieldsFor', 'Map Fields for')}: {file.name || file.path?.split(/[/\\]/).pop()}
        </DialogTitle>
        <DialogContent>
          {filePreview && filePreview.length > 0 ? (
            <FieldMappingStep
              previewData={filePreview}
              onMappingComplete={handleMappingComplete}
              onError={onError}
            />
          ) : (
            <Typography color="text.secondary">
              {t('training.mapping.loadPreviewFirst', 'Please load file preview first')}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>
            {t('common.cancel', 'Cancel')}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}








