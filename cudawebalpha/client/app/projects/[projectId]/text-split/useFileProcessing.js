'use client';

import { useCallback, useState } from 'react';

import axios from 'axios';
import i18n from '@/lib/i18n';
import { readModelConfigList, readSelectedModelInfo, selectedModelInfoAtom } from '@/lib/store';
import { toast } from 'sonner';
import { useAtomValue } from 'jotai/index';
import { useTranslation } from 'react-i18next';

/**
 * 文件处理的自定义Hook
 * @param {string} projectId - 项目ID
 * @returns {Object} - 文件处理状态和操作方法
 */
export default function useFileProcessing(projectId) {
  const { t } = useTranslation();
  const [fileProcessing, setFileProcessing] = useState(false);
  const [progress, setProgress] = useState({
    total: 0,
    completed: 0,
    percentage: 0,
    questionCount: 0
  });
  const model = useAtomValue(selectedModelInfoAtom);

  /**
   * 重置进度状态
   */
  const resetProgress = useCallback(() => {
    setTimeout(() => {
      setProgress({
        total: 0,
        completed: 0,
        percentage: 0,
        questionCount: 0
      });
    }, 1000); // 延迟重置，让用户看到完成的进度
  }, []);

  /**
   * 处理文件
   * @param {Array} files - 文件列表
   * @param {string} pdfStrategy - PDF处理策略
   * @param {string} selectedViosnModel - 选定的视觉模型
   */
  const handleFileProcessing = useCallback(
    async (files, pdfStrategy, selectedViosnModel, domainTreeAction) => {
      try {
        const currentLanguage = i18n.language === 'zh-CN' ? '中文' : 'en';

        //获取到视觉策略要使用的模型
        //
        // This is the "Upload and Process" path. It used to JSON.parse the
        // localStorage slot straight into `.find`, so a project opened before
        // the model list had been persisted failed with "Cannot read
        // properties of null (reading 'find')" - reported to the user as a PDF
        // processing failure, which pointed at the wrong thing entirely.
        const availableModels = readModelConfigList();
        const vsionModel = availableModels.find(m => m.id === selectedViosnModel);

        // The vision strategy is the only one that needs a vision model, and
        // it needs a real one. Sending the task without it means the failure
        // surfaces minutes later inside the background worker, against a file
        // the user has already waited to upload.
        if (pdfStrategy === 'vision' && !vsionModel) {
          throw new Error(t('textSplit.visionModelMissing'));
        }

        const selectedModel = model || readSelectedModelInfo();
        if (!selectedModel) {
          throw new Error(t('textSplit.noModelSelected'));
        }

        const response = await axios.post(`/api/projects/${projectId}/tasks`, {
          taskType: 'file-processing',
          // The server JSON.parses this field, so it is sent as text - but as
          // text this end serialized, not whatever happened to be in storage.
          modelInfo: JSON.stringify(selectedModel),
          language: currentLanguage,
          detail: 'File processing task',
          note: {
            vsionModel,
            projectId,
            fileList: files,
            strategy: pdfStrategy,
            domainTreeAction
          }
        });

        if (response.data?.code !== 0) {
          throw new Error(t('textSplit.pdfProcessingFailed') + (response.data?.error || ''));
        }

        //提示后台任务进行中
        toast.success(t('textSplit.pdfProcessingToast'));
      } catch (error) {
        // `a + b || ''` binds as `(a + b) || ''`, so the fallback never
        // applied and an error with no message printed "undefined".
        toast.error(t('textSplit.pdfProcessingFailed') + (error?.message || ''));
      }
    },
    [projectId, t, model, resetProgress]
  );

  return {
    fileProcessing,
    progress,
    setFileProcessing,
    setProgress,
    handleFileProcessing,
    resetProgress
  };
}
