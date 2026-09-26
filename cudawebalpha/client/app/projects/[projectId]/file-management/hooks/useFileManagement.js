'use client';

import { useEffect, useMemo, useState } from 'react';

/**
 * The folders are the places files actually come from.
 *
 * They used to be three invented ones - Documents, Images, Archives - with
 * invented file counts, so the tab presented a filing system that did not
 * exist and could not be opened. These three are real: each is a directory the
 * app writes to when a file arrives in Messages, is downloaded from a LinkdOut
 * feed, or a chat is saved. See lib/files/library.js.
 */
const LIBRARY_FOLDERS = [
  { id: 'messages', name: 'From Messages', parentId: null, path: '/Messages', children: [] },
  { id: 'linkdout', name: 'From LinkdOut', parentId: null, path: '/LinkdOut', children: [] },
  { id: 'chats', name: 'Saved chats', parentId: null, path: '/Saved chats', children: [] }
];

/**
 * A library id, or null for an ordinary project file.
 *
 * The two live in one list and are fetched and deleted through different
 * routes - one from the peer-to-peer document store, one from this machine's
 * own library - so the id has to say which it is.
 */
function libraryRef(fileId) {
  const raw = String(fileId || '');
  if (!raw.startsWith('library:')) return null;
  const rest = raw.slice('library:'.length);
  const cut = rest.indexOf(':');
  if (cut <= 0) return null;
  return { source: rest.slice(0, cut), name: rest.slice(cut + 1) };
}

/** What the app has filed, shaped like the rest of the list. */
async function libraryFiles() {
  const res = await fetch('/api/library', { cache: 'no-store' });
  if (!res.ok) return [];
  const data = await res.json();
  return (data.files || []).map((f) => ({
    id: `library:${f.source}:${f.name}`,
    name: f.name,
    type: (f.name.split('.').pop() || 'file').toLowerCase(),
    size: f.size,
    createdDate: new Date(f.savedAt),
    modifiedDate: new Date(f.savedAt),
    folderId: f.source,
    folderPath: `/${f.source}`,
    thumbnail: null,
    description: `Saved from ${f.source}`,
    // Marks a file the app filed rather than one uploaded to a project, which
    // is what decides where a download or a delete has to go.
    library: f
  }));
}

