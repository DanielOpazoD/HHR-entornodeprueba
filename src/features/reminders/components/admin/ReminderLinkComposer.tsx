import React from 'react';
import { Link2 } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  formatReminderLinkToken,
  insertReminderLinkIntoMessage,
} from '@/features/reminders/domain/reminderLinks';
import { REMINDER_MESSAGE_MAX_LENGTH } from '@/features/reminders/domain/reminderValidation';

interface ReminderLinkComposerProps {
  message: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onChangeMessage: (nextMessage: string) => void;
  scopeLabel?: string;
}

/**
 * Compact inline helper to insert clickable links (`[Texto](https://...)` or bare `https://...`)
 * into a reminder message at the current cursor/selection position.
 */
export const ReminderLinkComposer: React.FC<ReminderLinkComposerProps> = ({
  message,
  textareaRef,
  onChangeMessage,
  scopeLabel,
}) => {
  const [open, setOpen] = React.useState(false);
  const [label, setLabel] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [error, setError] = React.useState('');
  const selectionRef = React.useRef<{ start: number; end: number; snapshot: string }>({
    start: message.length,
    end: message.length,
    snapshot: message,
  });
  const urlInputRef = React.useRef<HTMLInputElement>(null);

  const openComposer = () => {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? message.length;
    const end = textarea?.selectionEnd ?? start;
    selectionRef.current = { start, end, snapshot: message };
    const selectedText = end > start ? message.slice(start, end).trim() : '';
    setLabel(selectedText);
    setUrl('');
    setError('');
    setOpen(true);
    requestAnimationFrame(() => urlInputRef.current?.focus());
  };

  const closeComposer = () => {
    setOpen(false);
    setLabel('');
    setUrl('');
    setError('');
  };

  const handleInsert = () => {
    const token = formatReminderLinkToken(url, label);
    if (!token) {
      setError('Ingrese una URL válida (por ejemplo, https://...).');
      return;
    }
    const messageChangedSinceOpen = selectionRef.current.snapshot !== message;
    const liveTextarea = textareaRef.current;
    const selectionStart = messageChangedSinceOpen
      ? (liveTextarea?.selectionStart ?? message.length)
      : selectionRef.current.start;
    const selectionEnd = messageChangedSinceOpen
      ? (liveTextarea?.selectionEnd ?? selectionStart)
      : selectionRef.current.end;
    const inserted = insertReminderLinkIntoMessage({
      message,
      selectionStart,
      selectionEnd,
      token,
      maxLength: REMINDER_MESSAGE_MAX_LENGTH,
    });
    if (!inserted) {
      setError(`El mensaje excedería el límite de ${REMINDER_MESSAGE_MAX_LENGTH} caracteres.`);
      return;
    }
    onChangeMessage(inserted.nextMessage);
    closeComposer();
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.setSelectionRange(inserted.caretPosition, inserted.caretPosition);
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      handleInsert();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      closeComposer();
      requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const suffix = scopeLabel ? ` en ${scopeLabel}` : '';

  if (!open) {
    return (
      <button
        type="button"
        onClick={openComposer}
        aria-label={`Agregar enlace${suffix}`}
        className={buttonClassName('ghost', 'xs', 'text-teal-700 hover:bg-teal-50')}
      >
        <Link2 size={13} aria-hidden="true" />
        Agregar enlace
      </button>
    );
  }

  return (
    <div className="mt-1.5 w-full space-y-2 rounded-lg border border-slate-200 bg-slate-50/90 p-2.5">
      <div className="grid gap-2 sm:grid-cols-2">
        <input
          type="text"
          value={label}
          onChange={event => {
            setLabel(event.target.value);
            if (error) setError('');
          }}
          onKeyDown={handleKeyDown}
          placeholder="Texto visible (opcional)"
          aria-label={`Texto del enlace${suffix}`}
          className="hhr-field"
        />
        <input
          ref={urlInputRef}
          type="text"
          inputMode="url"
          value={url}
          onChange={event => {
            setUrl(event.target.value);
            if (error) setError('');
          }}
          onKeyDown={handleKeyDown}
          placeholder="https://..."
          aria-label={`URL del enlace${suffix}`}
          className="hhr-field"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs font-medium text-rose-600">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <button type="button" onClick={closeComposer} className={buttonClassName('ghost', 'xs')}>
          Cancelar
        </button>
        <button type="button" onClick={handleInsert} className={buttonClassName('primary', 'xs')}>
          Insertar enlace
        </button>
      </div>
    </div>
  );
};
