import { resolvePrescriptionImageDownloadUrl } from '@/features/prescriptions/services/prescriptionStorageImageService';
import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { type PrescriptionRecord } from '@/features/prescriptions/types/prescriptionTypes';
import {
  createPrescriptionMonthlyPrintDocument,
  PRESCRIPTION_MONTHLY_PRINT_ROOT_ID,
  PRESCRIPTION_MONTHLY_PRINT_STYLE_ID,
  waitForPrescriptionMonthlyPrintImages,
} from '@/features/prescriptions/services/prescriptionMonthlyPdfPrintDocument';
import type {
  PrescriptionMonthlyPdfImageQuality,
  PrescriptionMonthlyPdfOptions,
} from '@/features/prescriptions/services/prescriptionMonthlyPdfPrintDocument';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
export type {
  PrescriptionMonthlyPdfColorMode,
  PrescriptionMonthlyPdfImageQuality,
  PrescriptionMonthlyPdfOptions,
  PrescriptionsPerPageOption,
} from '@/features/prescriptions/services/prescriptionMonthlyPdfPrintDocument';

const PRINT_TRIGGER_DELAY_MS = 150;
const PRINT_CLEANUP_TIMEOUT_MS = 60_000;
const IMAGE_PROXY_REQUEST_TIMEOUT_MS = 10_000;
const IMAGE_PROXY_MAX_CONCURRENT_REQUESTS = 4;

export const DEFAULT_PRESCRIPTION_MONTHLY_PDF_OPTIONS: PrescriptionMonthlyPdfOptions = {
  prescriptionsPerPage: 2,
  colorMode: 'color',
  imageQuality: 'medium',
};

export const PRESCRIPTION_PDF_IMAGE_QUALITY_PRESETS: Record<
  PrescriptionMonthlyPdfImageQuality,
  { width: number; quality: number } | null
> = {
  medium: null,
  reduced: { width: 980, quality: 66 },
  compact: { width: 760, quality: 58 },
  low: { width: 560, quality: 50 },
};

interface MonthlyPrescriptionPdfScope {
  records: PrescriptionRecord[];
  startIso: string;
  endIso: string;
}

interface MonthlyPrescriptionPdfFileNameParams {
  startIso: string;
  endIso: string;
}

interface ExportMonthlyPrescriptionsPdfParams {
  records: PrescriptionRecord[];
  selectedDateIso?: string | null;
  options?: Partial<PrescriptionMonthlyPdfOptions>;
}

export interface ExportMonthlyPrescriptionsPdfResult {
  exportedCount: number;
  fileName: string;
  optimizationFallbackCount: number;
}

interface PrintablePrescriptionImageAsset {
  optimizationFallback: boolean;
  revoke?: () => void;
  url: string;
}

/** `YYYY-MM` of the selected day, or of the hospital's today when none is valid. */
const resolveSelectedMonth = (isoDate?: string | null): string =>
  isoDate && /^\d{4}-\d{2}/.test(isoDate) ? isoDate.slice(0, 7) : getTodayISO().slice(0, 7);

const parseRecordCreatedAt = (record: PrescriptionRecord): Date | null => {
  const createdAt = new Date(record.createdAt);
  return Number.isNaN(createdAt.getTime()) ? null : createdAt;
};

const hasParsedCreatedAt = (entry: {
  record: PrescriptionRecord;
  createdAt: Date | null;
}): entry is { record: PrescriptionRecord; createdAt: Date } => entry.createdAt !== null;

export const collectMonthlyPrescriptionExport = (
  records: PrescriptionRecord[],
  selectedDateIso?: string | null
): MonthlyPrescriptionPdfScope => {
  const selectedMonth = resolveSelectedMonth(selectedDateIso);
  const startIso = `${selectedMonth}-01`;

  // A prescription belongs to the hospital day it was uploaded on, not the device's day.
  const monthlyRecords = records
    .map(record => ({ record, createdAt: parseRecordCreatedAt(record) }))
    .filter(hasParsedCreatedAt)
    .map(entry => ({ ...entry, day: getClinicalCalendarDateISO(entry.createdAt) }))
    .filter(entry => entry.day.startsWith(`${selectedMonth}-`))
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());

  return {
    records: monthlyRecords.map(entry => entry.record),
    startIso,
    endIso: monthlyRecords.at(-1)?.day ?? startIso,
  };
};

export const buildMonthlyPrescriptionPdfFileName = ({
  startIso,
  endIso,
}: MonthlyPrescriptionPdfFileNameParams): string =>
  `recetas-hospitalizados-${startIso}-a-${endIso}.pdf`;

const normalizeOptions = (
  options?: Partial<PrescriptionMonthlyPdfOptions>
): PrescriptionMonthlyPdfOptions => ({
  prescriptionsPerPage:
    options?.prescriptionsPerPage ?? DEFAULT_PRESCRIPTION_MONTHLY_PDF_OPTIONS.prescriptionsPerPage,
  colorMode: options?.colorMode ?? DEFAULT_PRESCRIPTION_MONTHLY_PDF_OPTIONS.colorMode,
  imageQuality: options?.imageQuality ?? DEFAULT_PRESCRIPTION_MONTHLY_PDF_OPTIONS.imageQuality,
});

