'use client';

import axios from 'axios';
import { toast } from 'sonner';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

export function useQuestionDelete(projectId, onDeleteSuccess) {
  const { t } = useTranslation();

  // Confirm dialog state: store translation keys so text respects current language when dialog is rendered
  const [confirmDialog, setConfirmDialog] = useState({
    open: false,
    titleKey: '',
    contentKey: '',
    contentOptions: {},
    confirmAction: null
  });

  // 执行单个问题删除
  const executeDeleteQuestion = async (questionId, selectedQuestions, setSelectedQuestions) => {
    toast.promise(axios.delete(`/api/projects/${projectId}/questions/${questionId}`), {
      loading: t('questions.deleting'),
      success: data => {
        setSelectedQuestions(prev => (prev.includes(questionId) ? prev.filter(id => id !== questionId) : prev));
        if (onDeleteSuccess) {
          onDeleteSuccess();
        }
        return t('common.deleteSuccess');
      },
      error: error => {
        return error.response?.data?.message || t('questions.deleteFailed');
      }
    });
  };

  // Confirm delete single question
  const confirmDeleteQuestion = (questionId, selectedQuestions, setSelectedQuestions) => {
    setConfirmDialog({
      open: true,
      titleKey: 'common.confirmDelete',
      contentKey: 'common.confirmDeleteQuestion',
      contentOptions: {},
      confirmAction: () => executeDeleteQuestion(questionId, selectedQuestions, setSelectedQuestions)
    });
  };

  // 处理删除单个问题的入口函数
  const handleDeleteQuestion = (questionId, selectedQuestions, setSelectedQuestions) => {
    confirmDeleteQuestion(questionId, selectedQuestions, setSelectedQuestions);
  };

  // 执行批量删除问题
  const executeBatchDeleteQuestions = async (selectedQuestions, setSelectedQuestions) => {
    toast.promise(
      axios.delete(`/api/projects/${projectId}/questions/batch-delete`, {
        data: { questionIds: selectedQuestions }
      }),
      {
        loading: t('questions.batchDeleting', { count: selectedQuestions.length }),
        success: data => {
          if (onDeleteSuccess) {
            onDeleteSuccess();
          }
          setSelectedQuestions([]);
          return t('questions.batchDeleteSuccess', { count: selectedQuestions.length });
        },
        error: error => {
          return error.response?.data?.message || t('questions.batchDeleteFailed');
        }
      }
    );
  };

  // Confirm batch delete questions
  const confirmBatchDeleteQuestions = (selectedQuestions, setSelectedQuestions) => {
    if (selectedQuestions.length === 0) {
      toast.warning(t('questions.noQuestionsSelected'));
      return;
    }

    setConfirmDialog({
      open: true,
      titleKey: 'questions.batchDeleteTitle',
      contentKey: 'questions.batchDeleteContent',
      contentOptions: { count: selectedQuestions.length },
      confirmAction: () => executeBatchDeleteQuestions(selectedQuestions, setSelectedQuestions)
    });
  };

  // 处理批量删除问题的入口函数
  const handleBatchDeleteQuestions = (selectedQuestions, setSelectedQuestions) => {
    confirmBatchDeleteQuestions(selectedQuestions, setSelectedQuestions);
  };

  const closeConfirmDialog = () => {
    setConfirmDialog({
      open: false,
      titleKey: '',
      contentKey: '',
      contentOptions: {},
      confirmAction: null
    });
  };

  const handleConfirmAction = () => {
    const action = confirmDialog.confirmAction;
    closeConfirmDialog();
    if (action) {
      action();
    }
  };

  return {
    // 状态
    confirmDialog,

    // 方法
    handleDeleteQuestion,
    handleBatchDeleteQuestions,
    closeConfirmDialog,
    handleConfirmAction
  };
}
