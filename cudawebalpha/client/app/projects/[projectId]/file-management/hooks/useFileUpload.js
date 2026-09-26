'use client';

import { useState } from 'react';

export default function useFileUpload(onUploadSuccess) {
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({});
  const [uploadErrors, setUploadErrors] = useState({});

  const handleFileUpload = async (files, folderId = null) => {
    setUploading(true);
    setUploadErrors({});

    const progress = {};
    files.forEach(file => {
      progress[file.name] = 0;
    });
    setUploadProgress(progress);

    // Simulate file upload with progress
    const uploadPromises = files.map(async (file) => {
      try {
        // Simulate upload progress
        for (let i = 0; i <= 100; i += 10) {
          await new Promise(resolve => setTimeout(resolve, 100));
          setUploadProgress(prev => ({
            ...prev,
            [file.name]: i
          }));
        }

        // Simulate successful upload
        const newFile = {
          id: `file-${Date.now()}-${Math.random()}`,
          name: file.name,
          type: getFileType(file.name),
          size: file.size,
          createdDate: new Date(),
          modifiedDate: new Date(),
          folderId: folderId,
          folderPath: folderId ? '/Uploads' : '/',
          thumbnail: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
          description: `Uploaded ${file.name}`
        };

        return newFile;
      } catch (error) {
        setUploadErrors(prev => ({
          ...prev,
          [file.name]: error.message
        }));
        throw error;
      }
    });

    try {
      const uploadedFiles = await Promise.all(uploadPromises);
      if (onUploadSuccess) {
        onUploadSuccess(uploadedFiles);
      }
      setUploadProgress({});
    } catch (error) {
      console.error('Upload error:', error);
    } finally {
      setUploading(false);
    }
  };

  const getFileType = (fileName) => {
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

  return {
    uploading,
    uploadProgress,
    uploadErrors,
    handleFileUpload
  };
}




