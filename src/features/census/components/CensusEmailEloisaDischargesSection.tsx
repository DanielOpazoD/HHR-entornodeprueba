import React from 'react';
import clsx from 'clsx';
import { AlertTriangle, ClipboardCheck, Loader2 } from 'lucide-react';
import { Time24Input } from '@/components/ui/Time24Input';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { CensusEmailCompletedEloisaDischargeAlert } from '@/shared/census/censusEmailPreflightPolicy';
import { formatDateTimeCL } from '@/utils/dateDisplayUtils';

export interface EloisaDischargeDraft {
  open: boolean;
  dischargeDate: string;
  dischargeTime: string;
  dischargeTarget?: 'both' | 'mother';
  error?: string;
}

interface CensusEmailEloisaDischargesSectionProps {
  items: readonly CensusEmailCompletedEloisaDischargeAlert[];
  busyBedId: string | null;
  getDraft: (item: CensusEmailCompletedEloisaDischargeAlert) => EloisaDischargeDraft;
  onUpdateDraft: (
    item: CensusEmailCompletedEloisaDischargeAlert,
    patch: Partial<EloisaDischargeDraft>
  ) => void;
  onConfirmDischarge: (item: CensusEmailCompletedEloisaDischargeAlert) => void;
}

export const CensusEmailEloisaDischargesSection: React.FC<
  CensusEmailEloisaDischargesSectionProps
> = ({ items, busyBedId, getDraft, onUpdateDraft, onConfirmDischarge }) => {
  if (items.length === 0) return null;

  return (
    <section
      aria-label="Egresos completos pendientes en Gestión de Camas"
      className="rounded-lg border border-sky-200 bg-sky-50/70 p-3"
    >
      <div className="flex items-start gap-2">
        <ClipboardCheck size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-sky-700" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-semibold text-sky-900">
            Egreso médico y de enfermería completos en Eloísa (pendientes en Gestión de Camas)
          </p>
          <p className="text-xs text-sky-800/90">
            Aviso no bloqueante: estos pacientes ya registran cierre de alta en Eloísa pero siguen
            activos en el censo.
          </p>
          <ul className="space-y-1.5 pt-0.5 text-xs text-slate-800">
            {items.map(item => {
              const eDraft = getDraft(item);
              const isBusy = busyBedId === item.bedId;
              const hasCrib = Boolean(item.clinicalCribName);
              const needsTargetChoice = hasCrib && !eDraft.dischargeTarget;
              const actionButtonLabel = eDraft.open
                ? 'Ocultar'
                : item.clinicalCribBothEpicrisisConfirmed
                  ? 'Revisar alta conjunta'
                  : 'Registrar alta';

              return (
                <li
                  key={item.bedId}
                  data-testid={`eloisa-discharge-card-${item.bedId}`}
                  className="space-y-2 rounded bg-white/90 px-2.5 py-1.5 ring-1 ring-sky-200/80"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div>
                        <span className="font-medium">
                          <span className="font-semibold tabular-nums text-sky-900">
                            {item.bedName}
                          </span>{' '}
                          · {item.patientName}
                        </span>
                        {item.registeredAt && (
                          <span className="ml-2 text-[11px] tabular-nums text-slate-500">
                            Alta médica {formatDateTimeCL(item.registeredAt)}
                          </span>
                        )}
                      </div>

                      {item.clinicalCribPendingEpicrisis && (
                        <p className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 ring-1 ring-amber-200">
                          <AlertTriangle size={11} aria-hidden="true" className="shrink-0" />
                          <span>
                            {item.awaitingJointRnDischarge
                              ? 'Esperan alta conjunta · RN pendiente'
                              : 'Madre con alta · RN pendiente'}
                          </span>
                          <span className="font-normal text-amber-800">
                            ({item.clinicalCribName} sin ambas epicrisis)
                          </span>
                        </p>
                      )}

                      {item.clinicalCribBothEpicrisisConfirmed && (
                        <p className="text-[11px] font-medium text-emerald-800">
                          Cuna RN ({item.clinicalCribName}) también con epicrisis médica y de
                          enfermería completas.
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onUpdateDraft(item, { open: !eDraft.open, error: undefined })}
                      className={clsx(
                        'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                        eDraft.open
                          ? 'bg-sky-700 text-white'
                          : 'border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100'
                      )}
                    >
                      {actionButtonLabel}
                    </button>
                  </div>

                  {eDraft.open && (
                    <div className="space-y-2 border-t border-sky-100 pt-2">
                      {hasCrib && (
                        <div className="space-y-1">
                          <span className="block text-[11px] font-medium text-slate-700">
                            Esta cama tiene cuna RN activa ({item.clinicalCribName}): elige el
                            alcance del alta
                          </span>
                          <div
                            className="flex flex-wrap gap-1.5"
                            role="radiogroup"
                            aria-label={`Alcance de alta para ${item.patientName}`}
                          >
                            <button
                              type="button"
                              role="radio"
                              aria-checked={eDraft.dischargeTarget === 'both'}
                              onClick={() =>
                                onUpdateDraft(item, {
                                  dischargeTarget: 'both',
                                  error: undefined,
                                })
                              }
                              className={clsx(
                                'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                                eDraft.dischargeTarget === 'both'
                                  ? 'border-teal-600 bg-teal-50 text-teal-900'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              )}
                            >
                              Alta conjunta (madre + RN)
                            </button>
                            <button
                              type="button"
                              role="radio"
                              aria-checked={eDraft.dischargeTarget === 'mother'}
                              onClick={() =>
                                onUpdateDraft(item, {
                                  dischargeTarget: 'mother',
                                  error: undefined,
                                })
                              }
                              className={clsx(
                                'rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                                eDraft.dischargeTarget === 'mother'
                                  ? 'border-amber-600 bg-amber-50 text-amber-950'
                                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                              )}
                            >
                              Solo madre (RN queda en censo)
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_110px_auto] sm:items-end">
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">Fecha</span>
                          <input
                            type="date"
                            aria-label={`Fecha de alta Eloísa de ${item.patientName}`}
                            value={eDraft.dischargeDate}
                            onChange={event =>
                              onUpdateDraft(item, {
                                dischargeDate: event.target.value,
                                error: undefined,
                              })
                            }
                            className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">Hora (24h)</span>
                          <Time24Input
                            aria-label={`Hora de alta Eloísa de ${item.patientName}`}
                            value={eDraft.dischargeTime}
                            onValueChange={value =>
                              onUpdateDraft(item, {
                                dischargeTime: value,
                                error: undefined,
                              })
                            }
                            className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs tabular-nums text-slate-800 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
                          />
                        </label>
                        <button
                          type="button"
                          disabled={isBusy || needsTargetChoice}
                          onClick={() => onConfirmDischarge(item)}
                          className={buttonClassName('primary', 'sm', 'h-8')}
                        >
                          {isBusy ? (
                            <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                          ) : null}
                          Confirmar alta
                        </button>
                      </div>
                      {eDraft.error && (
                        <p role="alert" className="text-xs text-red-700">
                          {eDraft.error}
                        </p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
};
