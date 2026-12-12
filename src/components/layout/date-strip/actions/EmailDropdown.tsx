import { EmailButton } from '../DateStripButtonControls';
import React from 'react';
import { Mail, Settings } from 'lucide-react';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import { DateStripDropdownPanel } from './DateStripDropdownPanel';
import { DateStripActionItem } from './DateStripActionItem';
import type { EmailDropdownProps } from './types';

export const EmailDropdown: React.FC<EmailDropdownProps> = ({
  onSendEmail,
  onConfigureEmail,
  emailStatus = 'idle',
  emailErrorMessage,
  emailBlockedReason,
}) => {
  const { isOpen, menuRef, toggle, close } = useDropdownMenu({
    closeOnOutsideClick: false,
    closeOnEscape: false,
  });
  const panelId = React.useId();

  if (!onSendEmail) {
    return null;
  }

  return (
    <div className="relative" ref={menuRef}>
      <div className="flex">
        <EmailButton
          onClick={toggle}
          emailStatus={emailStatus}
          emailErrorMessage={emailErrorMessage}
          isOpen={isOpen}
          controlsId={panelId}
        />
      </div>

      {isOpen && (
        <DateStripDropdownPanel
          id={panelId}
          anchorRef={menuRef}
          onClose={close}
          title="Opciones de envío"
          widthClassName="w-60"
          headerAction={
            onConfigureEmail && (
              <button
                type="button"
                aria-label="Configuración de destinatarios y mensaje"
                title="Configurar destinatarios y mensaje"
                className="-my-1.5 -mr-1 inline-flex size-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                onClick={() => {
                  close();
                  onConfigureEmail();
                }}
              >
                <Settings size={15} aria-hidden="true" />
              </button>
            )
          }
        >
          <DateStripActionItem
            disabled={Boolean(emailBlockedReason)}
            onClick={() => {
              close();
              onSendEmail?.();
            }}
            icon={Mail}
            title="Enviar Archivo Excel"
            colorClassName="bg-blue-50 text-blue-600"
            iconHoverColorClassName="group-hover:bg-blue-100"
          />
          {emailBlockedReason && (
            <p role="status" className="mx-3 mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
              {emailBlockedReason}
            </p>
          )}
          {emailErrorMessage && (
            <p
              role="alert"
              className="mx-3 mb-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800"
            >
              {emailErrorMessage}
            </p>
          )}
        </DateStripDropdownPanel>
      )}
    </div>
  );
};
