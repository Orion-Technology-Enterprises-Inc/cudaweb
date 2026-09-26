'use client';

import { modelConfigListAtom, selectedModelInfoAtom } from '@/lib/store';

import axios from 'axios';
import { toast } from 'sonner';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useSetAtom } from 'jotai/index';

export default function ProjectPage({ params }) {
  const router = useRouter();
  const setConfigList = useSetAtom(modelConfigListAtom);
  const setSelectedModelInfo = useSetAtom(selectedModelInfoAtom);
  const { projectId } = params;

  // 默认重定向到文本分割页面
  useEffect(() => {
    getModelConfigList(projectId);
    router.push(`/projects/${projectId}/text-split`);
  }, [projectId, router]);

  const getModelConfigList = projectId => {
    axios
      .get(`/api/projects/${projectId}/model-config`)
      .then(response => {
        // These atoms persist through localStorage, and jotai writes
        // JSON.stringify(value) - which for `undefined` is the literal string
        // "undefined". A response missing its `data` field therefore did not
        // fail here, it left a slot that threw "Unexpected token 'u'" on every
        // later read, on every project open, until the key was overwritten.
        // Normalising on the way in keeps an unusable value out of storage.
        const list = Array.isArray(response.data?.data) ? response.data.data : [];
        setConfigList(list);

        const defaultId = response.data?.defaultModelConfigId;
        setSelectedModelInfo((defaultId && list.find(item => item.id === defaultId)) || null);
      })
      .catch(error => {
        toast.error('get model list error');
      });
  };

  return null;
}
