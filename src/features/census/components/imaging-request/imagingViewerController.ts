import type { PatientData } from '@/types/domain/patient';
import type { DocumentOption } from './types';
import { calculateAge, formatDateToCL as formatDate } from '@/utils/clinicalUtils';
import { formatPatientDisplayName } from '@/features/census/domain/patientNameDisplayUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import {
  CONSENTIMIENTO_FIELD_COORDS,
  CONSENTIMIENTO_SIGNATURE_RECT,
  ENCUESTA_FIELD_COORDS,
  ENCUESTA_SIGNATURE_RECT,
  SOLICITUD_FIELD_COORDS,
  SOLICITUD_SIGNATURE_RECT,
} from '@/features/census/components/imaging-request/imagingRequestPdfCoordinates';

interface ImagingViewerOverlay {
  text: string;
  left: string;
  top: string;
  className?: string;
  /** Width of the field on the page; the text shrinks to stay inside it. */
  maxWidth?: string;
}

// PDF page dimensions in points; the viewer places fields as percentages of the page.
const LETTER_WIDTH_PT = 612;
const LETTER_HEIGHT_PT = 792;
const SOLICITUD_HEIGHT_PT = 936;
const A4_WIDTH_PT = 595.25;
const A4_HEIGHT_PT = 842;

export const getImagingDocumentPageGeometry = (selectedDoc: DocumentOption) => {
  if (selectedDoc === 'encuesta') {
    return {
      pageWidth: LETTER_WIDTH_PT,
      pageHeight: LETTER_HEIGHT_PT,
      defaultRect: ENCUESTA_SIGNATURE_RECT,
    };
  }
  if (selectedDoc === 'consentimiento') {
    return {
      pageWidth: A4_WIDTH_PT,
      pageHeight: A4_HEIGHT_PT,
      defaultRect: CONSENTIMIENTO_SIGNATURE_RECT,
    };
  }
  return {
    pageWidth: LETTER_WIDTH_PT,
    pageHeight: SOLICITUD_HEIGHT_PT,
    defaultRect: SOLICITUD_SIGNATURE_RECT,
  };
};

const fieldWidth = (field: { maxWidth: number }, pageWidthPt: number): string =>
  `${((field.maxWidth / pageWidthPt) * 100).toFixed(2)}%`;

const toSignatureBoxPercent = (
  rect: { x: number; y: number; width: number; height: number },
  pageWidthPt: number,
  pageHeightPt: number
): ImagingViewerSignatureBox => ({
  left: `${((rect.x / pageWidthPt) * 100).toFixed(2)}%`,
  top: `${(((pageHeightPt - rect.y - rect.height) / pageHeightPt) * 100).toFixed(2)}%`,
  width: `${((rect.width / pageWidthPt) * 100).toFixed(2)}%`,
  height: `${((rect.height / pageHeightPt) * 100).toFixed(2)}%`,
});

/** Font size that fits `contentWidth` (measured at `baseSize`) into `availableWidth`. */
export const fitFontSizePx = (
  baseSize: number,
  availableWidth: number,
  contentWidth: number
): number =>
  contentWidth <= availableWidth || availableWidth <= 0
    ? baseSize
    : Math.floor(((baseSize * availableWidth) / contentWidth) * 10) / 10;

export interface ImagingViewerSignatureBox {
  left: string;
  top: string;
  width: string;
  height: string;
}

export interface ImagingViewerDocumentModel {
  imageSrc: string;
  aspectRatio: string;
  overlays: ImagingViewerOverlay[];
  signatureBox: ImagingViewerSignatureBox;
}

const getTodayFormatted = (): string => formatDateDDMMYYYY(getTodayISO());

export const buildImagingViewerDocumentModel = (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician: string
): ImagingViewerDocumentModel => {
  const nombreCompleto = formatPatientDisplayName(patient);
  const ageStr = calculateAge(patient.birthDate);
  const birthStr = formatDate(patient.birthDate);
  const todayStr = getTodayFormatted();
  const diagValue = patient.pathology || patient.cie10Description || '';

  if (selectedDoc === 'encuesta') {
    return {
      imageSrc: '/docs/encuesta_imagenologia.png',
      aspectRatio: '612 / 792',
      signatureBox: toSignatureBoxPercent(
        ENCUESTA_SIGNATURE_RECT,
        LETTER_WIDTH_PT,
        LETTER_HEIGHT_PT
      ),
      overlays: [
        {
          text: nombreCompleto,
          left: '16.27%',
          top: '17.12%',
          maxWidth: fieldWidth(ENCUESTA_FIELD_COORDS.nombreCompleto, LETTER_WIDTH_PT),
        },
        { text: patient.rut || '', left: '69.14%', top: '17.12%' },
        { text: ageStr, left: '58.67%', top: '17.12%' },
        { text: birthStr, left: '26.95%', top: '24.52%' },
        {
          text: diagValue,
          left: '18.35%',
          top: '37.24%',
          className: 'font-medium whitespace-nowrap',
        },
        {
          text: requestingPhysician,
          left: '66.83%',
          top: '20.80%',
          className: 'font-bold',
        },
      ],
    };
  }

  if (selectedDoc === 'consentimiento') {
    return {
      imageSrc: '/docs/consentimiento.png',
      aspectRatio: '612 / 842',
      signatureBox: toSignatureBoxPercent(CONSENTIMIENTO_SIGNATURE_RECT, A4_WIDTH_PT, A4_HEIGHT_PT),
      overlays: [
        {
          text: nombreCompleto,
          left: '31.65%',
          top: '21.7%',
          className: 'sm:text-[10px]',
          maxWidth: fieldWidth(CONSENTIMIENTO_FIELD_COORDS.nombreCompleto, A4_WIDTH_PT),
        },
        { text: patient.rut || '', left: '21.99%', top: '24.4%', className: 'sm:text-[10px]' },
        { text: ageStr, left: '52.79%', top: '24.4%', className: 'sm:text-[10px]' },
        {
          text: diagValue,
          left: '23.98%',
          top: '27.92%',
          className: 'sm:text-[10px] font-medium whitespace-nowrap',
        },
        { text: todayStr, left: '69.81%', top: '16.76%', className: 'sm:text-[10px]' },
        {
          text: requestingPhysician,
          left: '24.45%',
          top: '80.07%',
          className: 'sm:text-[10px] font-bold',
        },
      ],
    };
  }

  return {
    imageSrc: '/docs/solicitud_imagenologia.png',
    aspectRatio: '612 / 936',
    signatureBox: toSignatureBoxPercent(
      SOLICITUD_SIGNATURE_RECT,
      LETTER_WIDTH_PT,
      SOLICITUD_HEIGHT_PT
    ),
    overlays: [
      {
        text: nombreCompleto,
        left: '19.21%',
        top: '16.87%',
        maxWidth: fieldWidth(SOLICITUD_FIELD_COORDS.nombreCompleto, LETTER_WIDTH_PT),
      },
      { text: patient.rut || '', left: '9.88%', top: '18.38%' },
      { text: ageStr, left: '37.54%', top: '18.38%' },
      { text: birthStr, left: '77.28%', top: '18.38%' },
      {
        text: diagValue,
        left: '21.51%',
        top: '20.24%',
        className: 'font-medium whitespace-nowrap',
      },
      { text: todayStr, left: '22.72%', top: '14.71%' },
      {
        text: requestingPhysician,
        left: '51.47%',
        top: '85.61%',
        className: 'font-bold',
      },
    ],
  };
};
