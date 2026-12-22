import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { rayenSourceStateLabel } from '@/features/rayen-import/components/RayenConnectionMonitor';
import { listQuarantinedOperations } from '@/features/rayen-import/components/localSyncPresentation';
import { buildRayenSyncBarViewModel } from '@/features/rayen-import/components/rayenSyncBarViewModel';
import type { RayenSyncBarViewModelInput } from '@/features/rayen-import/components/rayenSyncBarViewModel';
import { rayenFailureReasonLabel } from '@/features/rayen-import/components/rayenSyncPresentation';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from '@/features/rayen-import/components/syncTone';
import type { RayenSyncStage } from '@/features/rayen-import/workflow/rayenSyncExecutionState';
import type { RayenExtensionConnectionState } from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import { RAYEN_SYNC_FAILURE_REASONS } from '@/types/domain/rayenSync';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('syncTone', () => {
  const ALARM_COLOR = /\b[a-z:-]*(?:red|rose|amber|orange|yellow)-\d{2,3}\b/;
  const FAILURE_WORDING = /error|falló|alerta|¡|no se pudo/i;

  const fill: RayenSyncBarViewModelInput['fill'] = {
    staleAtMs: null,
    running: false,
    outcome: 'idle',
    attemptId: 0,
    done: 0,
    total: 0,
    errors: 0,
    lastCompletedAt: null,
    staffingOutcome: 'idle',
  };
  const barInput = (
    overrides: Partial<RayenSyncBarViewModelInput>
  ): RayenSyncBarViewModelInput => ({
    diff: null,
    fill,
    error: null,
    hasPersistedSync: false,
    targetDate: '2026-11-13',
    now: Date.parse('2026-11-13T15:00:00Z'),
    ...overrides,
  });
  const coverage = (errors: number) => ({
    total: 8,
    completed: 8 - errors,
    errors,
    sourceErrors: 0,
    completedAt: '2026-11-13T14:00:00.000Z',
  });

  const stages: RayenSyncStage[] = [
    { type: 'preparing_context' },
    { type: 'capturing' },
    { type: 'planning_structure' },
    { type: 'awaiting_review' },
    { type: 'needs_review', scope: 'structure' },
    { type: 'needs_review', scope: 'post_commit' },
    { type: 'persisting_structure' },
    { type: 'syncing_clinical' },
    { type: 'complete' },
    { type: 'partial', retry: 'clinical_only' },
    { type: 'failed' },
    { type: 'cancelled' },
  ];

  const inputs: RayenSyncBarViewModelInput[] = [
    barInput({}),
    barInput({
      hasPersistedSync: true,
      persistedSync: { status: 'complete', coverage: coverage(0), at: '2026-11-13T13:00:00Z' },
    }),
    barInput({ fill: { ...fill, running: true, outcome: 'running', done: 2, total: 8 } }),
    barInput({ error: 'La política aún se está cargando.' }),
    barInput({
      hasPersistedSync: true,
      persistedSync: { status: 'applied', coverage: coverage(0) },
    }),
    barInput({ hasPersistedSync: true, persistedSync: { status: 'partial' } }),
    barInput({
      hasPersistedSync: true,
      persistedSync: { status: 'partial', coverage: coverage(1) },
    }),
    ...stages.map(executionStage => barInput({ executionStage })),
  ];

  const connections: RayenExtensionConnectionState[] = [
    'checking',
    'ready',
    'degraded',
    'blocked',
    'incompatible',
    'offline',
  ];

  it('reserva el énfasis para envíos detenidos sin usar colores de alarma', () => {
    for (const classes of [...Object.values(SYNC_TONE), ...Object.values(SYNC_TONE_INFO_VARIANT)])
      for (const value of Object.values(classes)) expect(value).not.toMatch(ALARM_COLOR);
    expect(SYNC_TONE.action.surface).toContain('border-2');
    expect(SYNC_TONE.action.text).toContain('font-semibold');
  });

  it('mantiene mensajes serenos en la barra, las conexiones y los motivos de revisión', () => {
    const labels = [
      ...inputs.map(input => buildRayenSyncBarViewModel(input).label),
      ...connections.flatMap(connection => [
        rayenSourceStateLabel(connection, false, false, 'fichaMedico'),
        rayenSourceStateLabel(connection, true, false, 'gestionCamas'),
      ]),
      rayenSourceStateLabel('ready', true, true),
      ...RAYEN_SYNC_FAILURE_REASONS.map(reason => rayenFailureReasonLabel(reason)),
    ];
    for (const label of labels) {
      expect(label.trim()).not.toBe('');
      expect(label).not.toMatch(FAILURE_WORDING);
    }
  });

  it('labels stopped sends with what happened, never as a bare error', () => {
    const labels = (['conflict', 'authorization', 'validation', 'network', 'unknown'] as const).map(
      category =>
        listQuarantinedOperations([
          {
            id: 1,
            type: 'UPDATE_DAILY_RECORD',
            status: 'FAILED',
            key: 'daily:2026-11-13',
            lastErrorCategory: category,
            retryCount: 1,
            timestamp: 1,
          },
        ])[0].categoryLabel
    );
    for (const label of labels) expect(label).not.toMatch(FAILURE_WORDING);
  });
});

