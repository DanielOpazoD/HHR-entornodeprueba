import type { PatientData } from '@/types/domain/patient';
import {
  drawSignatureAndStampOnPdfPage,
  type PdfSignatureAssets,
} from '@/services/pdf/pdfSignatureOverlay';
import { IMAGING_TEMPLATES } from './imagingRequestPdfCoordinates';
import { getImagingFormFields } from './imagingViewerController';
import type { DocumentOption } from './types';
import {
  type CustomMark,
  createUppercaseTextDrawer,
  drawCustomMarks,
  embedHelvetica,
  injectPrintScriptAndOpen,
  loadPdfTemplate,
} from './pdfBrowserUtils';

export type { CustomMark } from './pdfBrowserUtils';

const FONT_SIZE = 10;

export const printImagingDocument = async (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician = '',
  marks: CustomMark[] = [],
  signatureAssets?: PdfSignatureAssets,
  isCurrent?: () => boolean
): Promise<void> => {
  const { pdfPath, defaultRect, stampRect, prefix } = IMAGING_TEMPLATES[selectedDoc];
  const pdfDoc = await loadPdfTemplate(pdfPath);
  const font = await embedHelvetica(pdfDoc);
  const page = pdfDoc.getPage(0);
  const drawText = createUppercaseTextDrawer({
    page,
    font,
    fontSize: FONT_SIZE,
  });
  for (const { coords, text } of getImagingFormFields(selectedDoc, patient, requestingPhysician)) {
    drawText(text, coords, { shrinkToFit: true });
  }
  drawCustomMarks({ page, font, marks, fontSize: FONT_SIZE });
  await drawSignatureAndStampOnPdfPage(pdfDoc, page, defaultRect, signatureAssets, stampRect);
  await injectPrintScriptAndOpen({
    filledBytes: await pdfDoc.save(),
    isCurrent,
    fileName: `IMPRIMIR_${prefix}.pdf`,
  });
};
