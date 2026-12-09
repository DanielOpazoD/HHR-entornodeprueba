// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RAYEN_SYNC_FAILURE_REASONS, type RayenSyncFailureReason } from '@/types/domain/rayenSync';
import { classifyRayenSnapshotError } from '@/features/rayen-import/domain/rayenSnapshotErrorClassification';
import {
  getRayenImportErrorMessage,
  visibleErrorTechnicalDetail,
} from '@/features/rayen-import/hooks/rayenImportState';
import { RayenImportFlowStatus } from '@/features/rayen-import/components/RayenImportFlowStatus';
import { RayenImportPreviewModal } from '@/features/rayen-import/components/RayenImportPreviewModal';
import { RayenNursingShiftProposalModal } from '@/features/rayen-import/components/RayenNursingShiftProposalModal';
import { RayenSyncHistoryModal } from '@/features/rayen-import/components/RayenSyncHistoryModal';
import { RayenSyncQueueDetails } from '@/features/rayen-import/components/RayenSyncQueueDetails';
import { presentRayenSyncRecovery } from '@/features/rayen-import/components/rayenSyncRecoveryPresentation';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { NursingStaffingProposal } from '@/features/rayen-import/contracts/nursingShiftInference';
import type { RayenFillProgress } from '@/features/rayen-import/hooks/useRayenFillStatus';
import { STRUCTURAL_PERSIST_TIMEOUT_MESSAGE } from '@/features/rayen-import/hooks/rayenSnapshotPersistenceExecution';

/**
 * What a person reads in the sync box and its «Ver detalle»: calm wording, no technical source
 * text. Words of breakdown and raw browser/SDK phrases stay out; the raw text is admin-only.
 */
const PERSON_FACING_FAILURE =
  /no se pud|no pudo|falló|fallaron|¡|\balerta\b|\berror (?:al|de|en|desconocido)\b|failed to fetch|networkerror|load failed|\btimeout\b|\bsnapshot\b/i;

const WRAP =
  'No se pudo leer Rayen. Recarga la pestaña de Ficha Médico (Cmd+R) para activar la extensión y reintenta. Detalle: ';

/**
 * Real extension texts per cause. Keyed by every failure reason of the domain type, so a new
 * reason fails to compile until someone decides how the capture classifier words it.
 */
const CAPTURE_SAMPLES = {
  ficha_medico_unavailable: [
    'No hay una pestaña de Rayen (Ficha Médico) abierta. Ábrela e inicia sesión.',
    `${WRAP}La sesión clínica de Eloísa no está disponible. Inicia sesión y reintenta.`,
  ],
  snapshot_error: [
    'Ficha Médico y Gestión de Camas no corresponden al mismo establecimiento.',
    `${WRAP}500 en /encounter/list/filter`,
    `${WRAP}TypeError: Cannot read properties of undefined (reading 'id')`,
    '',
  ],
  snapshot_timeout: [
    `${WRAP}Tiempo de espera agotado (Ficha Médico).`,
    'La pestaña de Gestión de Camas no respondió dentro del tiempo esperado.',
  ],
  gestion_camas_unavailable: [
    'Falló la descarga del reporte: Failed to fetch',
    'La sesión de Gestión de Camas venció.',
  ],
  snapshot_network_error: [
    `${WRAP}Failed to fetch`,
    `${WRAP}HTTP 503`,
    'NetworkError when attempting to fetch resource.',
  ],
  ficha_medico_stale: [
    `${WRAP}Recarga la pestaña de Ficha Médico (Cmd+R): el lector cargado es de una versión anterior de la extensión.`,
  ],
  // Not produced by the capture classifier: health and apply paths word these, and the tone test
  // walks their labels and recovery notices.
  extension_unavailable: [],
  extension_incompatible: [],
  apply_failed: [],
  apply_unauthorized: [],
  apply_conflict: [],
} satisfies Record<RayenSyncFailureReason, readonly string[]>;

const rawDetailOf = (sample: string): string =>
  sample.startsWith(WRAP) ? sample.slice(WRAP.length) : sample;

