import type { jsPDF } from 'jspdf';
import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';
import { resolvePresentedNightShiftNurses } from '@/services/staff/dailyRecordStaffingPresentation';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { AutoTableFunction, CellHookData, JsPDFWithAutoTable } from './handoffPdfTypes';
import { CUDYR_SCORE_FIELDS } from '@/domain/cudyr/cudyrScoreCompletion';
import { resolveHandoffCudyrPrintDisplay } from '@/services/cudyr/handoffCudyrPrintSupport';
import { buildDailyCudyrSummary, resolveVisibleCudyrBeds } from '@/services/cudyr/cudyrSummary';
import {
  CUDYR_NIGHT_REFERENCE_TIME_LABEL,
  resolveCudyrNightApplicationDate,
} from '@/domain/cudyr/cudyrEligibility';
import {
  HANDOFF_PDF_PAGE_LAYOUT,
  getHandoffPdfTableMargin,
  type HandoffPdfPageMargin,
} from './handoffPdfPageLayout';

export const addCudyrTable = (
  doc: jsPDF,
  record: HandoffPdfRecord,
  margin: number,
  autoTable: AutoTableFunction,
  pageMargin: HandoffPdfPageMargin = HANDOFF_PDF_PAGE_LAYOUT.margin
) => {
  doc.addPage();
  let currentY = pageMargin.top;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text('INSTRUMENTO CUDYR', margin, currentY);
  currentY += 6;

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');

  const nursesStr = resolvePresentedNightShiftNurses(record).join(', ');
  const applicationDate = formatDateDDMMYYYY(resolveCudyrNightApplicationDate(record.date));

  doc.text(`Turno ${formatDateDDMMYYYY(record.date)}.`, margin, currentY);
  doc.text(
    ` | Fecha y hora de corte de aplicación: ${applicationDate}, ${CUDYR_NIGHT_REFERENCE_TIME_LABEL}`,
    margin + 28,
    currentY
  );

  currentY += 5;
  doc.text(`Enfermeros/as (Noche): ${nursesStr}`, margin, currentY);
  currentY += 8;

  const activeExtraBeds = record.activeExtraBeds || [];
  const summary = buildDailyCudyrSummary({
    date: record.date,
    beds: record.beds,
    activeExtraBeds,
  });
  const categorizationIndex =
    summary.occupiedCount > 0
      ? Math.round((summary.categorizedCount / summary.occupiedCount) * 100)
      : 0;
  const summaryCounts = Object.entries(summary.counts.media).reduce(
    (acc, [category, count]) => {
      acc[category] = (acc[category] || 0) + count;
      return acc;
    },
    { ...summary.counts.uti } as Record<string, number>
  );
  const totalCategorized = summary.categorizedCount;

  if (totalCategorized > 0) {
    doc.setFontSize(8);
    doc.setFont('helvetica', 'bold');
    doc.text('Resumen Estadistico:', margin, currentY);
    currentY += 4;

    const headlineSummary =
      `Camas categorizables = ${summary.occupiedCount}  |  ` +
      `Camas categorizadas = ${summary.categorizedCount}  |  ` +
      `Indice categorización = ${categorizationIndex}%`;

    doc.setFont('helvetica', 'normal');
    doc.text(headlineSummary, margin, currentY);
    currentY += 4;

    const summaryText = Object.entries(summaryCounts)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([category, count]) => `${category}: ${count}`)
      .join('  |  ');

    doc.text(`${summaryText}  (Total: ${totalCategorized})`, margin, currentY);
    currentY += 6;
  }

  const body: (string | number)[][] = [];

  resolveVisibleCudyrBeds({ activeExtraBeds }).forEach(bedDef => {
    const patient = record.beds[bedDef.id];
    const appendRow = (bedName: string, rowPatient?: typeof patient, isClinicalCrib = false) => {
      if (!rowPatient?.patientName) return;

      const { isEligible, hasValidImportedCudyr, visibleScores, categorization } =
        resolveHandoffCudyrPrintDisplay(record.date, rowPatient, {
          bedId: bedDef.id,
          isClinicalCrib,
        });
      const imported = hasValidImportedCudyr ? rowPatient.evaluationScores?.cudyr : undefined;
      const depScore = imported ? (imported.dependencyScore ?? '-') : categorization.depScore;
      const riskScore = imported ? (imported.riskScore ?? '-') : categorization.riskScore;
      const [firstPart = '', secondPart] = rowPatient.patientName.split(' ');
      const shortNameBase =
        secondPart !== undefined ? `${firstPart} ${secondPart.charAt(0)}.` : firstPart;
      const shortName = isEligible ? shortNameBase : `${shortNameBase} (Excluido CUDYR)`;

      body.push([
        bedName,
        shortName,
        rowPatient.rut || '-',
        ...CUDYR_SCORE_FIELDS.map(field => visibleScores?.[field] ?? '-'),
        isEligible ? depScore : '-',
        isEligible ? riskScore : '-',
        categorization.finalCat || '-',
      ]);
    };

    appendRow(bedDef.name, patient);
    appendRow(`${bedDef.name} (CC)`, patient?.clinicalCrib, true);
  });

  autoTable(doc, {
    startY: currentY,
    head: [
      [
        'Cama',
        'Nombre',
        'RUT',
        'Ropa',
        'Movil',
        'Alim',
        'Elim',
        'Psico',
        'Vigi',
        'S.Vit',
        'Bal',
        'O2',
        'Aere',
        'Intv',
        'Piel',
        'Tto',
        'Inv',
        'T.Dep',
        'T.Ries',
        'Cat',
      ],
    ],
    body,
    theme: 'grid',
    styles: {
      fontSize: 6.5,
      halign: 'center',
      cellPadding: 1,
      lineColor: [100, 100, 100],
      lineWidth: 0.1,
    },
    headStyles: { fillColor: [240, 240, 240], textColor: 0, fontStyle: 'bold', lineWidth: 0.1 },
    columnStyles: {
      0: { cellWidth: 10, halign: 'left', fontStyle: 'bold' },
      1: { cellWidth: 22, halign: 'left' },
      2: { cellWidth: 16, halign: 'center' },
      17: { cellWidth: 9, fontStyle: 'bold', fillColor: [240, 248, 255] },
      18: { cellWidth: 9, fontStyle: 'bold', fillColor: [254, 242, 242] },
      19: { cellWidth: 9, fontStyle: 'bold' },
    },
    margin: getHandoffPdfTableMargin(pageMargin),
    didParseCell: (hookData: CellHookData) => {
      if (hookData.section !== 'body' || hookData.column.index !== 19) return;
      const value = hookData.cell.raw as string;
      if (value.startsWith('A')) {
        hookData.cell.styles.fillColor = [220, 38, 38];
        hookData.cell.styles.textColor = 255;
      } else if (value.startsWith('B')) {
        hookData.cell.styles.fillColor = [249, 115, 22];
        hookData.cell.styles.textColor = 255;
      } else if (value.startsWith('C')) {
        hookData.cell.styles.fillColor = [250, 204, 21];
        hookData.cell.styles.textColor = 0;
      } else if (value.startsWith('D')) {
        hookData.cell.styles.fillColor = [22, 163, 74];
        hookData.cell.styles.textColor = 255;
      }
    },
  });

  return (doc as JsPDFWithAutoTable).lastAutoTable.finalY || currentY;
};
