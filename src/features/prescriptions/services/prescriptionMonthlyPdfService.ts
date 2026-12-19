import { resolvePrescriptionImageDownloadUrl } from '@/features/prescriptions/services/prescriptionStorageImageService';
import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { mapWithConcurrency } from '@/utils/concurrency';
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
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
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

let activePrintCleanup: (() => void) | null = null;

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

  const isCurrentSession = sessionEpochGuard();
  activePrintCleanup?.();
  document.getElementById(PRESCRIPTION_MONTHLY_PRINT_ROOT_ID)?.remove();
  document.getElementById(PRESCRIPTION_MONTHLY_PRINT_STYLE_ID)?.remove();

  const resolvedOptions = normalizeOptions(options);
  const authHeaders = PRESCRIPTION_PDF_IMAGE_QUALITY_PRESETS[resolvedOptions.imageQuality]
    ? await resolveCurrentUserAuthHeaders().catch(() => ({}))
    : {};
  const createdRevokers: Array<() => void> = [];
  let imageAssets: PrintablePrescriptionImageAsset[];
  try {
    imageAssets = await mapWithConcurrency(
      scope.records,
      IMAGE_PROXY_MAX_CONCURRENT_REQUESTS,
      async record => {
        if (!isCurrentSession()) {
          throw new Error('La sesión cambió durante la generación del PDF mensual.');
        }
        const asset = await resolvePrintableImageAsset(
          resolveImageStoragePath(record),
          resolvedOptions.imageQuality,
          authHeaders
        );
        if (asset.revoke) createdRevokers.push(asset.revoke);
        return asset;
      }
    );
  } catch (error) {
    createdRevokers.forEach(revoke => revoke());
    throw error;
  }
  if (!isCurrentSession()) {
    createdRevokers.forEach(revoke => revoke());
    throw new Error('La sesión cambió durante la generación del PDF mensual.');
  }

  activePrintCleanup?.();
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
  let expiryTimerId: number | null = null;
  let triggerTimerId: number | null = null;
  let unsubscribeSession: (() => void) | null = null;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (activePrintCleanup === cleanup) activePrintCleanup = null;
    if (expiryTimerId !== null) window.clearTimeout(expiryTimerId);
    if (triggerTimerId !== null) window.clearTimeout(triggerTimerId);
    unsubscribeSession?.();
    root.remove();
    style.remove();
    imageAssets.forEach(asset => asset.revoke?.());
    document.title = originalTitle;
    window.removeEventListener('afterprint', cleanup);
  };
  activePrintCleanup = cleanup;
  unsubscribeSession = onSessionChange(cleanup);

  window.addEventListener('afterprint', cleanup, { once: true });
  expiryTimerId = window.setTimeout(cleanup, PRINT_CLEANUP_TIMEOUT_MS);
  await waitForPrescriptionMonthlyPrintImages(root);
  if (cleanedUp || !isCurrentSession()) {
    cleanup();
    return { exportedCount: 0, fileName, optimizationFallbackCount };
  }
  triggerTimerId = window.setTimeout(() => {
    if (cleanedUp || !isCurrentSession()) {
      cleanup();
      return;
    }
    window.print();
  }, PRINT_TRIGGER_DELAY_MS);

  return { exportedCount: scope.records.length, fileName, optimizationFallbackCount };
};
