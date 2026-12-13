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

export {
  SOLICITUD_FIELD_COORDS,
  ENCUESTA_FIELD_COORDS,
  CONSENTIMIENTO_FIELD_COORDS,
} from './imagingRequestPdfCoordinates';
export type { CustomMark } from './pdfBrowserUtils';

const FONT_SIZE = 10;

const fillImagingTemplate = async (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician = '',
  marks: CustomMark[] = [],
  signatureAssets?: PdfSignatureAssets
): Promise<Uint8Array> => {
  const { pdfPath, defaultRect, stampRect } = IMAGING_TEMPLATES[selectedDoc];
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
  return pdfDoc.save();
};

export const printImagingDocument = async (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician?: string,
  marks?: CustomMark[],
  signatureAssets?: PdfSignatureAssets,
  isCurrent?: () => boolean
): Promise<void> => {
  const filledBytes = await fillImagingTemplate(
    selectedDoc,
    patient,
    requestingPhysician,
    marks,
    signatureAssets
  );
  await injectPrintScriptAndOpen({
    filledBytes,
    isCurrent,
    fileName: `IMPRIMIR_${IMAGING_TEMPLATES[selectedDoc].prefix}.pdf`,
  });
};

export const fillImagingRequestForm = fillImagingTemplate.bind(null, 'solicitud');
export const fillImagingEncuestaForm = fillImagingTemplate.bind(null, 'encuesta');
export const fillConsentimientoForm = fillImagingTemplate.bind(null, 'consentimiento');
