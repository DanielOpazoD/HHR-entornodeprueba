import { loadPdfLibGenerationRuntime } from '@/services/pdf/pdfLibRuntime';
import {
  drawSignatureAndStampOnPdfPage,
  hasPdfSignatureAssets,
  topLeftRectToBottomLeft,
  type PdfSignatureAssets,
} from '@/services/pdf/pdfSignatureOverlay';
import type { ClinicalFormDefinition, ClinicalFormValues } from '../domain/forms/clinicalFormTypes';
import { createClinicalFormPdf, loadClinicalFormTemplate } from './clinicalFormPdf';

const SIC_SIGNATURE_RECT_TOP_LEFT: readonly [number, number, number, number] = [501, 676, 88, 22];

const normalizeSignatureInput = (
  input?: Uint8Array | PdfSignatureAssets
): PdfSignatureAssets | undefined => {
  if (!input) return undefined;
  if (input instanceof Uint8Array) return { signaturePng: input };
  return hasPdfSignatureAssets(input) ? input : undefined;
};

export const addSicSignatureToPdf = async (
  bytes: Uint8Array,
  signatureOrAssets?: Uint8Array | PdfSignatureAssets
): Promise<Uint8Array> => {
  const assets = normalizeSignatureInput(signatureOrAssets);
  if (!assets) return bytes;
  const { PDFDocument } = await loadPdfLibGenerationRuntime();
  const pdf = await PDFDocument.load(bytes);
  const page = pdf.getPage(0);
  const rect = topLeftRectToBottomLeft(page.getHeight(), SIC_SIGNATURE_RECT_TOP_LEFT);
  await drawSignatureAndStampOnPdfPage(pdf, page, rect, assets);
  return pdf.save();
};

export const generateSicFormPdf = async (
  form: ClinicalFormDefinition,
  values: ClinicalFormValues,
  hidden: ReadonlyArray<string>,
  signatureOrAssets?: Uint8Array | PdfSignatureAssets
) =>
  createClinicalFormPdf(
    await loadClinicalFormTemplate(form),
    form,
    values,
    hidden,
    normalizeSignatureInput(signatureOrAssets)
  );
