import { downloadBlob } from '@/utils/downloadBlob';
import { loadPdfLibGenerationRuntime } from '@/services/pdf/pdfLibRuntime';
import {
  downloadSyslabPdfBundleThroughExtension,
  isSyslabExtensionLink,
} from '@/features/laboratory/services/syslabExtensionBridge';
import { fetchSyslabPdfArrayBuffer } from '@/features/laboratory/services/syslabService';
import type {
  SyslabExamItem,
  SyslabPdfDownloadProgress,
  SyslabPdfDownloadResult,
} from '@/types/domain/labExamTypes';

const MULTIPLE_SPACES = /\s+/g;

const normalizedDate = (value: string): { key: string; label: string } | null => {
  const [, dDay, dMonth, dYear] = value.trim().match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})/) ?? [];
  const [, yYear, yMonth, yDay] = value.trim().match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})/) ?? [];
  const parts =
    dDay && dMonth && dYear
      ? { day: dDay, month: dMonth, year: dYear }
      : yYear && yMonth && yDay
        ? { day: yDay, month: yMonth, year: yYear }
        : null;
  if (!parts) return null;

  const day = parts.day.padStart(2, '0');
  const month = parts.month.padStart(2, '0');
  return { key: `${parts.year}-${month}-${day}`, label: `${day}-${month}-${parts.year}` };
};

const safeFilenamePart = (value: string, fallback: string): string =>
  [...value]
    .filter(character => {
      const code = character.charCodeAt(0);
      return code > 31 && code !== 127;
    })
    .join('')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(MULTIPLE_SPACES, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '') || fallback;

export const resolveLabPdfDateLabel = (exams: SyslabExamItem[]): string => {
  const dates = new Map<string, string>();
  exams.forEach(exam => {
    const date = normalizedDate(exam.date);
    if (date) dates.set(date.key, date.label);
  });
  const ordered = [...dates.entries()].sort(([left], [right]) => left.localeCompare(right));
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  if (!first || !last) return 'sin fecha';
  if (ordered.length === 1) return first[1];
  return `${first[1]} a ${last[1]}`;
};

export const buildLabPdfFilename = (exams: SyslabExamItem[], rut: string): string => {
  const patientName = exams.find(exam => exam.patientName.trim())?.patientName || 'Paciente';
  const base = [
    `Laboratorio HHR ${resolveLabPdfDateLabel(exams)}`,
    safeFilenamePart(patientName, 'Paciente'),
    safeFilenamePart(rut, 'RUT no informado'),
  ].join(', ');
  return `${base.slice(0, 190).trim()}.pdf`;
};

const MAX_SELECTED_REPORTS = 24;

const validateLinks = (links: string[]): string[] => {
  const uniqueLinks = [...new Set(links.map(link => link.trim()).filter(Boolean))];
  if (uniqueLinks.length === 0) throw new Error('Selecciona uno o más informes de laboratorio.');
  if (uniqueLinks.length > MAX_SELECTED_REPORTS) {
    throw new Error('Puedes descargar como máximo 24 informes por operación.');
  }
  return uniqueLinks;
};

interface CombinedSyslabPdfRequest {
  exams: SyslabExamItem[];
  rut: string;
  signal?: AbortSignal;
  onProgress?: (progress: SyslabPdfDownloadProgress) => void;
}

const downloadLegacyWebBundle = async ({
  exams,
  rut,
  signal,
  onProgress,
}: CombinedSyslabPdfRequest): Promise<SyslabPdfDownloadResult> => {
  const { PDFDocument } = await loadPdfLibGenerationRuntime();
  const output = await PDFDocument.create();

  for (const [index, exam] of exams.entries()) {
    onProgress?.({
      phase: 'validating',
      completed: index,
      total: exams.length,
      pageCount: output.getPageCount(),
    });
    signal?.throwIfAborted();
    const source = await PDFDocument.load(await fetchSyslabPdfArrayBuffer(exam.link!, signal));
    const pages = await output.copyPages(source, source.getPageIndices());
    pages.forEach(page => output.addPage(page));
    onProgress?.({
      phase: 'validating',
      completed: index + 1,
      total: exams.length,
      pageCount: output.getPageCount(),
    });
  }

  onProgress?.({
    phase: 'merging',
    completed: exams.length,
    total: exams.length,
    pageCount: output.getPageCount(),
  });
  signal?.throwIfAborted();
  const bytes = await output.save();
  const filename = buildLabPdfFilename(exams, rut);
  onProgress?.({
    phase: 'downloading',
    completed: exams.length,
    total: exams.length,
    pageCount: output.getPageCount(),
  });
  signal?.throwIfAborted();
  downloadBlob(new Blob([bytes], { type: 'application/pdf' }), filename);
  return { filename, reportCount: exams.length, pageCount: output.getPageCount() };
};

export const downloadCombinedSyslabPdf = async ({
  exams,
  rut,
  signal,
  onProgress,
}: CombinedSyslabPdfRequest): Promise<SyslabPdfDownloadResult> => {
  signal?.throwIfAborted();
  const links = exams.map(exam => exam.link || '');
  const validatedLinks = validateLinks(links);
  if (validatedLinks.length !== exams.length) {
    throw new Error('Uno de los informes seleccionados no está disponible. Actualiza la búsqueda.');
  }
  const extensionLinks = validatedLinks.filter(isSyslabExtensionLink);

  if (extensionLinks.length === validatedLinks.length) {
    return downloadSyslabPdfBundleThroughExtension(extensionLinks, onProgress, signal);
  }
  if (extensionLinks.length > 0) {
    throw new Error('Actualiza el visor antes de descargar informes de orígenes distintos.');
  }

  return downloadLegacyWebBundle({ exams, rut, signal, onProgress });
};
