import type { Workbook, Worksheet } from 'exceljs';
import { createWorkbook } from '@/services/exporters/excelUtils';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';
import {
  SYNC_INCIDENT_CODE_LABELS,
  SYNC_INCIDENT_OUTCOME_LABELS,
  SYNC_INCIDENT_ROLE_LABELS,
  type SyncIncidentPatient,
  type SyncIncidentRecord,
} from '@/types/domain/syncIncident';

const HEADERS = [
  'Fecha/Hora',
  'Día de censo',
  'Resultado',
  'Categoría',
  'Código',
  'Cama',
  'Tipo de cama',
  'Rol paciente',
  'Nombre',
  'RUT / Documento',
  'Episodio',
  'Diagnóstico',
  'Fecha ingreso',
  'Corrida (runId)',
  'Resuelve incidente',
  'ID incidente',
];

const formatTimestamp = (iso: string | null): string => {
  if (!iso) return 'Pendiente';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('es-CL', {
    timeZone: CLINICAL_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
};

const maskName = (name: string | null): string => {
  if (!name) return '';
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map(part => `${part.slice(0, 1).toUpperCase()}.`)
    .join(' ');
};

const maskRut = (rut: string | null): string => {
  if (!rut) return '';
  const clean = rut.trim();
  return clean.length <= 3 ? '***' : `***${clean.slice(-3)}`;
};

const rowFor = (
  incident: SyncIncidentRecord,
  patient: SyncIncidentPatient | undefined,
  includeIdentifyingData: boolean
): string[] => [
  formatTimestamp(incident.occurredAt),
  incident.censusDate,
  SYNC_INCIDENT_OUTCOME_LABELS[incident.outcome],
  SYNC_INCIDENT_CODE_LABELS[incident.code],
  incident.code,
  incident.bedId ?? '—',
  incident.bedType ?? '—',
  patient ? SYNC_INCIDENT_ROLE_LABELS[patient.role] : '—',
  patient
    ? includeIdentifyingData
      ? (patient.patientName ?? '')
      : maskName(patient.patientName)
    : '',
  patient ? (includeIdentifyingData ? (patient.rut ?? '') : maskRut(patient.rut)) : '',
  patient?.clinicalEpisodeId ?? '',
  patient?.diagnosis ?? '',
  patient?.admissionDate ?? '',
  incident.runId,
  incident.resolvesId ?? '',
  incident.id,
];

const populateTable = (sheet: Worksheet, headers: string[], rows: string[][]): void => {
  const header = sheet.addRow(headers);
  header.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FF0F172A' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
  });
  rows.forEach(row => sheet.addRow(row));
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.columns.forEach((column, index) => {
    const longest = Math.max(
      headers[index]?.length ?? 0,
      ...rows.map(row => (row[index] ?? '').length)
    );
    column.width = Math.min(Math.max(longest + 2, 10), 48);
  });
};

export const buildSyncIncidentsExportRows = (
  incidents: readonly SyncIncidentRecord[],
  includeIdentifyingData = false
): string[][] =>
  incidents.flatMap(incident =>
    incident.patients.length > 0
      ? incident.patients.map(patient => rowFor(incident, patient, includeIdentifyingData))
      : [rowFor(incident, undefined, includeIdentifyingData)]
  );

export const generateSyncIncidentsWorkbook = async (
  incidents: readonly SyncIncidentRecord[],
  options: { includeIdentifyingData?: boolean } = {}
): Promise<Workbook> => {
  const workbook = await createWorkbook();
  populateTable(
    workbook.addWorksheet('Incidentes Sync'),
    HEADERS,
    buildSyncIncidentsExportRows(incidents, options.includeIdentifyingData === true)
  );
  return workbook;
};
