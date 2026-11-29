'use client';

import { Box, Button, CircularProgress, Skeleton, Typography } from '@mui/material';
import { Suspense, useEffect, useRef, useState } from 'react';
import { modelConfigListAtom, selectedModelInfoAtom } from '@/lib/store';

import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';

// Dynamically import heavy components with code splitting
const Sidebar = dynamic(() => import('@/components/Sidebar/index'), {
  loading: () => <Box sx={{ width: 64, height: '100vh' }} />,
  ssr: false
});

const Navbar = dynamic(() => import('@/components/Navbar/index'), {
  loading: () => <Skeleton variant="rectangular" height={64} />,
  ssr: false
});

const RightSidebar = dynamic(() => import('@/components/RightSidebar/index'), {
  loading: () => null, // Right sidebar can load silently
  ssr: false
});

const SIDEBAR_STORAGE_KEY = 'sidebar-expanded';
const RIGHT_SIDEBAR_STORAGE_KEY = 'right-sidebar-expanded';

// Simple cache to avoid refetching same project data
const projectDataCache = new Map();
const CACHE_DURATION = 30000; // 30 seconds

export default function ProjectLayout({ children, params }) {
  const router = useRouter();
  const { projectId } = params;
  const [projects, setProjects] = useState([]);
  const [currentProject, setCurrentProject] = useState(null);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [loadingProject, setLoadingProject] = useState(false);
  const [loadingModelConfig, setLoadingModelConfig] = useState(false);
  const [error, setError] = useState(null);
  const [t] = useTranslation();
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [rightSidebarExpanded, setRightSidebarExpanded] = useState(true);
  const mountedRef = useRef(true);
  
  // Jotai atoms for model config
  const setConfigList = useSetAtom(modelConfigListAtom);
  const setSelectedModelInfo = useSetAtom(selectedModelInfoAtom);
  
  // 定义获取数据的函数 - 并行获取所有数据
  const fetchData = async () => {
    // 如果 projectId 是 undefined 或 "undefined"，直接重定向到首页
    if (!projectId || projectId === 'undefined') {
      router.push('/');
      return;
    }

    // Check cache first
    const cacheKey = `project-${projectId}`;
    const cached = projectDataCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
      setCurrentProject(cached.project);
      const cachedList = Array.isArray(cached.modelConfig?.data) ? cached.modelConfig.data : [];
      setConfigList(cachedList);
      const cachedDefaultId = cached.modelConfig?.defaultModelConfigId;
      setSelectedModelInfo((cachedDefaultId && cachedList.find(item => item.id === cachedDefaultId)) || null);
      // Still fetch projects list in background (it changes more frequently)
      fetchProjectsInBackground();
      return;
    }

    try {
      setError(null);
      
      // 并行获取所有数据
      setLoadingProjects(true);
      setLoadingProject(true);
      setLoadingModelConfig(true);

      const [projectsResponse, projectResponse, modelConfigResponse] = await Promise.allSettled([
        fetch(`/api/projects`),
        fetch(`/api/projects/${projectId}`),
        fetch(`/api/projects/${projectId}/model-config`)
      ]);

      // 处理项目列表
      if (projectsResponse.status === 'fulfilled' && projectsResponse.value.ok) {
        const projectsData = await projectsResponse.value.json();
        if (mountedRef.current) {
          setProjects(projectsData);
        }
      }
      setLoadingProjects(false);

      // 处理当前项目详情
      if (projectResponse.status === 'fulfilled') {
        if (!projectResponse.value.ok) {
          if (projectResponse.value.status === 404) {
            router.push('/');
            return;
          }
          throw new Error('Failed to fetch project details');
        }
        const projectData = await projectResponse.value.json();
        if (mountedRef.current) {
          setCurrentProject(projectData);
          // Cache the project data
          projectDataCache.set(cacheKey, {
            project: projectData,
            timestamp: Date.now()
          });
        }
      } else {
        throw new Error('Failed to fetch project details');
      }
      setLoadingProject(false);
      
      // 处理模型配置列表
      if (modelConfigResponse.status === 'fulfilled' && modelConfigResponse.value.ok) {
        const modelConfigData = await modelConfigResponse.value.json();
        if (mountedRef.current) {
          // Both atoms persist through localStorage as JSON.stringify(value),
          // and stringify of `undefined` is the literal string "undefined" -
          // a slot that then throws "Unexpected token 'u'" on every read, on
          // every project open, because nothing overwrites a key it cannot
          // parse. A response without `data` has to become an empty list here
          // rather than reach storage as-is.
          const list = Array.isArray(modelConfigData?.data) ? modelConfigData.data : [];
          setConfigList(list);
          // Update cache with model config
          const cached = projectDataCache.get(cacheKey);
          if (cached) {
            cached.modelConfig = modelConfigData;
          }
          const defaultId = modelConfigData?.defaultModelConfigId;
          setSelectedModelInfo((defaultId && list.find(item => item.id === defaultId)) || null);
        }
      }
      setLoadingModelConfig(false);
    } catch (error) {
      console.error('Error loading project data:', error);
      if (mountedRef.current) {
        setError(error.message);
      }
      setLoadingProjects(false);
      setLoadingProject(false);
      setLoadingModelConfig(false);
    }
  };

  // Fetch projects list in background (for cache hits)
  const fetchProjectsInBackground = async () => {
    try {
      const projectsResponse = await fetch(`/api/projects`);
      if (projectsResponse.ok && mountedRef.current) {
        const projectsData = await projectsResponse.json();
        setProjects(projectsData);
      }
    } catch (error) {
      console.error('Error fetching projects in background:', error);
    }
  };

  // 初始加载数据
  useEffect(() => {
    mountedRef.current = true;
    fetchData();

    return () => {
      mountedRef.current = false;
    };
  }, [projectId]);

  // 监听侧边栏状态变化
  useEffect(() => {
    const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedState !== null) {
      setSidebarExpanded(savedState === 'true');
    }

    const savedRightState = localStorage.getItem(RIGHT_SIDEBAR_STORAGE_KEY);
    if (savedRightState !== null) {
      setRightSidebarExpanded(savedRightState === 'true');
    }

    // 监听 storage 事件以同步多个标签页
    const handleStorageChange = e => {
      if (e.key === SIDEBAR_STORAGE_KEY) {
        setSidebarExpanded(e.newValue === 'true');
      }
      if (e.key === RIGHT_SIDEBAR_STORAGE_KEY) {
        setRightSidebarExpanded(e.newValue === 'true');
      }
    };

    window.addEventListener('storage', handleStorageChange);

    // 监听自定义事件（同一标签页内的变化）
    const handleSidebarToggle = () => {
      const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (savedState !== null) {
        setSidebarExpanded(savedState === 'true');
      }
    };

    window.addEventListener('sidebar-toggle', handleSidebarToggle);

    const handleRightSidebarToggle = () => {
      setRightSidebarExpanded(localStorage.getItem(RIGHT_SIDEBAR_STORAGE_KEY) !== 'false');
    };
    window.addEventListener('right-sidebar-toggle', handleRightSidebarToggle);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('sidebar-toggle', handleSidebarToggle);
      window.removeEventListener('right-sidebar-toggle', handleRightSidebarToggle);
    };
  }, []);

  // Show error state only if critical data failed
  if (error && !currentProject) {
    return (
      <Box
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          height: '100vh'
        }}>
        <Typography color="error">
          {t('projects.fetchFailed')}: {error}
        </Typography>
        <Button variant="contained" onClick={() => router.push('/')} sx={{ mt: 2 }}>
          {t('projects.backToHome')}
        </Button>
      </Box>
    );
  }

  const sidebarWidth = sidebarExpanded ? 240 : 64;

  // Optimistic rendering - show layout immediately, data loads progressively
  return (
    <Box
      sx={{
        display: 'flex',
        minHeight: '100vh',
        height: '100vh',
        maxHeight: '100vh',
        width: '100%',
        overflow: 'hidden',
        position: 'relative'
      }}>
      <Suspense fallback={<Box sx={{ width: 64, height: '100vh' }} />}>
        {/* flexShrink:0 so the main pane can never collapse the menu. */}
        <Box sx={{ flexShrink: 0, display: 'flex' }}>
          <Sidebar currentProject={projectId} />
        </Box>
      </Suspense>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          width: { xs: '100%', lg: `calc(100% - ${sidebarWidth}px)` },
          transition: theme =>
            theme.transitions.create(['width'], {
              easing: theme.transitions.easing.easeInOut,
              duration: theme.transitions.duration.standard
            }),
          ml: { xs: 0, lg: 0 },
          overflow: 'hidden'
        }}>
        {loadingProjects ? (
          <Box sx={{ p: 2 }}>
            <Skeleton variant="rectangular" height={64} sx={{ mb: 1 }} />
          </Box>
        ) : (
          <Suspense fallback={<Skeleton variant="rectangular" height={64} />}>
            <Navbar projects={projects} currentProject={projectId} />
          </Suspense>
        )}
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            width: '100%'
          }}>
          {(loadingProject || loadingModelConfig) && !currentProject ? (
            <Box
              sx={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 1,
                gap: 2
              }}>
              <CircularProgress size={40} />
              <Typography variant="body2" color="text.secondary">
                {t('common.loading', 'Loading...')}
              </Typography>
            </Box>
          ) : (
            <Box
              sx={{
                flex: 1,
                overflow: 'auto',
                width: '100%',
                // Room for the floating project tools panel (240px or 64px wide,
                // 16px from the edge) so it never covers page actions.
                pr: rightSidebarExpanded ? '272px' : '96px',
                transition: theme => theme.transitions.create('padding-right')
              }}>
              {children}
            </Box>
          )}
        </Box>
      </Box>
      {/* Floating Right Sidebar - doesn't affect layout */}
      <Suspense fallback={null}>
        <RightSidebar currentProject={projectId} />
      </Suspense>
    </Box>
  );
}
