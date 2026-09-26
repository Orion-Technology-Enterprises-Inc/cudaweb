/**
 * What a file LOOKS like: its type, icon, colour and a readable size.
 *
 * This module used to be called mockData.js and led with three invented
 * folders - Documents, Images, Archives - and a list of files that did not
 * exist. File Management rendered them, so the tab showed a tidy filing system
 * nobody could open anything in. The folders are now the real sources files
 * actually arrive from; what remains here is presentation, which was never
 * mock.
 */

export const fileTypeIcons = {
  markdown: '📝',
  pdf: '📄',
  image: '🖼️',
  csv: '📊',
  presentation: '📊',
  archive: '📦',
  text: '📄',
  json: '📋',
  default: '📁'
};

// File type colors
export const fileTypeColors = {
  markdown: '#42a5f5',
  pdf: '#ef5350',
  image: '#66bb6a',
  csv: '#ffa726',
  presentation: '#ab47bc',
  archive: '#78909c',
  text: '#26a69a',
  json: '#5c6bc0',
  default: '#90a4ae'
};

// Helper functions
export const formatFileSize = (bytes) => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
};

export const getFileType = (fileName) => {
  const ext = fileName.split('.').pop().toLowerCase();
  const typeMap = {
    md: 'markdown',
    pdf: 'pdf',
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    svg: 'image',
    csv: 'csv',
    pptx: 'presentation',
    ppt: 'presentation',
    zip: 'archive',
    rar: 'archive',
    txt: 'text',
    json: 'json'
  };
  return typeMap[ext] || 'default';
};

export const getFileIcon = (fileName) => {
  const type = getFileType(fileName);
  return fileTypeIcons[type] || fileTypeIcons.default;
};

export const getFileColor = (fileName) => {
  const type = getFileType(fileName);
  return fileTypeColors[type] || fileTypeColors.default;
};

