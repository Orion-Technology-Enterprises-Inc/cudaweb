'use client';

import { Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Button } from '@mui/material';
import { useTranslation } from 'react-i18next';

/**
 * Confirm dialog. Resolves title/content from translation keys when provided so text always uses current language.
 * @param {boolean} props.open
 * @param {Function} props.onClose
 * @param {Function} props.onConfirm
 * @param {string} [props.title] - direct title (used if titleKey not set)
 * @param {string} [props.content] - direct content (used if contentKey not set)
 * @param {string} [props.titleKey] - i18n key for title (resolved on each render)
 * @param {string} [props.contentKey] - i18n key for content (resolved on each render)
 * @param {object} [props.contentOptions] - interpolation for contentKey (e.g. { count })
 * @param {string} [props.confirmText]
 * @param {string} [props.cancelText]
 * @param {string} [props.confirmColor]
 */
export default function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title: titleProp,
  content: contentProp,
  titleKey,
  contentKey,
  contentOptions = {},
  confirmText,
  cancelText,
  confirmColor = 'error'
}) {
  const { t } = useTranslation();

  const title = titleKey ? t(titleKey) : titleProp ?? '';
  const content = contentKey ? t(contentKey, contentOptions) : contentProp ?? '';

  const handleConfirm = () => {
    onClose();
    if (onConfirm) {
      onConfirm();
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-description"
    >
      <DialogTitle id="confirm-dialog-title">{title}</DialogTitle>
      <DialogContent>
        <DialogContentText id="confirm-dialog-description">{content}</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} color="primary">
          {cancelText || t('common.cancel')}
        </Button>
        <Button onClick={handleConfirm} color={confirmColor} variant="contained" autoFocus>
          {confirmText || t('common.confirmDelete')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
