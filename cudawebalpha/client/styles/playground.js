// 模型测试页面样式 - Modern & Sleek Design
import { alpha } from '@mui/material/styles';

export const playgroundStyles = theme => ({
  container: {
    p: 0,
    height: 'calc(100vh - 64px)',
    display: 'flex',
    flexDirection: 'column',
    bgcolor: theme.palette.background.default
  },
  mainPaper: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 0,
    boxShadow: 'none',
    bgcolor: 'transparent',
    overflow: 'hidden',
    height: '100%'
  },
  controlsContainer: {
    mb: 0,
    p: 2.5,
    bgcolor: theme.palette.mode === 'dark' 
      ? '#1e1e1e'
      : '#ffffff',
    borderBottom: `1px solid ${theme.palette.divider}`,
    boxShadow: 'none'
  },
  clearButton: {
    height: '40px',
    borderRadius: 2,
    textTransform: 'none',
    fontWeight: 500
  },
  divider: {
    display: 'none'
  },
  emptyStateBox: {
    flex: 1,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 2,
    p: 4
  },
  chatContainer: {
    flex: 1,
    mb: 0,
    minHeight: 0,
    overflow: 'hidden',
    bgcolor: theme.palette.background.default
  },
  modelPaper: {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    border: 'none',
    borderRadius: 0,
    overflow: 'hidden',
    bgcolor: 'transparent',
    boxShadow: 'none'
  },
  modelHeader: {
    p: 1.5,
    bgcolor: 'transparent',
    borderBottom: 'none',
    fontWeight: 500,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
    color: 'text.primary',
    fontSize: '0.875rem'
  },
  modelChatBox: {
    flex: 1,
    overflowY: 'auto',
    overflowX: 'hidden',
    p: 3,
    bgcolor: 'transparent',
    '&::-webkit-scrollbar': {
      width: 6
    },
    '&::-webkit-scrollbar-track': {
      bgcolor: 'transparent'
    },
    '&::-webkit-scrollbar-thumb': {
      bgcolor: alpha(theme.palette.text.secondary, 0.2),
      borderRadius: 3,
      '&:hover': {
        bgcolor: alpha(theme.palette.text.secondary, 0.3)
      }
    }
  },
  emptyChatBox: {
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    height: '100%',
    gap: 1,
    color: 'text.secondary'
  },
  inputContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    p: 2,
    bgcolor: theme.palette.mode === 'dark' 
      ? '#1e1e1e'
      : '#ffffff',
    borderTop: `1px solid ${theme.palette.divider}`,
    borderRadius: 0
  },
  sendButton: {
    minWidth: '80px',
    height: '40px',
    borderRadius: 2,
    textTransform: 'none',
    fontWeight: 500,
    boxShadow: 'none',
    '&:hover': {
      boxShadow: theme.shadows[2]
    }
  },
  // Modern sleek message bubble styles
  userMessageBubble: {
    p: 1.5,
    borderRadius: '16px 16px 4px 16px',
    maxWidth: '75%',
    bgcolor: theme.palette.primary.main,
    color: 'white',
    boxShadow: 'none',
    position: 'relative',
    wordWrap: 'break-word',
    animation: 'messageFadeIn 0.2s ease-out',
    '@keyframes messageFadeIn': {
      '0%': {
        opacity: 0,
        transform: 'translateY(4px)'
      },
      '100%': {
        opacity: 1,
        transform: 'translateY(0)'
      }
    }
  },
  assistantMessageBubble: {
    p: 1.5,
    borderRadius: '16px 16px 16px 4px',
    maxWidth: '75%',
    bgcolor: theme.palette.mode === 'dark'
      ? '#2a2a2a'
      : '#e3f2fd',
    border: 'none',
    boxShadow: 'none',
    position: 'relative',
    wordWrap: 'break-word',
    animation: 'messageFadeIn 0.2s ease-out',
    '@keyframes messageFadeIn': {
      '0%': {
        opacity: 0,
        transform: 'translateY(4px)'
      },
      '100%': {
        opacity: 1,
        transform: 'translateY(0)'
      }
    }
  },
  messageWrapper: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 0.75,
    mb: 2.5,
    position: 'relative',
    '&:hover $messageActions': {
      opacity: 1
    }
  },
  messageActions: {
    position: 'absolute',
    top: -8,
    right: 8,
    bgcolor: theme.palette.mode === 'dark'
      ? alpha(theme.palette.background.paper, 0.95)
      : theme.palette.background.paper,
    borderRadius: 1,
    boxShadow: theme.shadows[4],
    border: `1px solid ${theme.palette.divider}`,
    p: 0.5,
    zIndex: 10
  },
  avatar: {
    width: 24,
    height: 24,
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    fontSize: '0.75rem',
    fontWeight: 500,
    '& svg': {
      fontSize: '1rem'
    }
  },
  avatarUser: {
    bgcolor: theme.palette.primary.dark,
    color: 'white'
  },
  avatarAssistant: {
    bgcolor: theme.palette.mode === 'dark' ? '#4a90e2' : '#2196f3',
    color: 'white'
  },
  messageContent: {
    flex: 1,
    minWidth: 0,
    '& p': {
      margin: 0,
      marginBottom: '0.5em',
      fontSize: '0.9375rem',
      lineHeight: 1.6,
      '&:last-child': {
        marginBottom: 0
      }
    },
    '& pre': {
      margin: '0.5em 0',
      '&:first-of-type': {
        marginTop: 0
      },
      '&:last-of-type': {
        marginBottom: 0
      }
    },
    '& code': {
      fontFamily: 'monospace',
      fontSize: '0.875em',
      bgcolor: alpha(theme.palette.text.primary, 0.1),
      px: 0.5,
      py: 0.25,
      borderRadius: 0.25
    }
  },
  messageHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    mb: 0.5,
    gap: 1
  },
  messageFooter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    mt: 0.5,
    gap: 1
  },
  inputWrapper: {
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    bgcolor: theme.palette.mode === 'dark'
      ? '#2a2a2a'
      : '#f5f5f5',
    borderRadius: 2,
    border: `1px solid ${alpha(theme.palette.divider, 0.5)}`,
    p: 1,
    transition: 'border-color 0.2s ease',
    '&:focus-within': {
      borderColor: theme.palette.primary.main,
      boxShadow: `0 0 0 2px ${alpha(theme.palette.primary.main, 0.1)}`
    }
  },
  inputField: {
    flex: 1,
    '& .MuiOutlinedInput-root': {
      borderRadius: 0,
      bgcolor: 'transparent',
      '& fieldset': {
        border: 'none'
      },
      '&:hover fieldset': {
        border: 'none'
      },
      '&.Mui-focused fieldset': {
        border: 'none'
      }
    },
    '& .MuiInputBase-input': {
      fontSize: '0.9375rem',
      py: 0.5
    }
  },
  imagePreview: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 1,
    mb: 1
  },
  imageThumbnail: {
    position: 'relative',
    width: 80,
    height: 80,
    borderRadius: 1,
    overflow: 'hidden',
    border: `1px solid ${theme.palette.divider}`,
    '& img': {
      width: '100%',
      height: '100%',
      objectFit: 'cover'
    }
  },
  scrollToBottom: {
    position: 'absolute',
    bottom: 16,
    right: 16,
    zIndex: 10,
    boxShadow: theme.shadows[4]
  }
});
