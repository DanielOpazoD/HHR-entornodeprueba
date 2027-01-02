import {
  render,
  renderHook,
  type RenderHookOptions,
  type RenderOptions,
} from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { AuditContext, useAuditContext, type AuditContextValue } from '@/context/AuditContext';

export const createTestAuditValue = (
  overrides: Partial<AuditContextValue> = {}
): AuditContextValue => ({
  logPatientAdmission: vi.fn(),
  logPatientDischarge: vi.fn(),
  logPatientTransfer: vi.fn(),
  logPatientCleared: vi.fn(),
  logDailyRecordDeleted: vi.fn(),
  logDailyRecordCreated: vi.fn(),
  logHandoffNovedadesModified: vi.fn(),
  logPatientView: vi.fn(),
  logClinicalDocumentCreated: vi.fn(),
  logClinicalDocumentEdited: vi.fn(),
  logClinicalDocumentDeleted: vi.fn(),
  logViewEvent: vi.fn(),
  logEvent: vi.fn(),
  logDebouncedEvent: vi.fn(),
  fetchLogs: vi.fn().mockResolvedValue([]),
  userId: 'synthetic-audit-user@test.local',
  ...overrides,
});

export type TestAuditSource = AuditContextValue | (() => AuditContextValue);

type Wrapper = NonNullable<RenderOptions['wrapper']>;

/** `src/tests/setup.ts` doubles AuditContext in DOM tests, and that double ignores providers. */
const AssertAuditReachesContext = ({ expected }: { expected: AuditContextValue }) => {
  if (useAuditContext() !== expected) {
    throw new Error(
      "Add vi.unmock('@/context/AuditContext') to this test: useAuditContext is still mocked"
    );
  }
  return null;
};

export const createAuditWrapper = (audit: TestAuditSource, Inner: Wrapper = React.Fragment) =>
  function AuditTestWrapper({ children }: { children: React.ReactNode }) {
    const value = typeof audit === 'function' ? audit() : audit;
    return (
      <AuditContext.Provider value={value}>
        <AssertAuditReachesContext expected={value} />
        <Inner>{children}</Inner>
      </AuditContext.Provider>
    );
  };

export const createAuditRenderHook =
  (audit: TestAuditSource, Inner?: Wrapper) =>
  <Result, Props>(callback: (props: Props) => Result, options?: RenderHookOptions<Props>) =>
    renderHook(callback, {
      ...options,
      wrapper: createAuditWrapper(audit, options?.wrapper ?? Inner),
    });

export const createAuditRender =
  (audit: TestAuditSource, Inner?: Wrapper) =>
  (element: React.ReactElement, options?: Omit<RenderOptions, 'queries'>) =>
    render(element, { ...options, wrapper: createAuditWrapper(audit, options?.wrapper ?? Inner) });
