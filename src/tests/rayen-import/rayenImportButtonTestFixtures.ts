import React from 'react';
import { render, type RenderOptions } from '@testing-library/react';
import { vi } from 'vitest';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { RAYEN_EXTENSION_PROTOCOL_VERSION } from '@/features/rayen-import/bridge/extensionHealthBridge';
import type { RayenExtensionHealthState } from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import type { RayenFillProgress } from '@/features/rayen-import/hooks/useRayenFillStatus';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';

// Importar estas fixtures antes del botón para que Vitest registre sus dependencias.
const mocks = vi.hoisted(() => ({
  useDailyRecordRecord: vi.fn(),
  useRayenImport: vi.fn(),
  useRayenFillProgress: vi.fn(),
  useRayenExtensionHealth: vi.fn(),
  triggerImport: vi.fn(),
  confirm: vi.fn(),
  refreshHealth: vi.fn(),
}));

vi.mock('@/features/rayen-import/hooks/useRayenImport', () => ({
  useRayenImport: mocks.useRayenImport,
}));
vi.mock('@/features/rayen-import/hooks/useRayenFillStatus', () => ({
  useRayenFillProgress: mocks.useRayenFillProgress,
}));
vi.mock('@/features/rayen-import/hooks/useRayenExtensionHealth', () => ({
  useRayenExtensionHealth: mocks.useRayenExtensionHealth,
}));
vi.mock('@/features/rayen-import/components/RayenImportPreviewModal', () => ({
  RayenImportPreviewModal: () => null,
}));

export { mocks };

const DailyRecordProviderCompat = DailyRecordProvider as React.ComponentType<{
  value: React.ComponentProps<typeof DailyRecordProvider>['value'];
  children?: React.ReactNode;
}>;

export const RayenDailyRecordWrapper = ({ children }: { children: React.ReactNode }) =>
  React.createElement(
    DailyRecordProviderCompat,
    {
      value: createCensusTestDailyRecordValue({
        record: (mocks.useDailyRecordRecord() as DailyRecord | null | undefined) ?? null,
      }),
    },
    children
  );

export const renderRayenButton = (
  ui: React.ReactElement,
  options?: Omit<RenderOptions, 'queries'>
) => {
  const Inner = options?.wrapper as React.ComponentType<{ children?: React.ReactNode }> | undefined;
  const Wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(
      RayenDailyRecordWrapper,
      null,
      Inner ? React.createElement(Inner, null, children) : children
    );
  return render(ui, { ...options, wrapper: Wrapper });
};

export const createRayenImportState = (overrides: Record<string, unknown> = {}) => ({
  mode: 'preview',
  // Explícito siempre: sin política confirmada no hay sincronización posible,
  // y ningún caso de prueba debe heredar una confirmación que no declaró.
  policyStatus: 'ready',
  policyBlockReason: null,
  execution: null,
  diff: null,
  isPreviewOpen: false,
  result: null,
  error: null,
  staffingProposal: null,
  isStaffingProposalBusy: false,
  staffingProposalError: null,
  triggerImport: mocks.triggerImport,
  confirm: mocks.confirm,
  cancel: vi.fn(),
  confirmStaffingProposal: vi.fn(),
  dismissStaffingProposal: vi.fn(),
  ...overrides,
});

export const resetRayenButton = (healthOverrides: Partial<RayenExtensionHealthState> = {}) => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.useDailyRecordRecord.mockReturnValue({});
  mocks.useRayenImport.mockReturnValue(createRayenImportState());
  mocks.useRayenFillProgress.mockReturnValue({
    running: false,
    done: 0,
    total: 0,
    errors: 0,
    lastCompletedAt: null,
    outcome: 'idle',
    attemptId: 0,
    staffingOutcome: 'idle',
    staleAtMs: null,
  } satisfies RayenFillProgress);
  const health: RayenExtensionHealthState = {
    connection: 'ready',
    report: {
      version: '0.48.61',
      protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
      capabilities: ['sync-preflight-verification'],
      checkedAt: '2026-07-14T05:00:00.000Z',
      fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
      gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
    },
    message: 'Extensión Eloísa v0.48.61 operativa.',
    canSync: true,
    ...healthOverrides,
  };
  mocks.refreshHealth.mockResolvedValue(health);
  mocks.useRayenExtensionHealth.mockReturnValue({ ...health, refresh: mocks.refreshHealth });
};
