import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { createContext, type ReactNode } from 'react';
import { afterEach, vi } from 'vitest';
import { mockTestUser } from './setup';

afterEach(() => cleanup());

const mockStaffContextValue = {
  nursesList: ['Enfermera 1', 'Enfermera 2'],
  tensList: ['TENS 1', 'TENS 2'],
  professionalsCatalog: [],
  refreshNurses: vi.fn(),
  refreshTens: vi.fn(),
  saveNurses: vi.fn(),
  saveTens: vi.fn(),
};
vi.mock('@/context/StaffContext', () => ({
  StaffContext: createContext(undefined),
  StaffProvider: ({ children }: { children: ReactNode }) => children,
  useStaffContext: () => mockStaffContextValue,
}));

const mockStabilityRules = {
  isDateLocked: false,
  isDayShiftLocked: false,
  isNightShiftLocked: false,
  canEditField: vi.fn().mockReturnValue(true),
  canPerformActions: true,
  lockReason: undefined,
};
vi.mock('@/hooks/useStabilityRules', () => ({
  useStabilityRules: () => mockStabilityRules,
}));

const mockAuthContextValue = {
  currentUser: mockTestUser,
  authorizedUser: mockTestUser,
  role: 'viewer' as string,
  isLoading: false,
  isAuthenticated: true,
  isEditor: false,
  isViewer: true,
  isFirebaseConnected: true,
  signOut: vi.fn().mockResolvedValue(undefined),
};
vi.mock('@/context/AuthContext', () => ({
  // No provider by default: components that read the context directly see nobody signed in.
  AuthContext: createContext(undefined),
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => mockAuthContextValue,
}));

const mockAuditContextValue = {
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
  logEvent: vi.fn(),
  logViewEvent: vi.fn(),
  logDebouncedEvent: vi.fn(),
  fetchLogs: vi.fn().mockResolvedValue([]),
  userId: 'test-user-123',
};
vi.mock('@/context/AuditContext', () => ({
  AuditProvider: ({ children }: { children: ReactNode }) => children,
  useAuditContext: () => mockAuditContextValue,
}));

const mockVersionContextValue = {
  isOutdated: false,
  appVersion: 1,
  remoteVersion: 1,
  updateReason: 'current',
  runtimeContract: null,
  checkVersion: vi.fn(),
  checkRuntimeContract: vi.fn(),
  forceUpdate: vi.fn(),
};
vi.mock('@/context/VersionContext', () => ({
  VersionProvider: ({ children }: { children: ReactNode }) => children,
  useVersion: () => mockVersionContextValue,
}));

export { mockAuditContextValue, mockAuthContextValue };