const classifiedCaptures = () => [
  ...RAYEN_SYNC_FAILURE_REASONS.flatMap(reason =>
    CAPTURE_SAMPLES[reason].map(sample => ({
      reason,
      raw: rawDetailOf(sample),
      classified: classifyRayenSnapshotError(sample),
    }))
  ),
  ...(['ficha_main_relay', 'ficha_tab_relay'] as const).map(stage => ({
    reason: 'snapshot_timeout' as RayenSyncFailureReason,
    raw: '',
    classified: classifyRayenSnapshotError('texto de la extensión 123', stage),
  })),
];

const fill = {
  running: false,
  outcome: 'idle',
  attemptId: 0,
  done: 0,
  total: 0,
  errors: 0,
  lastCompletedAt: null,
  staffingOutcome: 'idle',
} as unknown as RayenFillProgress;

const renderFailedDetail = (error: string, technicalDetail?: string) => {
  const view = render(
    <RayenImportFlowStatus
      diff={null}
      fill={fill}
      error={error}
      hasPersistedSync={false}
      executionStage={{ type: 'failed' }}
      targetDate="2026-11-13"
      technicalDetail={technicalDetail}
    />
  );
  fireEvent.click(screen.getByText('Ver detalle'));
  const text = screen.getByTestId('rayen-import-error').textContent ?? '';
  view.unmount();
  return text;
};

describe('sync box detail wording', () => {
  it('words every capture cause as a calm remedy and keeps the source text apart', () => {
    const captures = classifiedCaptures();
    expect(new Set(captures.map(capture => capture.reason)).size).toBeGreaterThanOrEqual(6);
    for (const { reason, raw, classified } of captures) {
      expect(classified.reason, raw).toBe(reason);
      expect(classified.message, raw).not.toMatch(PERSON_FACING_FAILURE);
      expect(classified.message, raw).not.toContain('Detalle');
      if (raw) {
        expect(classified.message, raw).not.toContain(raw);
        expect(classified.technicalDetail, raw).toBe(raw);
      }
    }
  });

  it('shows a person the remedy in «Ver detalle», and the source text only when it is passed', () => {
    for (const { raw, classified } of classifiedCaptures()) {
      const personDetail = renderFailedDetail(classified.message);
      expect(personDetail, raw).toBe(`Ver detalle${classified.message}`);
      expect(personDetail, raw).not.toMatch(PERSON_FACING_FAILURE);
    }
    const network = classifyRayenSnapshotError(`${WRAP}Failed to fetch`);
    expect(renderFailedDetail(network.message, network.technicalDetail)).toContain(
      'Detalle técnico: Failed to fetch'
    );
  });

  it('keeps the reload instruction for a person when the open list belongs to another session', () => {
    const foreignList = classifyRayenSnapshotError(
      `${WRAP}La lista abierta no corresponde a la identidad clínica actual. Recarga Eloísa.`
    );
    const personDetail = renderFailedDetail(foreignList.message);
    expect(personDetail).toContain('Recarga Eloísa y vuelve a sincronizar.');
    expect(personDetail).not.toMatch(PERSON_FACING_FAILURE);
    expect(personDetail).not.toContain('identidad clínica');
  });

  it('gives the source text only to an administrator, and only next to the message it explains', () => {
    const network = classifyRayenSnapshotError(`${WRAP}Failed to fetch`);
    const state = {
      error: network.message,
      errorTechnicalDetail: { message: network.message, detail: network.technicalDetail! },
    };
    expect(visibleErrorTechnicalDetail(state, false)).toBeNull();
    expect(visibleErrorTechnicalDetail(state, true)).toBe('Failed to fetch');
    expect(
      visibleErrorTechnicalDetail({ ...state, error: 'Otro mensaje posterior.' }, true)
    ).toBeNull();
  });

  it('turns a dropped connection into a remedy and keeps written messages intact', () => {
    expect(getRayenImportErrorMessage(new TypeError('Failed to fetch'))).not.toMatch(
      PERSON_FACING_FAILURE
    );
    expect(getRayenImportErrorMessage({ code: 'functions/unavailable', message: 'x' })).toBe(
      'La conexión se cortó antes de terminar. Vuelve a sincronizar cuando haya conexión.'
    );
    expect(getRayenImportErrorMessage(new Error('Otro motivo escrito'))).toBe(
      'Otro motivo escrito'
    );
    const timeout = Object.assign(new Error(STRUCTURAL_PERSIST_TIMEOUT_MESSAGE), {
      name: 'TimeoutError',
    });
    expect(getRayenImportErrorMessage(timeout)).toBe(
      'El guardado del censo superó los 90 s. Reintenta; si ya se guardó, la próxima sincronización lo confirmará.'
    );
  });
});

