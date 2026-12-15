import { useMemo } from 'react';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { Calendar, FileText, Sun, Moon } from 'lucide-react';
import type { BaseStoredFile } from '@/types/backupArtifacts';
import { generateDateRange } from '@/utils/dateRangeUtils';
import { findMonthIndexByName } from '@/constants/export';
import { formatBackupDisplayDate } from '@/shared/backup/backupPresentation';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { BackupFileCell } from './BackupFileCell';

interface BackupCalendarProps {
  handoff: boolean;
  files: BaseStoredFile[];
  year: number;
  monthName: string;
  onDownload: (file: BaseStoredFile) => void;
  onView: (file: BaseStoredFile) => void;
  onDelete: (file: BaseStoredFile) => void;
  canDelete: boolean;
  formatSize: (bytes: number) => string;
}

export function BackupCalendar({
  files,
  year,
  monthName,
  handoff,
  ...actions
}: BackupCalendarProps) {
  const month = findMonthIndexByName(monthName) + 1;
  const byDay = useMemo(() => {
    const index = new Map<string, BaseStoredFile>();
    for (const file of files) {
      if (!handoff) index.set(file.date, file);
      else if ('shiftType' in file && (file.shiftType === 'day' || file.shiftType === 'night'))
        index.set(file.date + file.shiftType, file);
    }
    return index;
  }, [files, handoff]);
  if (!month) return null;
  const [thisYear, thisMonth] = getClinicalCalendarDateISO().split('-').map(Number);
  const days = generateDateRange(year, month, year === thisYear && month === thisMonth);
  if (!days.length) return null;
  const columns = handoff
    ? [
        {
          shift: 'day',
          label: 'T. Largo',
          icon: <Sun size={11} className="text-amber-500" />,
          tone: 'bg-amber-50 hover:bg-amber-100 border-amber-200',
        },
        {
          shift: 'night',
          label: 'T. Noche',
          icon: <Moon size={11} className="text-indigo-500" />,
          tone: 'bg-indigo-50 hover:bg-indigo-100 border-indigo-200',
        },
      ]
    : [
        {
          shift: '',
          label: 'Respaldo del día',
          icon: <FileText size={11} className="text-medical-500" />,
          tone: 'bg-slate-50 hover:bg-slate-100 border-slate-200',
        },
      ];
  return (
    <div
      className={`overflow-hidden rounded-lg border border-slate-200 ${handoff ? 'max-w-md' : 'max-w-sm'}`}
    >
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-slate-50 border-b border-slate-200">
            <th className="px-2 py-1.5 text-left font-semibold text-slate-600 uppercase tracking-wider w-24">
              <div className="flex items-center gap-1">
                <Calendar size={11} />
                Fecha
              </div>
            </th>

            {columns.map(({ shift, icon, label }) => (
              <th
                key={shift}
                className={`px-2 py-1.5 text-center font-semibold text-slate-600 uppercase tracking-wider ${handoff ? 'w-28' : ''}`}
              >
                <div className="flex items-center justify-center gap-1">
                  {icon}
                  {label}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {days.map(date => (
            <tr key={date} className="hover:bg-slate-50/50 transition-colors">
              <td className="px-2 py-1">
                <span className="font-medium text-slate-700 text-xs">
                  {handoff ? formatDateDDMMYYYY(date) : formatBackupDisplayDate(date)}
                </span>
              </td>
              {columns.map(({ shift, tone }) => (
                <td key={shift} className="px-1 py-0.5 text-center">
                  <BackupFileCell
                    file={byDay.get(date + shift)}
                    toneClassName={tone}
                    {...actions}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
