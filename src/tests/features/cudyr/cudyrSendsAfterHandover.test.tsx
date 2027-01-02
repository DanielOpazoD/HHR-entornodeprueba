// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSessionOwner } from '@/services/session/sessionStorageTransition';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import { CudyrCensusApprovalButton } from '@/features/cudyr/components/CudyrCensusApprovalButton';
import { CudyrMovementsDialog } from '@/features/cudyr/components/CudyrMovementsDialog';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';

const p = vi.hoisted(() => ({
  runtime: vi.fn(),
  sent: vi.fn(),
  firebaseUser: null as { uid: string; getIdToken: ReturnType<typeof vi.fn> } | null,
  nextCallableError: null as unknown,
  onCallableError: null as (() => void) | null,
}));
vi.unmock('@/context/AuthContext');
const render = createAuthRender(
  createTestAuthValue({ role: 'admin', currentUser: createTestAuthUser({ uid: 'synthetic-a' }) })
);
vi.mock('@/services/cudyr/cudyrCensusApproval', () => ({
  prepareCudyrCensusApproval: async () => [{ date: '2026-10-01', fingerprint: 'synthetic-a' }],
}));
// The transport records BOTH HHR's admitted owner and Firebase Auth's live UID on transmit.
vi.mock('firebase/functions', () => ({
  httpsCallable:
    (_runtime: unknown, name: string) =>
    async (payload: { kind?: string; operationId?: string; clinicalEpisodeId?: string }) => {
      if (name === 'readCudyrHistorySantiago') return { data: { review: null } };
      if (p.nextCallableError) {
        const err = p.nextCallableError;
        p.nextCallableError = null;
        const hook = p.onCallableError;
        p.onCallableError = null;
        hook?.();
        throw err;
      }
      p.sent(name, payload.kind, getSessionOwner(), p.firebaseUser?.uid ?? null);
      if (payload.kind === 'correct-discharge') {
        return {
          data: {
            success: true,
            persisted: true,
            correction: {
              clinicalEpisodeId: payload.clinicalEpisodeId,
              operationId: payload.operationId,
              revision: 1,
            },
          },
        };
      }
      return { data: { persisted: true, status: 'recorded', id: 'synthetic' } };
    },
}));

const A = 'user:synthetic-a';
const B = 'user:synthetic-b';

const dischargeRow: CudyrReportRow = {
  key: '2026-10-02:episode:ep-handover',
  date: '2026-10-02',
  clinicalEpisodeId: 'ep-handover',
  authorityDate: '2026-10-02',
  episodeInDailyCensus: true,
  patientName: 'Paciente Handover Sintético',
  firstName: 'Paciente',
  lastName: 'Handover',
  secondLastName: 'Sintético',
  rut: '11111111-1',
  documentType: 'RUT',
  diagnosis: 'Diagnóstico sintético',
  diagnosisCode: '',
  identitySource: 'Censo HHR',
  identitySourceDate: '2026-10-02',
  admissionDate: '2026-10-01',
  admissionTime: '08:00',
  hospitalAdmissionAt: '2026-10-01T08:00:00-05:00',
  hospitalAdmissionSource: 'Censo HHR',
  evaluationCapturedAt: '',
  bedId: 'R1',
  bedName: 'R1',
  service: 'MQ',
  specialty: 'Medicina',
  group: 'intermedia',
  modality: 'hospitalizacion',
  eligibility: 'elegible',
  eligibilityReason: 'Elegible',
  contextSource: 'daily_census',
  referenceAt: '2026-10-03T01:00:00-05:00',
  cudyrStatus: 'registrado',
  evaluation: null,
  evaluationCount: 0,
  lastCaptureAt: '',
  lastPersistedAt: '',
  captureActor: '',
  captureId: '',
  sourceRunId: '',
  dailyCudyrSavedAt: '',
  dailyCudyrSavedBy: '',
  medicalEpicrisisStatus: '',
  nursingEpicrisisStatus: '',
  epicrisisRegisteredAt: '',
  movements: [],
  bedHistory: [],
  warnings: [],
};

const prepareDischargeDraftAsA = () => {
  render(
    <CudyrMovementsDialog
      row={dischargeRow}
      canOpenDischarge
      canSubmitDischarge
      onClose={() => {}}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
  fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
    target: { value: '2026-10-02' },
  });
  fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
    target: { value: 'Verificación de salida sintética' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  return screen.getByRole('button', { name: 'Guardar alta real' });
};

