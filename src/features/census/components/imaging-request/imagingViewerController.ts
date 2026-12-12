import type { PatientData } from '@/types/domain/patient';
import type { DocumentOption } from './types';
import { calculateAge, formatDateToCL } from '@/utils/clinicalUtils';
import { formatPatientDisplayName } from '@/features/census/domain/patientNameDisplayUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { IMAGING_TEMPLATES } from './imagingRequestPdfCoordinates';

export const fitFontSizePx = (
  baseSize: number,
  availableWidth: number,
  contentWidth: number
): number =>
  contentWidth <= availableWidth || availableWidth <= 0
    ? baseSize
    : Math.floor(((baseSize * availableWidth) / contentWidth) * 10) / 10;

export const getImagingFormFields = (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician: string
) => {
  const [anio = '', mes = '', dia = ''] = getTodayISO().split('-');
  const fechaNacimiento = formatDateToCL(patient.birthDate);
  const [, diaNacimiento = '', mesNacimiento = '', anioNacimiento = ''] =
    /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(fechaNacimiento) ?? [];
  const values = {
    nombreCompleto: formatPatientDisplayName(patient),
    rut: patient.rut || '',
    edad: calculateAge(patient.birthDate),
    fechaNacimiento,
    diaNacimiento,
    mesNacimiento,
    anioNacimiento,
    diagnostico: patient.pathology || patient.cie10Description || '',
    dia,
    mes,
    anio,
    medicoTratante: requestingPhysician,
  };
  return Object.entries(IMAGING_TEMPLATES[selectedDoc].fields).map(([key, coords]) => {
    const field = key as keyof typeof values;
    // Each printed line belongs to one field, even for census text pasted with line breaks.
    return { field, coords, text: values[field].replace(/[\r\n\t]+/g, ' ') };
  });
};

const percent = (value: number, total: number) => ((value / total) * 100).toFixed(3) + '%';

export const buildImagingViewerDocumentModel = (
  selectedDoc: DocumentOption,
  patient: PatientData,
  requestingPhysician: string
) => {
  const { imageSrc, pageWidth, pageHeight } = IMAGING_TEMPLATES[selectedDoc];
  return {
    imageSrc,
    aspectRatio: pageWidth + ' / ' + pageHeight,
    overlays: getImagingFormFields(selectedDoc, patient, requestingPhysician).map(
      ({ field, coords, text }) => ({
        field,
        text,
        left: percent(coords.x, pageWidth),
        top: percent(pageHeight - coords.y, pageHeight),
        maxWidth: percent(coords.maxWidth, pageWidth),
      })
    ),
  };
};
