import type { jsPDF as JsPdfDocument } from 'jspdf';
import type { ShiftType } from '@/types/domain/dailyRecord';
import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';
import { Schedule } from './handoffPdfUtils';
import { openPdfPrintDialog } from './pdfBase';
import { resolveNursingHandoffNovedadesText } from '@/shared/handoff/handoffNovedades';
import { addCudyrTable } from './handoffPdfCudyrSection';
import {
  addHandoffHeader,
  addNovedadesSection,
  addPageFooter,
  addStaffAndChecklist,
} from './handoffPdfLayoutSections';
import { addMovementsSummary } from './handoffPdfMovementsSummarySection';
import { addPatientTable } from './handoffPdfPatientTableSection';
import type { AutoTableFunction } from './handoffPdfTypes';
import { HANDOFF_PDF_PAGE_LAYOUT } from './handoffPdfPageLayout';

const buildHandoffPdfFileName = (date: string, selectedShift: ShiftType): string => {
  const [year, month, day] = date.split('-');
  const shiftLabel = selectedShift === 'day' ? 'Largo' : 'Noche';
  return `${day}-${month}-${year} - Turno ${shiftLabel}.pdf`;
};

/**
 * Populate a jsPDF document with the canonical Handoff report layout
 * (header, staff/checklist, patient table, movements summary, novedades,
 * night CUDYR table when applicable, and page numbers).
 */
export const renderHandoffPdfContent = async (
  doc: JsPdfDocument,
  record: HandoffPdfRecord,
  isMedical: boolean,
  selectedShift: ShiftType,
  schedule: Schedule,
  autoTable: AutoTableFunction
): Promise<void> => {
  const { margin, logoSize } = HANDOFF_PDF_PAGE_LAYOUT;

  // 1. HEADER
  let currentY = await addHandoffHeader(
    doc,
    record,
    isMedical,
    selectedShift,
    schedule,
    margin.left,
    logoSize
  );

  // 2. STAFF & CHECKLIST (Nursing only)
  if (!isMedical) {
    currentY = addStaffAndChecklist(doc, record, selectedShift, margin.left, currentY);
  }

  // 3. PATIENT TABLE
  currentY = addPatientTable(doc, record, isMedical, selectedShift, currentY, autoTable, margin);
  currentY += 8;

  // 4. MOVIMIENTOS
  currentY = addMovementsSummary(
    doc,
    record,
    margin.left,
    currentY,
    autoTable,
    margin,
    isMedical ? undefined : selectedShift
  );
  currentY += 4;

  // 5. NOVEDADES
  const novedadesText = isMedical
    ? ''
    : resolveNursingHandoffNovedadesText({
        selectedShift,
        handoffNovedadesDayShift: record.handoffNovedadesDayShift,
        handoffNovedadesNightShift: record.handoffNovedadesNightShift,
      });

  addNovedadesSection(doc, novedadesText, margin.left, currentY, margin);

  // 6. CUDYR (Only Nursing Night)
  if (!isMedical && selectedShift === 'night') {
    addCudyrTable(doc, record, margin.left, autoTable, margin);
  }

  // 7. PAGE NUMBERS
  addPageFooter(doc, margin);
};

const buildHandoffPdfDocument = async (
  record: HandoffPdfRecord,
  isMedical: boolean,
  selectedShift: ShiftType,
  schedule: Schedule
): Promise<JsPdfDocument> => {
  // Dynamic imports to reduce bundle size
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);

  const doc = new jsPDF({
    orientation: HANDOFF_PDF_PAGE_LAYOUT.orientation,
    unit: HANDOFF_PDF_PAGE_LAYOUT.unit,
    format: HANDOFF_PDF_PAGE_LAYOUT.format,
    compress: true,
  });

  await renderHandoffPdfContent(
    doc,
    record,
    isMedical,
    selectedShift,
    schedule,
    autoTable as AutoTableFunction
  );

  return doc;
};

/**
 * Build the canonical Handoff PDF as a Blob for cloud archive / backfill without triggering download.
 */
export const createHandoffPdfBlob = async (
  record: HandoffPdfRecord,
  isMedical: boolean,
  selectedShift: ShiftType,
  schedule: Schedule
): Promise<Blob> => {
  const doc = await buildHandoffPdfDocument(record, isMedical, selectedShift, schedule);
  return doc.output('blob');
};

/**
 * Generate a lightweight PDF for the Handoff report and open the print/save flow.
 * Supports both Medical and Nursing formats.
 */
export const generateHandoffPdf = async (
  record: HandoffPdfRecord,
  isMedical: boolean,
  selectedShift: ShiftType,
  schedule: Schedule,
  canPrint?: () => boolean
): Promise<Blob> => {
  const doc = await buildHandoffPdfDocument(record, isMedical, selectedShift, schedule);
  const pdfBytes = new Uint8Array(doc.output('arraybuffer') as ArrayBuffer);
  const fileName = buildHandoffPdfFileName(record.date, selectedShift);
  await openPdfPrintDialog(pdfBytes, fileName, undefined, canPrint);
  // Archive the original, without the browser print script.
  return new Blob([pdfBytes], { type: 'application/pdf' });
};
