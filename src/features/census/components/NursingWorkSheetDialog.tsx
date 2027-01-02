import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { NursingSheetPreview } from '@/components/shared/NursingSheetPreview';
import { BEDS } from '@/constants/beds';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { nursingSheetHtml, sheetHeader } from '@/shared/printing/nursingSheet';
import type { DailyRecord, ShiftType } from '@/types/domain/dailyRecord';
import { getCurrentShift } from '@/utils/clinicalDayAdmissionUtils';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { escapeHtml } from '@/utils/htmlEscape';
import {
  getDetailedShiftRoleAssignments,
  resolveDetailedStaffingState,
} from '@/services/staff/dailyRecordDetailedStaffing';
import {
  buildCensusBedRows,
  buildVisibleBedsFromSignature,
  resolveVisibleExtraBedsSignature,
} from '../controllers/censusTableViewController';
import type { UnifiedBedRow } from '../types/censusTableTypes';

const TASKS = [
  'UGCC',
  'Camas medias',
  'Camas UTI',
  'Enviar estadísticas',
  'Conteo de controlados',
  'Conteo de no controlados',
  'Actualizar HHR',
  'Guardar entrega',
  'Categorización',
  'Devoluciones',
];
const STANDARD_ROWS = 22;
const MAX_ROWS = 24;
const TITLE = 'Guía de trabajo diario';

const STYLES = `
.shift { display: flex; align-items: baseline; gap: 6mm; padding: 3mm 0; font-size: 10pt; }
.shift b { font-size: 9pt; }
.shift span { white-space: nowrap; }
.shift .staff { flex: 1; border-bottom: .25mm solid currentColor; padding: 0 1mm 1mm; overflow-wrap: anywhere; }
thead th { border-bottom: .5mm solid currentColor; height: 8mm; font-size: 8pt; padding: 0; }
thead th:first-child { width: 16mm; }
thead th:nth-child(2) { width: 62mm; }
thead th:last-child { width: 56mm; }
thead th:nth-child(7) { width: 14mm; }
tbody th { font-size: 8.7pt; padding: 0 .6mm; }
tbody td { height: 8.35mm; font-size: 9pt; line-height: 1.1; }
.dense td { height: 7.65mm; }
tbody td:first-of-type { padding: 0 1.6mm; }
.small { font-size: 7.6pt; line-height: 1.04; }
.blocked { font-style: italic; }
tr.group { border-top: .48mm solid currentColor; }
h2 { font-size: 9.5pt; padding: 3.4mm 0 1.6mm; }
.tasks { display: grid; grid-template-columns: 1.28fr 1fr 1fr 1fr 1.18fr; gap: 2.5mm 2mm;
  padding-top: 2.5mm; border-top: .35mm solid currentColor; }
.task { display: flex; gap: 1.6mm; align-items: center; font-size: 8.2pt; }
.task::before { content: ''; width: 3.5mm; height: 3.5mm; flex: none;
  border: .3mm solid currentColor; border-radius: .6mm; }
`;

interface NursingWorkSheet {
  rows: readonly UnifiedBedRow[];
  date: string;
  shift: ShiftType;
  nurses: string;
}

const workRow = (row?: UnifiedBedRow) => {
  const data = row?.kind === 'occupied' ? row.data : undefined;
  const crib = row?.kind === 'occupied' && row.isSubRow;
  const bed = row?.bed.name ?? '';
  const name = data?.isBlocked ? 'Bloqueada' : (data?.patientName?.trim() ?? '');
  const group = row && !crib && ['NEO1', 'H1C1'].includes(row.id);
  return `<tr class="${group ? 'group' : ''} ${data?.isBlocked ? 'blocked' : ''}">
    <th scope="row">${escapeHtml(bed)}${crib ? '<br>Cuna' : ''}</th>
    <td class="${name.length > 45 ? 'small' : ''}">${escapeHtml(name)}</td>
    ${'<td></td>'.repeat(6)}</tr>`;
};