/** Starts the approval flow as A and holds the write's Functions preparation until `during` has run. */
const confirmApprovalAs = async (during: () => void) => {
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => (entered = resolve));
  const held = new Promise<void>(resolve => (release = resolve));
  // The approval first reads its verified context; its write is the second preparation.
  p.runtime.mockResolvedValueOnce({});
  p.runtime.mockImplementationOnce(async () => {
    entered();
    await held;
    return {};
  });
  const data = { from: '2026-10-01', to: '2026-10-31' } as CudyrReportDataset;
  render(<CudyrCensusApprovalButton data={data} onApproved={() => {}} />);
  fireEvent.click(screen.getByText('Aprobar censo reconstruido'));
  fireEvent.click(screen.getByText('Confirmar cierre oficial'));
  await waiting;
  await act(async () => {
    during();
    release();
    await new Promise(resolve => setTimeout(resolve, 10));
  });
};

beforeEach(() => {
  p.runtime.mockReset().mockResolvedValue({});
  vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(p.runtime);
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockImplementation(() => p.firebaseUser as never);
  p.sent.mockClear();
  p.nextCallableError = null;
  p.onCallableError = null;
  p.firebaseUser = { uid: 'synthetic-a', getIdToken: vi.fn().mockResolvedValue('token-a') };
  admitSyntheticSession(A, 'generation-a');
});
afterEach(() => {
  cleanup();
  clearSyntheticSession();
  vi.restoreAllMocks();
  p.firebaseUser = null;
  p.nextCallableError = null;
  p.onCallableError = null;
});

describe('what A confirmed in CUDYR never leaves once the browser holds B', () => {
  it('approval: A still signed in, the write leaves once in A’s name', async () => {
    await confirmApprovalAs(() => {});
    expect(p.sent.mock.calls).toEqual([
      ['archiveCudyrHistorySantiago', 'save-verified-context', A, 'synthetic-a'],
    ]);
  });

  it('approval: B signs in while the write is being prepared, nothing leaves', async () => {
    await confirmApprovalAs(() => {
      admitSyntheticSession(B, 'generation-b');
      cleanup();
    });
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: A still signed in, the write leaves once in A’s name', async () => {
    const save = prepareDischargeDraftAsA();
    await act(async () => {
      fireEvent.click(save);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(p.sent.mock.calls).toEqual([
      ['archiveCudyrHistorySantiago', 'correct-discharge', A, 'synthetic-a'],
    ]);
  });

  it('actual discharge: B is admitted before React rerenders and submit is clicked, nothing leaves', async () => {
    const save = prepareDischargeDraftAsA();
    // Handover and submit happen in the same synchronous turn before React flushes useSessionEpoch.
    await act(async () => {
      admitSyntheticSession(B, 'generation-b');
      fireEvent.click(save);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: B signs in while Functions preparation is awaiting, nothing leaves', async () => {
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>(resolve => (entered = resolve));
    const held = new Promise<void>(resolve => (release = resolve));
    p.runtime.mockImplementationOnce(async () => {
      entered();
      await held;
      return {};
    });
    const save = prepareDischargeDraftAsA();
    fireEvent.click(save);
    await waiting;
    await act(async () => {
      admitSyntheticSession(B, 'generation-b');
      release();
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: Firebase Auth already switched to B while HHR still admits A, nothing leaves', async () => {
    const save = prepareDischargeDraftAsA();
    // Firebase Auth switched to B while HHR role resolution is still pending (admitted owner is still A).
    p.firebaseUser = { uid: 'synthetic-b', getIdToken: vi.fn().mockResolvedValue('token-b') };
    await act(async () => {
      fireEvent.click(save);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: Firebase Auth switches to B before unauthenticated token-refresh retry, nothing leaves', async () => {
    const tokenRefreshB = vi.fn().mockResolvedValue('token-b');
    p.nextCallableError = Object.assign(new Error('expired'), {
      code: 'functions/unauthenticated',
    });
    p.onCallableError = () => {
      // Firebase Auth switches to B right as attempt 1 fails with unauthenticated, before retry.
      p.firebaseUser = { uid: 'synthetic-b', getIdToken: tokenRefreshB };
    };
    const save = prepareDischargeDraftAsA();
    await act(async () => {
      fireEvent.click(save);
      await new Promise(resolve => setTimeout(resolve, 25));
    });
    expect(tokenRefreshB).not.toHaveBeenCalled();
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: Firebase Auth signs out while HHR still admits A, nothing leaves', async () => {
    const save = prepareDischargeDraftAsA();
    p.firebaseUser = null;
    await act(async () => {
      fireEvent.click(save);
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(p.sent).not.toHaveBeenCalled();
  });

  it('actual discharge: opening with missing Firebase Auth disables save and blocks dispatch', () => {
    p.firebaseUser = null;
    const save = prepareDischargeDraftAsA();
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(p.sent).not.toHaveBeenCalled();
  });
});
