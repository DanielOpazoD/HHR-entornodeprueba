import type { jsPDF } from 'jspdf';

import type { HandoffPdfMovementsRecord } from '@/services/pdf/contracts/handoffPdfContracts';
import type { ShiftType } from '@/types/domain/dailyRecord';
import { handoffMovements, resolveTransferDestinationLabel } from '@/domain/handoff/handoffReport';

import type { AutoTableFunction, JsPDFWithAutoTable } from './handoffPdfTypes';

export interface HandoffPdfMovementSummaryTable {
  title: string;
  emptyLabel: string;
  emptyOffsetX: number;
  headers: string[][];
  rows: string[][];
}
import {
  HANDOFF_PDF_PAGE_LAYOUT,
  getHandoffPdfContentBottomY,
  getHandoffPdfTableMargin,
  type HandoffPdfPageMargin,
} from './handoffPdfPageLayout';

export const buildMovementsSummaryTables = (
  record: HandoffPdfMovementsRecord,
  selectedShift?: ShiftType
): HandoffPdfMovementSummaryTable[] => {
  const { discharges, transfers, cma } = handoffMovements(record, selectedShift);
  return [
    {
      title: 'ALTAS:',
      emptyLabel: ' Sin altas',
      emptyOffsetX: 12,
      headers: [['Cama', 'Paciente', 'Diagnóstico', 'Destino/Tipo']],
      rows: discharges.map(discharge => [
        discharge.bedName,
        discharge.patientName + (discharge.rut ? ` - ${discharge.rut}` : ''),
        discharge.diagnosis,
        discharge.status === 'Fallecido' ? 'Fallecido' : discharge.dischargeType || 'Domicilio',
      ]),
    },
    {
      title: 'TRASLADOS:',
      emptyLabel: ' Sin traslados',
      emptyOffsetX: 22,
      headers: [['Origen', 'Paciente', 'Diagnóstico', 'Destino', 'Medio']],
      rows: transfers.map(transfer => [
        transfer.bedName,
        transfer.patientName,
        transfer.diagnosis,
        resolveTransferDestinationLabel(transfer),
        transfer.evacuationMethod,
      ]),
    },
    {
      title: 'HOSPITALIZACIÓN DIURNA (CMA):',
      emptyLabel:
        selectedShift === 'night' ? ' Solo en turno de día' : ' Sin hospitalizaciones diurnas',
      emptyOffsetX: 55,
      headers: [['Paciente', 'RUT', 'Intervención', 'Tipo']],
      rows: cma.map(item => [item.patientName, item.rut, item.diagnosis, item.interventionType]),
    },
  ];
};

export const addMovementsSummary = (
  doc: jsPDF,
  record: HandoffPdfMovementsRecord,
  margin: number,
  startY: number,
  autoTable: AutoTableFunction,
  pageMargin: HandoffPdfPageMargin = HANDOFF_PDF_PAGE_LAYOUT.margin,
  selectedShift?: ShiftType
) => {
  let currentY = startY;
  const contentBottomY = getHandoffPdfContentBottomY(doc, pageMargin);
  const movementTables = buildMovementsSummaryTables(record, selectedShift);

  if (currentY + 40 > contentBottomY) {
    doc.addPage();
    currentY = pageMargin.top;
  } else {
    currentY += 4;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('RESUMEN DE MOVIMIENTOS', margin, currentY);
  currentY += 6;

  movementTables.forEach((summaryTable, index) => {
    if (currentY + 12 > contentBottomY) {
      doc.addPage();
      currentY = pageMargin.top;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text(summaryTable.title, margin, currentY);

    if (summaryTable.rows.length > 0) {
      currentY += 2;
      autoTable(doc, {
        startY: currentY,
        head: summaryTable.headers,
        body: summaryTable.rows,
        theme: 'plain',
        styles: { fontSize: 8, cellPadding: 1, lineColor: [200, 200, 200], lineWidth: 0.1 },
        headStyles: { fillColor: [240, 240, 240], textColor: 0, fontStyle: 'bold' },
        margin: getHandoffPdfTableMargin(pageMargin),
      });
      currentY = (doc as JsPDFWithAutoTable).lastAutoTable.finalY + 4;
    } else {
      doc.setFont('helvetica', 'italic');
      doc.text(summaryTable.emptyLabel, margin + summaryTable.emptyOffsetX, currentY);
      currentY += 5;
    }

    if (index < movementTables.length - 1) {
      currentY += 3;
    }
  });

  return currentY;
};