export const buildNursingWorkSheet = ({ rows, date, shift, nurses }: NursingWorkSheet) => {
  const pageCount = Math.max(1, Math.ceil(rows.length / MAX_ROWS));
  const pages = Array.from({ length: pageCount }, (_, page) => {
    const current = rows.slice(page * MAX_ROWS, (page + 1) * MAX_ROWS);
    const count = Math.max(STANDARD_ROWS, current.length);
    const body = Array.from({ length: count }, (_, index) => workRow(current[index])).join('');
    return `<section class="sheet">
      ${sheetHeader(TITLE, formatDateDDMMYYYY(date))}
      <div class="shift">
        <span><b>Turno</b> &nbsp;${shift === 'day' ? 'Largo' : 'Noche'}</span>
        <b>Enfermería</b><div class="staff">${escapeHtml(nurses)}</div>
        ${pageCount > 1 ? `<span>Hoja ${page + 1} de ${pageCount}</span>` : ''}
      </div>
      <table aria-label="Trabajo por cama" class="${count > STANDARD_ROWS ? 'dense' : ''}">
        <thead><tr><th>Cama</th><th>Paciente</th><th>Evol.</th><th>Plan</th><th>Ind.</th>
          <th>LPP</th><th>Caídas</th><th>Novedades</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
      ${
        page === 0
          ? `<h2>Tareas administrativas del turno</h2>
        <div class="tasks">${TASKS.map(task => `<div class="task">${task}</div>`).join('')}</div>`
          : ''
      }
    </section>`;
  });
  return nursingSheetHtml({ title: TITLE, body: pages.join(''), styles: STYLES });
};

const WorkSheet = ({ record }: { record: DailyRecord }) => {
  const [shift, setShift] = useState<ShiftType>(getCurrentShift);
  const [editedNames, setEditedNames] = useState<Partial<Record<ShiftType, string>>>({});
  const roster = getDetailedShiftRoleAssignments(
    resolveDetailedStaffingState(record),
    shift,
    'nurse'
  );
  const nurses =
    editedNames[shift] ??
    roster
      .map(({ name }) => name.trim())
      .filter(Boolean)
      .join(' · ');
  const extras = resolveVisibleExtraBedsSignature({
    allBeds: BEDS,
    activeExtraBeds: record.activeExtraBeds ?? [],
  });
  const rows = buildCensusBedRows({
    visibleBeds: buildVisibleBedsFromSignature(BEDS, extras),
    beds: record.beds,
  });

  return (
    <NursingSheetPreview
      title="Vista previa de la guía de trabajo diario"
      html={buildNursingWorkSheet({ rows, nurses, shift, date: record.date })}
    >
      <label className="text-xs font-semibold text-slate-600">
        Turno
        <select
          className="hhr-field mt-1 pr-8"
          value={shift}
          onChange={event => setShift(event.target.value === 'day' ? 'day' : 'night')}
        >
          <option value="day">Largo</option>
          <option value="night">Noche</option>
        </select>
      </label>
      <label className="min-w-48 flex-1 text-xs font-semibold text-slate-600">
        Enfermería del turno
        <input
          type="text"
          value={nurses}
          className="hhr-field mt-1 font-normal"
          autoComplete="off"
          placeholder="Nombres para imprimir"
          onChange={event => setEditedNames({ ...editedNames, [shift]: event.target.value })}
        />
      </label>
    </NursingSheetPreview>
  );
};

export const NursingWorkSheetDialog = ({ onClose }: { onClose: () => void }) => {
  const record = useDailyRecordRecord();
  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title="Guía de trabajo diario"
      icon={<ClipboardList size={17} aria-hidden="true" />}
      size="5xl"
      bodyClassName="max-h-[85dvh] px-4 py-3"
      dataTestId="nursing-work-sheet"
    >
      {record ? (
        <WorkSheet key={record.date} record={record} />
      ) : (
        <p role="status">Espera a que se cargue el censo del día.</p>
      )}
    </BaseModal>
  );
};