const resolveImageStoragePath = (record: PrescriptionRecord): string => record.image.storagePath;

const mapWithConcurrency = async <TItem, TResult>(
  items: TItem[],
  limit: number,
  mapper: (item: TItem, index: number) => Promise<TResult>
): Promise<TResult[]> => {
  const results = new Array<TResult>(items.length);
  let nextIndex = 0;

  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      const item = items[currentIndex];
      if (item === undefined) continue;
      results[currentIndex] = await mapper(item, currentIndex);
    }
  });

  await Promise.all(workers);
  return results;
};

const resolvePrintableImageAsset = async (
  storagePath: string,
  imageQuality: PrescriptionMonthlyPdfImageQuality,
  authHeaders: Record<string, string>
): Promise<PrintablePrescriptionImageAsset> => {
  const preset = PRESCRIPTION_PDF_IMAGE_QUALITY_PRESETS[imageQuality];
  if (!preset) {
    const downloadUrl = await resolvePrescriptionImageDownloadUrl(storagePath);
    return { optimizationFallback: false, url: downloadUrl };
  }

  try {
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(
      () => abortController.abort(),
      IMAGE_PROXY_REQUEST_TIMEOUT_MS
    );
    const proxyUrl = resolveSantiagoHttpEndpoint('prescriptionImageProxySantiago', '', {
      allowLocalEmulator: true,
    });
    const proxyResponse = await Promise.resolve()
      .then(() =>
        fetch(proxyUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
          },
          body: JSON.stringify({
            storagePath,
            width: preset.width,
            quality: preset.quality,
          }),
          signal: abortController.signal,
        })
      )
      .finally(() => window.clearTimeout(timeoutId));
    if (!proxyResponse.ok) {
      const downloadUrl = await resolvePrescriptionImageDownloadUrl(storagePath);
      return { optimizationFallback: true, url: downloadUrl };
    }

    const blob = await proxyResponse.blob();
    const objectUrl = URL.createObjectURL(blob);
    return {
      optimizationFallback:
        proxyResponse.headers.get('X-Prescription-Image-Optimization') === 'fallback',
      revoke: () => URL.revokeObjectURL(objectUrl),
      url: objectUrl,
    };
  } catch {
    const downloadUrl = await resolvePrescriptionImageDownloadUrl(storagePath);
    return { optimizationFallback: true, url: downloadUrl };
  }
};

export const exportMonthlyPrescriptionsPdf = async ({
  records,
  selectedDateIso,
  options,
}: ExportMonthlyPrescriptionsPdfParams): Promise<ExportMonthlyPrescriptionsPdfResult> => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('La generación de PDF mensual requiere un navegador.');
  }

  const scope = collectMonthlyPrescriptionExport(records, selectedDateIso);
  if (scope.records.length === 0) {
    throw new Error('No hay recetas registradas para el mes seleccionado.');
  }

  document.getElementById(PRESCRIPTION_MONTHLY_PRINT_ROOT_ID)?.remove();
  document.getElementById(PRESCRIPTION_MONTHLY_PRINT_STYLE_ID)?.remove();

  const resolvedOptions = normalizeOptions(options);
  const authHeaders = PRESCRIPTION_PDF_IMAGE_QUALITY_PRESETS[resolvedOptions.imageQuality]
    ? await resolveCurrentUserAuthHeaders().catch(() => ({}))
    : {};
  const imageAssets = await mapWithConcurrency(
    scope.records,
    IMAGE_PROXY_MAX_CONCURRENT_REQUESTS,
    async record =>
      resolvePrintableImageAsset(
        resolveImageStoragePath(record),
        resolvedOptions.imageQuality,
        authHeaders
      )
  );
  const imageUrls = imageAssets.map(asset => asset.url);
  const optimizationFallbackCount = imageAssets.filter(asset => asset.optimizationFallback).length;
  const { root, style } = createPrescriptionMonthlyPrintDocument({
    imageUrls,
    options: resolvedOptions,
    scope,
  });

  const fileName = buildMonthlyPrescriptionPdfFileName(scope);
  const originalTitle = document.title;
  document.title = fileName;
  document.head.append(style);
  document.body.append(root);

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    root.remove();
    style.remove();
    imageAssets.forEach(asset => asset.revoke?.());
    document.title = originalTitle;
    window.removeEventListener('afterprint', cleanup);
  };

  window.addEventListener('afterprint', cleanup, { once: true });
  window.setTimeout(cleanup, PRINT_CLEANUP_TIMEOUT_MS);
  await waitForPrescriptionMonthlyPrintImages(root);
  window.setTimeout(() => {
    window.print();
  }, PRINT_TRIGGER_DELAY_MS);

  return { exportedCount: scope.records.length, fileName, optimizationFallbackCount };
};
