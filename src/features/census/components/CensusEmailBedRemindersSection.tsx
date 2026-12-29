import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type {
  CensusEmailConvertedCmaReminderAlert,
  CensusEmailNeonatalBedReminderAlert,
} from '@/shared/census/censusEmailPreflightPolicy';

interface CensusEmailBedRemindersSectionProps {
  convertedCmaReminders: readonly CensusEmailConvertedCmaReminderAlert[];
  neonatalBedReminders: readonly CensusEmailNeonatalBedReminderAlert[];
}

export const CensusEmailBedRemindersSection: React.FC<CensusEmailBedRemindersSectionProps> = ({
  convertedCmaReminders,
  neonatalBedReminders,
}) => (
  <>
    {convertedCmaReminders.length > 0 && (
      <section
        aria-label="Recordatorio cambio de cama CMA en Gestión de Camas"
        className="rounded-lg border border-amber-300 bg-amber-50 p-3"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs font-semibold text-amber-950">
              Recordatorio Gestión de Camas · Cambio de tipo de cama (CMA → Hospitalización)
            </p>
            <ul className="space-y-1 text-xs text-amber-900">
              {convertedCmaReminders.map(item => (
                <li key={item.bedId}>
                  <span className="font-semibold tabular-nums">{item.bedName}</span> ·{' '}
                  {item.patientName}{' '}
                  <span className="text-[11px] text-amber-800">
                    (ingresó en {item.fromBedId.replace(/^CMA_/, 'CMA ')})
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    )}

    {neonatalBedReminders.length > 0 && (
      <section
        aria-label="Recordatorio cambio de cama RN en Gestión de Camas"
        className="rounded-lg border border-amber-300 bg-amber-50 p-3"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-amber-700" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs font-semibold text-amber-950">
              Recordatorio Gestión de Camas · Cambio de cama RN (Cuna → Médico Quirúrgica)
            </p>
            <ul className="space-y-1 text-xs text-amber-900">
              {neonatalBedReminders.map(item => (
                <li key={item.bedId}>
                  <span className="font-semibold tabular-nums">{item.bedName}</span> ·{' '}
                  {item.patientName}
                  {item.fromBedId ? (
                    <span className="text-[11px] text-amber-800"> (desde {item.fromBedId})</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    )}
  </>
);
