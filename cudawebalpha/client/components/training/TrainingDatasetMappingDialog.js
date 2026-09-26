'use client';

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  Stepper,
  Step,
  StepLabel,
  Alert,
  CircularProgress,
  Chip,
  List,
  ListItem,
  ListItemText,
  Divider
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import FileUploadStep from '../datasets/import/FileUploadStep';
import FieldMappingStep from '../datasets/import/FieldMappingStep';

/**
 * Dialog for mapping fields in local dataset files before training
 * Reuses FieldMappingStep component from dataset import flow
 */
export default function TrainingDatasetMappingDialog({
  open,
  onClose,
  localFiles,
  onMappingComplete,
  onError
}) {
  const { t } = useTranslation();
  const [currentStep, setCurrentStep] = useState(0);
  const [fileData, setFileData] = useState({}); // { filePath: { data, preview, mapping } }
  const [currentFileIndex, setCurrentFileIndex] = useState(0);
  const [loadingFile, setLoadingFile] = useState(false);
  const [error, setError] = useState('');

  // Robust CSV parsing function (from FileUploadStep)
  const parseCSV = (text) => {
    const result = [];
    const lines = [];
    let currentLine = '';
    let inQuotes = false;

    // Parse character by character to handle quotes and newlines correctly
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      const nextChar = text[i + 1];

      if (char === '"') {
        if (inQuotes && nextChar === '"') {
          // Escaped quote
          currentLine += '"';
          i++; // Skip next quote
        } else {
          // Toggle quote state
          inQuotes = !inQuotes;
        }
      } else if (char === '\n' && !inQuotes) {
        // Line end (not inside quotes)
        if (currentLine.trim()) {
          lines.push(currentLine);
        }
        currentLine = '';
      } else {
        currentLine += char;
      }
    }

    // Add last line
    if (currentLine.trim()) {
      lines.push(currentLine);
    }

    if (lines.length < 2) {
      throw new Error('CSV file format is incorrect, needs at least header row and one data row');
    }

    // Parse header row
    const parseCSVLine = (line) => {
      const result = [];
      let current = '';
      let inQuotes = false;

      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        const nextChar = line[i + 1];

        if (char === '"') {
          if (inQuotes && nextChar === '"') {
            current += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (char === ',' && !inQuotes) {
          result.push(current.trim());
          current = '';
        } else {
          current += char;
        }
      }
      result.push(current.trim());
      return result;
    };

    const headers = parseCSVLine(lines[0]);

    // Parse data rows
    for (let i = 1; i < lines.length; i++) {
      const values = parseCSVLine(lines[i]);
      if (values.length > 0) {
        const obj = {};
        headers.forEach((header, index) => {
          obj[header] = values[index] || '';
        });
        result.push(obj);
      }
    }

    return result;
  };

  const steps = [
    t('training.mapping.loadFile', '加载文件'),
    t('training.mapping.mapFields', '映射字段'),
    t('training.mapping.review', '确认')
  ];

  // Reset when dialog opens/closes
  useEffect(() => {
    if (open) {
      setCurrentStep(0);
      setCurrentFileIndex(0);
      setFileData({});
      setError('');
    }
  }, [open]);

  // Load preview data for current file
  useEffect(() => {
    if (open && localFiles && localFiles.length > 0 && currentStep === 0) {
      loadFilePreview(currentFileIndex);
    }
  }, [open, localFiles, currentFileIndex, currentStep]);

  const loadFilePreview = async (fileIndex) => {
    if (!localFiles || fileIndex >= localFiles.length) return;

    const file = localFiles[fileIndex];
    const filePath = typeof file === 'string' ? file : file.path;

    // Skip if already loaded
    if (fileData[filePath]) {
      return;
    }

    setLoadingFile(true);
    setError('');

    try {
      // Read file content via Electron IPC
      // Use read-training-artifact handler (works the same way)
      let result;
      if (typeof window !== 'undefined' && window.electron?.training?.readTrainingArtifact) {
        result = await window.electron.training.readTrainingArtifact(filePath);
      } else if (typeof window !== 'undefined' && window.electron?.fs?.readDatasetFile) {
        // Try new handler if available
        result = await window.electron.fs.readDatasetFile(filePath);
      } else {
        throw new Error('File reading is only available in Electron desktop app. Please restart the app if you just updated it.');
      }
      
      if (!result || !result.success) {
        throw new Error(result?.error || 'Failed to read file');
      }
      
      const content = result.content;
        const extension = filePath.split('.').pop().toLowerCase();
        
        let data = [];
        let preview = [];

        if (extension === 'json') {
          const parsed = JSON.parse(content);
          data = Array.isArray(parsed) ? parsed : [parsed];
        } else if (extension === 'jsonl') {
          data = content
            .split('\n')
            .filter(line => line.trim())
            .map(line => JSON.parse(line));
        } else if (extension === 'csv') {
          // Robust CSV parsing (handles quoted fields, multi-line values, etc.)
          data = parseCSV(content);
          if (data.length === 0) {
            throw new Error('CSV file format is incorrect or has no data');
          }
        } else {
          throw new Error(`Unsupported file format: ${extension}`);
        }

        // Generate preview (first 3 items, truncated)
        preview = data.slice(0, 3).map(item => {
          const previewItem = {};
          Object.keys(item).forEach(key => {
            const value = String(item[key] || '');
            previewItem[key] = value.length > 100 ? value.substring(0, 100) + '...' : value;
          });
          return previewItem;
        });

        setFileData(prev => ({
          ...prev,
          [filePath]: {
            data,
            preview,
            mapping: null,
            loaded: true
          }
        }));
    } catch (err) {
      console.error('Failed to load file preview:', err);
      setError(`Failed to load file: ${err.message}`);
      setFileData(prev => ({
        ...prev,
        [filePath]: {
          error: err.message,
          loaded: false
        }
      }));
    } finally {
      setLoadingFile(false);
    }
  };

  const handleFileDataLoaded = (data, preview, source) => {
    const filePath = localFiles[currentFileIndex].path || localFiles[currentFileIndex];
    setFileData(prev => ({
      ...prev,
      [filePath]: {
        ...prev[filePath],
        data,
        preview,
        source
      }
    }));
    setCurrentStep(1); // Move to mapping step
  };

  const handleMappingComplete = (mapping) => {
    const filePath = localFiles[currentFileIndex].path || localFiles[currentFileIndex];
    setFileData(prev => ({
      ...prev,
      [filePath]: {
        ...prev[filePath],
        mapping
      }
    }));

    // If there are more files, move to next file
    if (currentFileIndex < localFiles.length - 1) {
      setCurrentFileIndex(prev => prev + 1);
      setCurrentStep(0); // Go back to file loading for next file
    } else {
      // All files mapped, move to review step
      setCurrentStep(2);
    }
  };

  const handleConfirm = () => {
    // Collect all mappings
    const mappings = {};
    localFiles.forEach(file => {
      const filePath = typeof file === 'string' ? file : file.path;
      if (fileData[filePath]?.mapping) {
        mappings[filePath] = fileData[filePath].mapping;
      }
    });

    // Check if all files have mappings
    const allMapped = localFiles.every(file => {
      const filePath = typeof file === 'string' ? file : file.path;
      return fileData[filePath]?.mapping;
    });

    if (!allMapped) {
      setError(t('training.mapping.allFilesRequired', 'Please map fields for all files'));
      return;
    }

    onMappingComplete(mappings);
    handleClose();
  };

  const handleClose = () => {
    setCurrentStep(0);
    setCurrentFileIndex(0);
    setFileData({});
    setError('');
    onClose();
  };

  const handleNextFile = () => {
    if (currentFileIndex < localFiles.length - 1) {
      setCurrentFileIndex(prev => prev + 1);
      setCurrentStep(0);
    }
  };

  const handlePreviousFile = () => {
    if (currentFileIndex > 0) {
      setCurrentFileIndex(prev => prev - 1);
      setCurrentStep(0);
    }
  };

  const renderStepContent = () => {
    if (!localFiles || localFiles.length === 0) {
      return <Alert severity="error">{t('training.mapping.noFiles', 'No files selected')}</Alert>;
    }

    const currentFile = localFiles[currentFileIndex];
    const filePath = typeof currentFile === 'string' ? currentFile : currentFile.path;
    const fileDataForCurrent = fileData[filePath];

    switch (currentStep) {
      case 0: // Load file
        if (loadingFile) {
          return (
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', p: 4 }}>
              <CircularProgress sx={{ mb: 2 }} />
              <Typography>{t('training.mapping.loadingFile', 'Loading file...')}</Typography>
            </Box>
          );
        }

        if (fileDataForCurrent?.error) {
          return (
            <Alert severity="error">
              {t('training.mapping.loadError', 'Failed to load file')}: {fileDataForCurrent.error}
            </Alert>
          );
        }

        if (fileDataForCurrent?.loaded) {
          // File already loaded, show preview and allow moving to mapping
          return (
            <Box>
              <Alert severity="success" sx={{ mb: 2 }}>
                {t('training.mapping.fileLoaded', 'File loaded successfully')}
              </Alert>
              <Button variant="contained" onClick={() => setCurrentStep(1)}>
                {t('training.mapping.proceedToMapping', 'Proceed to Field Mapping')}
              </Button>
            </Box>
          );
        }

        // For Electron, we can read files directly
        // For web, we'd need file upload
        return (
          <Box>
            <Typography variant="body1" gutterBottom>
              {t('training.mapping.currentFile', 'Current file')}: {filePath.split(/[/\\]/).pop()}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t('training.mapping.fileInfo', 'File {index} of {total}', {
                index: currentFileIndex + 1,
                total: localFiles.length
              })}
            </Typography>
            <Button variant="contained" onClick={() => loadFilePreview(currentFileIndex)}>
              {t('training.mapping.loadPreview', 'Load File Preview')}
            </Button>
          </Box>
        );

      case 1: // Map fields
        if (!fileDataForCurrent?.preview) {
          return (
            <Alert severity="warning">
              {t('training.mapping.noPreview', 'Please load file preview first')}
            </Alert>
          );
        }

        return (
          <Box>
            <Box sx={{ mb: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Typography variant="subtitle1">
                {t('training.mapping.mappingFile', 'Mapping fields for')}: {filePath.split(/[/\\]/).pop()}
              </Typography>
              <Chip
                label={t('training.mapping.fileProgress', 'File {current} of {total}', {
                  current: currentFileIndex + 1,
                  total: localFiles.length
                })}
                color="primary"
                variant="outlined"
              />
            </Box>
            <FieldMappingStep
              previewData={fileDataForCurrent.preview}
              onMappingComplete={handleMappingComplete}
              onError={setError}
            />
          </Box>
        );

      case 2: // Review
        return (
          <Box>
            <Typography variant="h6" gutterBottom>
              {t('training.mapping.reviewTitle', 'Review Field Mappings')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
              {t('training.mapping.reviewDescription', 'Review the field mappings for all files before starting training')}
            </Typography>

            <List>
              {localFiles.map((file, index) => {
                const filePath = typeof file === 'string' ? file : file.path;
                const data = fileData[filePath];
                const mapping = data?.mapping;

                return (
                  <Box key={index}>
                    <ListItem>
                      <ListItemText
                        primary={filePath.split(/[/\\]/).pop()}
                        secondary={
                          mapping ? (
                            <Box sx={{ mt: 1 }}>
                              <Typography variant="caption" display="block">
                                {t('training.mapping.question', 'Question')}: {Array.isArray(mapping.question) ? mapping.question.join(', ') : mapping.question}
                              </Typography>
                              <Typography variant="caption" display="block">
                                {t('training.mapping.answer', 'Answer')}: {mapping.answer}
                              </Typography>
                              {mapping.cot && (
                                <Typography variant="caption" display="block">
                                  {t('training.mapping.cot', 'CoT')}: {mapping.cot}
                                </Typography>
                              )}
                            </Box>
                          ) : (
                            t('training.mapping.notMapped', 'Not mapped')
                          )
                        }
                      />
                      {mapping ? (
                        <Chip label={t('training.mapping.mapped', 'Mapped')} color="success" size="small" />
                      ) : (
                        <Chip label={t('training.mapping.pending', 'Pending')} color="warning" size="small" />
                      )}
                    </ListItem>
                    {index < localFiles.length - 1 && <Divider />}
                  </Box>
                );
              })}
            </List>
          </Box>
        );

      default:
        return null;
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: { minHeight: 600 }
      }}
    >
      <DialogTitle>
        {t('training.mapping.title', 'Map Dataset Fields')}
      </DialogTitle>

      <DialogContent>
        <Stepper activeStep={currentStep} sx={{ mb: 4, mt: 2 }}>
          {steps.map((label, index) => (
            <Step key={index}>
              <StepLabel>{label}</StepLabel>
            </Step>
          ))}
        </Stepper>

        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError('')}>
            {error}
          </Alert>
        )}

        {renderStepContent()}

        {/* Navigation buttons for multiple files */}
        {currentStep < 2 && localFiles.length > 1 && (
          <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 3 }}>
            <Button
              onClick={handlePreviousFile}
              disabled={currentFileIndex === 0}
            >
              {t('training.mapping.previousFile', 'Previous File')}
            </Button>
            <Button
              onClick={handleNextFile}
              disabled={currentFileIndex === localFiles.length - 1}
            >
              {t('training.mapping.nextFile', 'Next File')}
            </Button>
          </Box>
        )}
      </DialogContent>

      <DialogActions>
        <Button onClick={handleClose}>
          {t('common.cancel', 'Cancel')}
        </Button>
        {currentStep === 2 && (
          <Button variant="contained" onClick={handleConfirm}>
            {t('training.mapping.confirmAndStart', 'Confirm & Start Training')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