const DIALOG_FAILURE = new RegExp(
  `${PERSON_FACING_FAILURE.source}|\\berror\\b|\\bfallas?\\b|\\bfallidas?\\b`,
  'i'
);

const ALARM_CLASS = /\b[a-z:-]*(?:red|rose|amber|orange|yellow)-\d{2,3}\b/g;

const renderedAlarmClasses = (
  root: ParentNode,
  isAllowedClinicalNode: (element: Element) => boolean = () => false
): string[] =>
  Array.from(root.querySelectorAll('*')).flatMap(element => {
    if (isAllowedClinicalNode(element)) return [];
    const className =
      typeof element.className === 'string'
        ? element.className
        : (element.getAttribute('class') ?? '');
    const matches = className.match(ALARM_CLASS);
    return matches ? [`${element.tagName.toLowerCase()}: ${matches.join(' ')}`] : [];
  });

describe('sync dialogs rendered calm tone', () => {
  it('renders RayenSyncHistoryModal with review recovery notice and calm wording/classes', () => {
    const partialEvent = {
      id: 'sync-calm-partial',
      startedAt: '2026-11-13T14:00:00Z',
      by: 'Operador de prueba',
      status: 'partial' as const,
      failureReason: 'ficha_medico_stale' as const,
      coverage: {
        total: 3,
        completed: 2,
        errors: 1,
        sourceErrors: 1,
        completedAt: '2026-11-13T14:00:25Z',
        issues: [
          { bedId: 'R1', source: 'devices' as const, reason: 'source_unavailable' as const },
        ],
      },
    };
    const recovery = presentRayenSyncRecovery(partialEvent, 'ready', false, false);
    const view = render(
      <RayenSyncHistoryModal
        isOpen
        onClose={vi.fn()}
        recovery={recovery}
        recoveryBusy={false}
        onRecoveryAction={vi.fn()}
        history={[partialEvent]}
      />
    );
    fireEvent.click(screen.getByText('Qué quedó pendiente en la información clínica'));
    const dialog = screen.getByRole('dialog');
    expect(screen.getByTestId('rayen-sync-recovery-notice')).toHaveAttribute('data-tone', 'review');
    expect(renderedAlarmClasses(dialog)).toEqual([]);
    expect(dialog.textContent ?? '').not.toMatch(DIALOG_FAILURE);
    view.unmount();
  });

  it('renders RayenImportPreviewModal without alarm colors or breakdown wording', () => {
    const previewDiff: CensusImportDiff = {
      admissions: [],
      updates: [],
      moves: [],
      discharges: [
        {
          bedId: 'H2C1',
          rut: '10.000.134-9',
          patientName: 'Paciente Egresado',
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          verification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'confirmed',
            hospitalDischarge: 'confirmed',
          },
        },
      ],
      pendingAdministrativeDischarges: [
        {
          bedId: 'H5C1',
          rut: '10.000.108-K',
          patientName: 'Paciente Pendiente',
          signal: 'clinical-closure',
          verification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'not-detected',
            hospitalDischarge: 'not-detected',
          },
        },
      ],
      conflicts: [
        {
          code: 'occupied-local-bed',
          bedId: 'R2',
          rut: '12.345.678-5',
          patientName: 'Paciente Conflicto',
          reason: 'El paciente figura en otra cama en Eloísa.',
        },
      ],
      unchangedCount: 4,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 1,
        pendingAdministrativeDischarges: 1,
        conflicts: 1,
        unchanged: 4,
      },
    };
    const calmError = classifyRayenSnapshotError(`${WRAP}Failed to fetch`).message;
    const view = render(
      <RayenImportPreviewModal
        isOpen
        diff={previewDiff}
        error={calmError}
        targetDate="2026-11-13"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(renderedAlarmClasses(dialog)).toEqual([]);
    expect(dialog.textContent ?? '').not.toMatch(DIALOG_FAILURE);
    view.unmount();
  });

  it('renders RayenNursingShiftProposalModal with calm tone (only the day-shift sun icon uses amber)', () => {
    const proposal: NursingStaffingProposal = {
      censusDate: '2026-11-13',
      day: {
        names: ['Ana Pérez'],
        candidates: [
          {
            name: 'Ana Pérez',
            records: 3,
            patients: 2,
            activeHours: 3,
            score: 20,
            hasShiftChange: true,
            catalogMatched: true,
          },
        ],
        ignoredBoundaryRecords: 1,
        ignoredBoundaryEvidence: [
          {
            name: 'Claudia Saliente',
            role: 'Enfermera(o)',
            recordedAt: '2026-11-13T08:35:00',
            source: 'vital-signs',
            boundary: 'day_start',
          },
        ],
        ambiguous: false,
      },
      night: {
        names: ['Berta Soto'],
        candidates: [
          {
            name: 'Berta Soto',
            records: 2,
            patients: 2,
            activeHours: 2,
            score: 16,
            hasShiftChange: false,
            catalogMatched: false,
          },
        ],
        ignoredBoundaryRecords: 0,
        ambiguous: false,
      },
    };
    const view = render(
      <>
        <div id="rayen-nursing-shift-slot" />
        <RayenNursingShiftProposalModal
          proposal={proposal}
          isBusy={false}
          error={null}
          onConfirm={vi.fn()}
          onCancel={vi.fn()}
        />
      </>
    );
    const dialog = screen.getByRole('dialog');
    expect(
      renderedAlarmClasses(
        dialog,
        element =>
          element.tagName.toLowerCase() === 'svg' && element.classList.contains('text-amber-500')
      )
    ).toEqual([]);
    expect(dialog.textContent ?? '').not.toMatch(DIALOG_FAILURE);
    view.unmount();
  });

  it('renders RayenSyncQueueDetails with non-alarm action weight for stopped sends and calm wording', () => {
    const view = render(
      <RayenSyncQueueDetails
        stats={{
          pending: 1,
          failed: 1,
          conflict: 1,
          retrying: 1,
          acked: 0,
          oldestPendingAgeMs: 15_000,
          readState: 'unavailable',
        }}
        operations={[
          {
            id: 101,
            type: 'UPDATE_DAILY_RECORD',
            status: 'PENDING',
            retryCount: 0,
            timestamp: 1,
            key: 'daily:2026-11-13',
          },
          {
            id: 102,
            type: 'UPDATE_DAILY_RECORD',
            status: 'FAILED',
            retryCount: 1,
            timestamp: 2,
            key: 'daily:2026-11-13',
            lastErrorCategory: 'authorization',
            lastErrorCode: 'functions/permission-denied',
          },
          {
            id: 103,
            type: 'UPDATE_DAILY_RECORD',
            status: 'CONFLICT',
            retryCount: 0,
            timestamp: 3,
            key: 'daily:2026-11-12',
            lastErrorCategory: 'conflict',
          },
        ]}
        working={false}
        refresh={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const details = screen.getByTestId('rayen-local-sync-details');
    fireEvent.click(details.querySelector('summary')!);
    expect(renderedAlarmClasses(details)).toEqual([]);
    expect(details.textContent ?? '').not.toMatch(DIALOG_FAILURE);
    view.unmount();
  });
});
