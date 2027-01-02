import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, FileSpreadsheet, LoaderCircle } from 'lucide-react';
import * as z from 'zod/mini';

import { useNotification } from '@/context/UIContext';
import {
  buildMedicalHandoffSpreadsheetRows,
  isExportableHandoffPatient,
  MEDICAL_HANDOFF_SPREADSHEET_MAX_ROWS,
  type MedicalHandoffSpreadsheetRow,
} from '@/features/handoff/controllers/medicalHandoffSpreadsheetController';
import {
  defaultFunctionsRuntime,
  type FunctionsRuntime,
} from '@/services/firebase-runtime/functionsRuntime';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { getErrorMessage } from '@/types/valueTypes';
import type { BedDefinition } from '@/types/domain/beds';
import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';

interface OpenMedicalHandoffSpreadsheetRequest {
  date: string;
  rows: MedicalHandoffSpreadsheetRow[];
}

const responseSchema = z.object({
  spreadsheetUrl: z.url(),
  created: z.boolean(),
  rowCount: z.int().check(z.nonnegative()),
  date: z.string(),
  storageStatus: z._default(z.enum(['configured', 'created', 'recovered', 'unknown']), 'unknown'),
});

export type OpenMedicalHandoffSpreadsheetResult = z.infer<typeof responseSchema>;

export const createMedicalHandoffSpreadsheetService = (
  functionsRuntime: Pick<FunctionsRuntime, 'getFunctions'> &
    Partial<Pick<FunctionsRuntime, 'getRegionalFunctions'>> = defaultFunctionsRuntime
) => ({
  openOrCreate: async (
    payload: OpenMedicalHandoffSpreadsheetRequest
  ): Promise<OpenMedicalHandoffSpreadsheetResult> => {
    const rawData = await invokeSantiagoCallable<
      OpenMedicalHandoffSpreadsheetRequest,
      OpenMedicalHandoffSpreadsheetResult
    >(payload, {
      name: 'openMedicalHandoffSpreadsheetSantiago',
      runtime: functionsRuntime,
    });
    return responseSchema.parse(rawData);
  },
});

const spreadsheetService = createMedicalHandoffSpreadsheetService();
export const openOrCreateMedicalHandoffSpreadsheet = spreadsheetService.openOrCreate;

interface MedicalHandoffSpreadsheetActionProps {
  record: HandoffDailyRecordContract;
  visibleBeds: readonly BedDefinition[];
  professionalsCatalog: ProfessionalCatalogItem[];
  openSpreadsheet?: (payload: {
    date: string;
    rows: MedicalHandoffSpreadsheetRow[];
  }) => Promise<OpenMedicalHandoffSpreadsheetResult>;
}

export const MedicalHandoffSpreadsheetAction: React.FC<MedicalHandoffSpreadsheetActionProps> = ({
  record,
  visibleBeds,
  professionalsCatalog,
  openSpreadsheet = openOrCreateMedicalHandoffSpreadsheet,
}) => {
  const { success, error } = useNotification();
  const [isLoading, setIsLoading] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { date } = record;
  const hasPatients = visibleBeds.some(bed => isExportableHandoffPatient(record.beds[bed.id]));
  const buildRows = useCallback(
    () => buildMedicalHandoffSpreadsheetRows(record, visibleBeds, professionalsCatalog),
    [record, visibleBeds, professionalsCatalog]
  );
  const [opened, setOpened] = useState<{ source: typeof buildRows; url: string } | null>(null);

  // A late response must never supply the shortcut for a newer census.
  if (opened && opened.source !== buildRows) setOpened(null);
  const spreadsheetUrl = opened?.url;

  const handleOpen = async () => {
    if (spreadsheetUrl) {
      defaultBrowserWindowRuntime.open(spreadsheetUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const rows = buildRows();
    if (rows.length > MEDICAL_HANDOFF_SPREADSHEET_MAX_ROWS) {
      error(
        'No se pudo preparar la planilla',
        `Las camas ocupadas y cunas RN superan el máximo de ${MEDICAL_HANDOFF_SPREADSHEET_MAX_ROWS} filas.`
      );
      return;
    }

    const isCurrentSession = sessionEpochGuard();
    const pendingWindow = defaultBrowserWindowRuntime.open('about:blank', '_blank');
    if (pendingWindow) {
      pendingWindow.opener = null;
      pendingWindow.document.title = 'Preparando planilla de entrega...';
    }

    setIsLoading(true);
    try {
      const result = await openSpreadsheet({ date, rows });
      if (!isCurrentSession() || !mountedRef.current) {
        pendingWindow?.close();
        return;
      }
      setOpened({ source: buildRows, url: result.spreadsheetUrl });
      if (pendingWindow && !pendingWindow.closed) {
        pendingWindow.location.replace(result.spreadsheetUrl);
      }
      success(
        result.storageStatus === 'recovered'
          ? 'Planilla recuperada'
          : result.created
            ? 'Planilla creada'
            : 'Planilla abierta',
        result.storageStatus === 'recovered'
          ? 'HHR recuperó la carpeta institucional y dejó disponible la entrega médica.'
          : pendingWindow
            ? 'La entrega médica quedó disponible en Google Sheets.'
            : 'La planilla está lista. Pulsa “Abrir entrega de turno médica” para verla.'
      );
    } catch (caughtError) {
      pendingWindow?.close();
      if (!isCurrentSession() || !mountedRef.current) return;
      error(
        'No se pudo abrir la planilla',
        getErrorMessage(caughtError) ||
          'Revisa la configuración institucional e intenta nuevamente.'
      );
    } finally {
      if (mountedRef.current) setIsLoading(false);
    }
  };

  const label = isLoading
    ? 'Preparando...'
    : spreadsheetUrl
      ? 'Abrir entrega de turno médica'
      : 'Crear entrega de turno médica';
  const Icon = isLoading ? LoaderCircle : spreadsheetUrl ? ExternalLink : FileSpreadsheet;

  return (
    <button
      type="button"
      data-testid="medical-handoff-spreadsheet-button"
      data-census-menu-action
      onClick={() => void handleOpen()}
      disabled={isLoading || !hasPatients}
      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
      title={
        !hasPatients
          ? 'No hay pacientes para exportar'
          : 'Crear o abrir la planilla colaborativa de entrega médica'
      }
    >
      <Icon size={14} className={isLoading ? 'animate-spin' : undefined} />
      {label}
    </button>
  );
};
