export type NotificationType = 'success' | 'error' | 'warning' | 'info';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message?: string;
  duration?: number;
}

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  onCancelAction?: () => void;
  cancelText?: string;
  variant?: 'danger' | 'warning' | 'info';
  requireInputConfirm?: string;
  inputConfirmCaseSensitive?: boolean;
}

export interface DialogState {
  isOpen: boolean;
  title: string;
  message: string;
  confirmText: string;
  onCancelAction?: () => void;
  cancelText: string;
  variant: 'danger' | 'warning' | 'info';
  isAlert: boolean;
  requireInputConfirm?: string;
  inputConfirmCaseSensitive: boolean;
  resolve: ((value: boolean) => void) | null;
}
