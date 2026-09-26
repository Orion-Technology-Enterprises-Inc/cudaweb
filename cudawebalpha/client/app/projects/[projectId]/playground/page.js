'use client';

import React, { useState } from 'react';
import { Box, Alert, Fade } from '@mui/material';
import { useParams } from 'next/navigation';
import { useTheme } from '@mui/material/styles';
import ChatArea from '@/components/playground/ChatArea';
import MessageInput from '@/components/playground/MessageInput';
import PlaygroundHeader from '@/components/playground/PlaygroundHeader';
import NetworkChat from '@/components/playground/NetworkChat';
import ChatTabs from '@/components/playground/ChatTabs';
import useModelPlayground from '@/hooks/useModelPlayground';
import { playgroundStyles } from '@/styles/playground';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai/index';
import { modelConfigListAtom } from '@/lib/store';

export default function ModelPlayground({ searchParams }) {
  const theme = useTheme();
  const params = useParams();
  const { projectId } = params;
  const modelId = searchParams?.modelId || null;
  const styles = playgroundStyles(theme);
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState(0);

  const {
    selectedModels,
    loading,
    userInput,
    conversations,
    error,
    outputMode,
    uploadedImage,
    handleModelSelection,
    handleInputChange,
    handleImageUpload,
    handleRemoveImage,
    handleSendMessage,
    handleClearConversations,
    handleOutputModeChange
  } = useModelPlayground(projectId, modelId);

  const availableModels = useAtomValue(modelConfigListAtom);

  // Get model name helper
  const getModelName = modelId => {
    const model = availableModels.find(m => m.id === modelId);
    return model ? `${model.providerName}: ${model.modelName}` : modelId;
  };

  return (
    <Box sx={styles.container}>
      {/* Error alert */}
      {error && (
        <Fade in={!!error}>
          <Alert
            severity="error"
            sx={{
              m: 2,
              mb: 0,
              borderRadius: 2
            }}
            onClose={() => {}}
          >
            {error}
          </Alert>
        </Fade>
      )}

      {/* Main content */}
      <Box sx={styles.mainPaper}>
        <PlaygroundHeader
          availableModels={availableModels}
          selectedModels={selectedModels}
          handleModelSelection={handleModelSelection}
          handleClearConversations={handleClearConversations}
          conversations={conversations}
        />

        <ChatTabs value={activeTab} onChange={setActiveTab} />

        {activeTab === 0 ? (
          <>
            <ChatArea
              selectedModels={selectedModels}
              conversations={conversations}
              loading={loading}
              getModelName={getModelName}
            />

            <MessageInput
              userInput={userInput}
              handleInputChange={handleInputChange}
              handleSendMessage={handleSendMessage}
              loading={loading}
              selectedModels={selectedModels}
              uploadedImage={uploadedImage}
              handleImageUpload={handleImageUpload}
              handleRemoveImage={handleRemoveImage}
              availableModels={availableModels}
            />
          </>
        ) : (
          <NetworkChat />
        )}
      </Box>
    </Box>
  );
}