export default function useFileManagement() {
  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState(LIBRARY_FOLDERS);
  const [selectedFolderId, setSelectedFolderId] = useState(null);
  const [selectedFiles, setSelectedFiles] = useState([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  // Fetch files from API
  const fetchFiles = async () => {
    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem('auth_token');

      if (!token) {
        throw new Error('Authentication required');
      }

      const response = await fetch('/api/files', {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to fetch files');
      }

      const data = await response.json();

      // Transform backend response to frontend format
      const transformedFiles = data.map(file => ({
        id: file.id.toString(),
        name: file.filename,
        type: file.content_type?.split('/')[1] || 'unknown',
        size: file.file_size,
        createdDate: file.created_at ? new Date(file.created_at) : new Date(),
        modifiedDate: file.created_at ? new Date(file.created_at) : new Date(),
        folderId: null, // Backend doesn't support folders yet
        folderPath: '/',
        thumbnail: null,
        description: `File: ${file.filename}`,
        content_type: file.content_type,
        file_id: file.id
      }));

      // Uploaded files, plus everything the app itself has filed away. Both
      // are real; neither is complete on its own.
      setFiles([...(await libraryFiles()), ...transformedFiles]);
    } catch (err) {
      console.error('Error fetching files:', err);
      // The library lives on this machine and does not need the control plane,
      // so it is still shown when the file API is unreachable.
      try {
        setFiles(await libraryFiles());
      } catch (_) {
        /* nothing filed yet */
      }
      // Don't show "Internal server error" to users
      if (err.message !== 'Internal server error') {
        setError(err.message);
      }
      setFiles([]);
    } finally {
      setLoading(false);
    }
  };

  // Fetch files on mount
  useEffect(() => {
    fetchFiles();
  }, []);

  // Get current folder files
  const currentFiles = useMemo(() => {
    let filtered = files.filter(file => {
      // Filter by folder
      if (selectedFolderId === null) {
        // Root folder - files with no folderId
        if (file.folderId !== null) return false;
      } else {
        // Specific folder
        if (file.folderId !== selectedFolderId) return false;
      }

      // Filter by search term
      if (searchTerm && !file.name.toLowerCase().includes(searchTerm.toLowerCase())) {
        return false;
      }

      return true;
    });

    // Sort by name
    filtered.sort((a, b) => a.name.localeCompare(b.name));

    return filtered;
  }, [files, selectedFolderId, searchTerm]);

  // Handle file upload
  const handleFileUpload = async uploadedFiles => {
    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem('auth_token');

      if (!token) {
        throw new Error('Authentication required');
      }

      const uploadPromises = Array.from(uploadedFiles).map(async file => {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch('/api/files/upload', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`
          },
          body: formData
        });

        if (!response.ok) {
          const errorData = await response.json();
          throw new Error(errorData.message || `Failed to upload ${file.name}`);
        }

        return await response.json();
      });

      await Promise.all(uploadPromises);

      // Refresh file list
      await fetchFiles();
    } catch (err) {
      console.error('Error uploading files:', err);
      // Don't show "Internal server error" to users
      if (err.message !== 'Internal server error') {
        setError(err.message);
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  // Handle file delete
  const handleFileDelete = async fileId => {
    const ref = libraryRef(fileId);
    if (ref) {
      // Filed by this app, on this machine. No control plane involved, and no
      // sign-in needed to throw away something already sitting on your disk.
      try {
        setLoading(true);
        setError(null);
        const res = await fetch(
          `/api/library?source=${encodeURIComponent(ref.source)}&name=${encodeURIComponent(ref.name)}`,
          { method: 'DELETE' }
        );
        if (!res.ok) {
          throw new Error((await res.json().catch(() => ({}))).error || 'Failed to delete file');
        }
        await fetchFiles();
      } catch (err) {
        setError(err.message);
        throw err;
      } finally {
        setLoading(false);
      }
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const token = localStorage.getItem('auth_token');

      if (!token) {
        throw new Error('Authentication required');
      }

      const response = await fetch(`/api/files/${fileId}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.message || 'Failed to delete file');
      }

      // Refresh file list
      await fetchFiles();
    } catch (err) {
      console.error('Error deleting file:', err);
      // Don't show "Internal server error" to users
      if (err.message !== 'Internal server error') {
        setError(err.message);
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  // Handle file download
  const handleFileDownload = async (fileId, filename) => {
    const ref = libraryRef(fileId);
    if (ref) {
      const res = await fetch(
        `/api/library?source=${encodeURIComponent(ref.source)}&name=${encodeURIComponent(ref.name)}`
      );
      if (!res.ok) {
        throw new Error((await res.json().catch(() => ({}))).error || 'Failed to download file');
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = filename || ref.name;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }

    try {
      const token = localStorage.getItem('auth_token');

      if (!token) {
        throw new Error('Authentication required');
      }

      // Documents are held by the machine that added them, so this goes to the
      // peer-to-peer fetch route rather than asking the control plane for
      // bytes it does not have. That route tries this machine's own store
      // first, then the peers holding a copy, and verifies what comes back
      // against the content hash.
      const response = await fetch(`/api/files/fetch?fileId=${encodeURIComponent(fileId)}`, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorData.error || errorData.message || 'Failed to download file');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename || `file-${fileId}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Error downloading file:', err);
      // Don't show "Internal server error" to users
      if (err.message !== 'Internal server error') {
        setError(err.message);
      }
      throw err;
    }
  };

  return {
    files: currentFiles,
    folders,
    selectedFolderId,
    setSelectedFolderId,
    selectedFiles,
    setSelectedFiles,
    searchTerm,
    setSearchTerm,
    handleFileUpload,
    handleFileDelete,
    handleFileDownload,
    fetchFiles,
    loading,
    error
  };
}