describe('syslabHhrContentBridgeExtension', () => {
  const source = readHhrBridgeSource('contenido/content-hhr-syslab.js');

  const runtimeTypes = {
    SYSLAB_STATUS_REQUEST: 'RAYEN_SYSLAB_STATUS_REQUEST',
    SYSLAB_LOGIN_OPEN_REQUEST: 'RAYEN_SYSLAB_LOGIN_OPEN_REQUEST',
    LAB_SEARCH_REQUEST: 'RAYEN_LAB_SEARCH_REQUEST',
    LAB_DETAILS_REQUEST: 'RAYEN_LAB_DETAILS_REQUEST',
    LAB_PDF_OPEN_REQUEST: 'RAYEN_LAB_PDF_OPEN_REQUEST',
    LAB_PDF_BUNDLE_DOWNLOAD_REQUEST: 'RAYEN_LAB_PDF_BUNDLE_DOWNLOAD_REQUEST',
    LAB_PDF_BUNDLE_PROGRESS: 'RAYEN_LAB_PDF_BUNDLE_PROGRESS',
  };

  const createHarness = (sendMessage = vi.fn(async () => ({ ok: true }))) => {
    let onMessage:
      | ((event: { source: unknown; origin?: string; data: Record<string, unknown> }) => void)
      | undefined;
    let onRuntimeMessage: ((message: Record<string, unknown>) => void) | undefined;
    const postMessage = vi.fn();
    const windowObject = {
      location: { origin: 'http://localhost:3000' },
      removeEventListener: () => undefined,
      addEventListener: vi.fn((type: string, listener: typeof onMessage) => {
        if (type === 'message') onMessage = listener;
      }),
      postMessage,
    };
    const context = vm.createContext({
      window: windowObject,
      chrome: {
        runtime: {
          id: 'current-extension',
          sendMessage,
          onMessage: {
            addListener: vi.fn((listener: typeof onRuntimeMessage) => {
              onRuntimeMessage = listener;
            }),
          },
        },
      },
      HhrRayenMessageContract: { types: runtimeTypes },
    });
    vm.runInContext(source, context, { filename: 'contenido/content-hhr-syslab.js' });
    return { onMessage, onRuntimeMessage, postMessage, sendMessage, windowObject };
  };

  describe('HHR Syslab content bridge', () => {
    it('forwards only the patient-free verification flag for a local probe', async () => {
      const { onMessage, sendMessage, windowObject } = createHarness();
      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_SYSLAB_STATUS_REQUEST',
          reqId: 'probe-1',
          verifyNetwork: true,
          rutBody: '11111111',
          url: 'https://other.example/',
        },
      });
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_SYSLAB_STATUS_REQUEST',
          verifyNetwork: true,
        })
      );
    });
    it.each(['http://localhost:3000', 'http://localhost:3001', 'https://testinghhr.netlify.app'])(
      'installs on the trusted HHR origin %s',
      origin => {
        const addEventListener = vi.fn();
        const context = vm.createContext({
          window: { location: { origin }, addEventListener, removeEventListener: () => undefined },
          chrome: { runtime: { id: 'current-extension', onMessage: { addListener: vi.fn() } } },
          HhrRayenMessageContract: { types: runtimeTypes },
        });

        vm.runInContext(source, context, { filename: 'contenido/content-hhr-syslab.js' });
        expect(addEventListener).toHaveBeenCalledWith('message', expect.any(Function));
      }
    );

    it('installs only on trusted HHR origins', () => {
      const addEventListener = vi.fn();
      const context = vm.createContext({
        window: {
          location: { origin: 'http://localhost:4000' },
          addEventListener,
          removeEventListener: () => undefined,
        },
        HhrRayenMessageContract: { types: runtimeTypes },
      });

      vm.runInContext(source, context, { filename: 'contenido/content-hhr-syslab.js' });
      expect(addEventListener).not.toHaveBeenCalled();
    });

    it('forwards the RUT body without exposing a direct Syslab URL', async () => {
      const sendMessage = vi.fn(async () => ({
        ok: true,
        data: [{ id: '43091284', link: 'hhr-syslab-extension://batch/id/exam/43091284' }],
      }));
      const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_SYSLAB_SEARCH_REQUEST',
          reqId: 'syslab-search-1',
          rutBody: '28555149',
        },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_LAB_SEARCH_REQUEST',
          rutBody: '28555149',
          rutDisplay: '',
        })
      );
      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'HHR_RAYEN_SYSLAB_SEARCH_RESULT',
            reqId: 'syslab-search-1',
            response: expect.objectContaining({ ok: true }),
          }),
          'http://localhost:3000'
        )
      );
    });

    it('asks the extension worker to open its own Syslab credential window', async () => {
      const { onMessage, postMessage, sendMessage, windowObject } = createHarness();

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: { type: 'HHR_RAYEN_SYSLAB_LOGIN_OPEN_REQUEST', reqId: 'login-open-1' },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({ type: 'RAYEN_SYSLAB_LOGIN_OPEN_REQUEST' })
      );
      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          {
            type: 'HHR_RAYEN_SYSLAB_LOGIN_OPEN_RESULT',
            reqId: 'login-open-1',
            response: { ok: true },
          },
          'http://localhost:3000'
        )
      );
    });

    it('rejects oversized detail requests instead of silently truncating them', async () => {
      const { onMessage, sendMessage, windowObject } = createHarness();
      const batchId = '123e4567-e89b-12d3-a456-426614174000';
      const links = Array.from(
        { length: 30 },
        (_, index) => `hhr-syslab-extension://batch/${batchId}/exam/${43090000 + index}`
      );

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: { type: 'HHR_RAYEN_SYSLAB_DETAILS_REQUEST', reqId: 'details-1', links },
      });

      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(sendMessage).toHaveBeenCalledWith({
        type: 'RAYEN_LAB_DETAILS_REQUEST',
        batchId: '',
        examIds: [],
      });
    });

    it('opens only an opaque report locator through the extension viewer', async () => {
      const { onMessage, sendMessage, windowObject } = createHarness();
      const batchId = '123e4567-e89b-12d3-a456-426614174000';

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_SYSLAB_PDF_REQUEST',
          reqId: 'pdf-1',
          link: `hhr-syslab-extension://batch/${batchId}/exam/43091284`,
        },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_LAB_PDF_OPEN_REQUEST',
          batchId,
          examId: '43091284',
        })
      );
    });

    it('downloads selected opaque locators only when they belong to one batch', async () => {
      const { onMessage, sendMessage, windowObject } = createHarness();
      const batchId = '123e4567-e89b-12d3-a456-426614174000';

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: {
          type: 'HHR_RAYEN_SYSLAB_PDF_BUNDLE_REQUEST',
          reqId: 'pdf-bundle-1',
          links: [
            `hhr-syslab-extension://batch/${batchId}/exam/43091284`,
            `hhr-syslab-extension://batch/${batchId}/exam/43091285`,
          ],
        },
      });

      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: 'RAYEN_LAB_PDF_BUNDLE_DOWNLOAD_REQUEST',
          batchId,
          examIds: ['43091284', '43091285'],
          requestId: 'pdf-bundle-1',
        })
      );
    });

    it('forwards real bundle progress from the worker to the requesting HHR page', () => {
      const { onRuntimeMessage, postMessage } = createHarness();
      onRuntimeMessage?.({
        type: 'RAYEN_LAB_PDF_BUNDLE_PROGRESS',
        requestId: 'pdf-bundle-1',
        progress: { phase: 'validating', completed: 3, total: 15, pageCount: 6 },
      });

      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'HHR_RAYEN_SYSLAB_PDF_BUNDLE_PROGRESS',
          reqId: 'pdf-bundle-1',
          progress: { phase: 'validating', completed: 3, total: 15, pageCount: 6 },
        },
        'http://localhost:3000'
      );
    });

    it('reports downstream invalidation when its own relay is still current', async () => {
      const sendMessage = vi.fn(() => {
        throw new Error('Extension context invalidated.');
      });
      const { onMessage, postMessage, windowObject } = createHarness(sendMessage);

      onMessage?.({
        source: windowObject,
        origin: windowObject.location.origin,
        data: { type: 'HHR_RAYEN_SYSLAB_STATUS_REQUEST', reqId: 'status-1' },
      });

      await vi.waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            reqId: 'status-1',
            error: expect.stringContaining('La extensión se actualizó'),
          }),
          'http://localhost:3000'
        )
      );
    });
  });
});
