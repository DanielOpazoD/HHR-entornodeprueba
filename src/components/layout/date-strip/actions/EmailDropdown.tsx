import { EmailButton } from '../DateStripButtonControls';
import React from 'react';
import clsx from 'clsx';
import { ArrowUpRight, Mail, Settings, type LucideIcon } from 'lucide-react';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import { DateStripDropdownPanel } from './DateStripDropdownPanel';
import type { EmailDropdownProps } from './types';
import type {
  CensusEmailBlockingKind,
  CensusEmailBlockingTarget,
} from '@/shared/census/censusEmailPreflightPolicy';

interface DateStripActionItemProps {
  title: string;
  subtitle?: string;
  icon: LucideIcon;
  colorClassName: string;
  iconHoverColorClassName: string;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}

const DateStripActionItem: React.FC<DateStripActionItemProps> = ({
  title,
  subtitle,
  icon: Icon,
  colorClassName,
  iconHoverColorClassName,
  onClick,
  className,
  disabled = false,
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className={clsx(
      'group flex min-h-12 w-full items-center gap-3 px-3 py-2.5 text-left transition-colors enabled:hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-medical-600',
      className,
      disabled && 'cursor-not-allowed opacity-60'
    )}
  >
    <div
      className={clsx(
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
        colorClassName,
        !disabled && 'group-hover:brightness-95',
        !disabled && iconHoverColorClassName
      )}
    >
      <Icon size={16} aria-hidden="true" />
    </div>
    <div className="min-w-0 break-words">
      <p className="text-xs font-semibold leading-5 text-slate-700">{title}</p>
      {subtitle && <p className="text-[11px] leading-4 text-slate-500">{subtitle}</p>}
    </div>
  </button>
);

const BLOCKING_KIND_TITLE: Record<CensusEmailBlockingKind, string> = {
  'date-mismatch': 'Cambio de fecha',
  upc: 'Evaluación UPC pendiente',
  specialty: 'Especialidad sin asignar',
  transfers: 'Traslados incompletos',
};

const focusCensusBlockingTarget = (target: CensusEmailBlockingTarget): void => {
  if (typeof document === 'undefined') return;
  const attr = target.kind === 'bed' ? 'data-bed-id' : 'data-transfer-id';
  const rows = Array.from(document.querySelectorAll<HTMLElement>(`tr[${attr}]`));
  const row = rows.find(element => element.getAttribute(attr) === target.id);
  if (!row) return;
  row.tabIndex = -1;
  row.scrollIntoView?.({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  row.focus({ preventScroll: true });
  row.classList.add('ring-2', 'ring-inset', 'ring-amber-400', 'bg-amber-50/60');
  window.setTimeout(() => {
    row.classList.remove('ring-2', 'ring-inset', 'ring-amber-400', 'bg-amber-50/60');
  }, 1800);
};

export const EmailDropdown: React.FC<EmailDropdownProps> = ({
  onSendEmail,
  onConfigureEmail,
  emailStatus = 'idle',
  emailErrorMessage,
  emailBlockedReason,
  emailBlockingIssues,
}) => {
  const { isOpen, menuRef, toggle, close } = useDropdownMenu({
    closeOnOutsideClick: false,
    closeOnEscape: false,
  });
  const panelId = React.useId();

  if (!onSendEmail) {
    return null;
  }

  const structuredIssues = (emailBlockingIssues ?? []).filter(
    issue => (issue.targets?.length ?? 0) > 0
  );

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
          widthClassName={emailBlockedReason ? 'w-72' : 'w-60'}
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
          {emailBlockedReason &&
            (structuredIssues.length > 0 ? (
              <div
                role="status"
                data-testid="email-blocking-checklist"
                className="mx-3 mb-2 space-y-2 rounded-md border border-amber-200/90 bg-amber-50/90 p-2 text-xs text-amber-950"
              >
                {structuredIssues.map(issue => (
                  <div key={issue.kind} className="space-y-1">
                    <p className="text-[11px] font-semibold text-amber-900">
                      {BLOCKING_KIND_TITLE[issue.kind]}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {issue.targets!.map(target => (
                        <button
                          key={`${issue.kind}-${target.id}-${target.label}`}
                          type="button"
                          onClick={() => {
                            close();
                            focusCensusBlockingTarget(target);
                          }}
                          title={
                            target.detail
                              ? `Ir a ${target.label} (falta: ${target.detail})`
                              : `Ir a ${target.label}`
                          }
                          className="inline-flex max-w-full items-center gap-1 rounded border border-amber-300/90 bg-white px-1.5 py-0.5 text-[11px] font-medium text-amber-900 transition-colors hover:border-amber-400 hover:bg-amber-100/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                        >
                          <span className="truncate tabular-nums">
                            {target.label}
                            {target.detail ? ` · ${target.detail}` : ''}
                          </span>
                          <ArrowUpRight
                            size={11}
                            aria-hidden="true"
                            className="shrink-0 text-amber-700"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p role="status" className="mx-3 mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900">
                {emailBlockedReason}
              </p>
            ))}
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
