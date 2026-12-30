import 'fake-indexeddb/auto';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { afterEach, vi } from 'vitest';
import { wrapConsoleForOperationalNoise } from '@/tests/utils/operationalConsoleNoiseFilter';

// DOM matchers and React cleanup are only needed by suites with a document.
// Keep persistence/auth fixtures below available in both jsdom and Node.
if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest');
  const { cleanup } = await import('@testing-library/react');
  afterEach(() => cleanup());
}

wrapConsoleForOperationalNoise(['log', 'warn', 'error', 'info', 'debug']);

// Lightweight Web Storage double available before module evaluation in both Node and jsdom.
const createStorageMock = () => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) =>
      Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null
    ),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value.toString();
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
    get length() {
      return Object.keys(store).length;
    },
    key: vi.fn((index: number) => Object.keys(store)[index] || null),
  };
};

Object.defineProperty(globalThis, 'localStorage', {
  value: createStorageMock(),
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, 'sessionStorage', {
  value: createStorageMock(),
  configurable: true,
  writable: true,
});

class MockWorker {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
}
Object.defineProperty(globalThis, 'Worker', {
  value: MockWorker,
  configurable: true,
  writable: true,
});

const mockUser = {
  uid: 'test-user-123',
  email: 'test@hospital.cl',
  displayName: 'Test User',
  getIdToken: vi.fn().mockResolvedValue('mock-token'),
};

const mockAuth = {
  currentUser: null as typeof mockUser | null,
  onAuthStateChanged: vi.fn((callback: (user: typeof mockUser | null) => void) => {
    callback(null);
    return vi.fn();
  }),
  signInWithEmailAndPassword: vi.fn().mockResolvedValue({ user: mockUser }),
  signOut: vi.fn().mockResolvedValue(undefined),
  onIdTokenChanged: vi.fn(() => vi.fn()),
};

const mockDoc = {
  id: 'mock-doc-id',
  data: () => ({}),
  exists: () => true,
};

const mockFirestore = {
  collection: vi.fn(() => ({
    doc: vi.fn(() => ({
      get: vi.fn().mockResolvedValue(mockDoc),
      set: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      onSnapshot: vi.fn(() => vi.fn()),
    })),
    add: vi.fn().mockResolvedValue({ id: 'new-doc-id' }),
    where: vi.fn(() => ({
      get: vi.fn().mockResolvedValue({ docs: [] }),
      onSnapshot: vi.fn(() => vi.fn()),
    })),
  })),
  doc: vi.fn(() => ({
    get: vi.fn().mockResolvedValue(mockDoc),
    set: vi.fn().mockResolvedValue(undefined),
    update: vi.fn().mockResolvedValue(undefined),
    onSnapshot: vi.fn(() => vi.fn()),
  })),
};

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  auth: mockAuth,
  db: mockFirestore,
  storage: {},
  functions: {},
  getStorageInstance: vi.fn().mockResolvedValue({}),
  getFunctionsInstance: vi.fn().mockResolvedValue({}),
  getRegionalFunctionsInstance: vi.fn().mockResolvedValue({}),
  activateFirebaseAppCheckIfConfigured: vi.fn().mockResolvedValue(null),
  firebaseReady: Promise.resolve({ auth: mockAuth, db: mockFirestore }),
  mountConfigWarning: () => {},
}));

vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => mockAuth),
  onAuthStateChanged: vi.fn((_auth, callback) => {
    callback(null);
    return vi.fn();
  }),
  signInWithEmailAndPassword: vi.fn().mockResolvedValue({ user: mockUser }),
  signOut: vi.fn().mockResolvedValue(undefined),
  onIdTokenChanged: vi.fn(() => vi.fn()),
  GoogleAuthProvider: class {
    static credential = vi.fn();
    setCustomParameters = vi.fn();
  },
  signInAnonymously: vi.fn().mockResolvedValue({ user: { uid: 'anon-123', isAnonymous: true } }),
  signInWithPopup: vi.fn().mockResolvedValue({ user: mockUser }),
  signInWithRedirect: vi.fn().mockResolvedValue(undefined),
  getRedirectResult: vi.fn().mockResolvedValue(null),
  browserPopupRedirectResolver: { type: 'POPUP_REDIRECT_RESOLVER' },
  createUserWithEmailAndPassword: vi.fn().mockResolvedValue({ user: mockUser }),
}));

vi.mock('firebase/firestore', () => {
  const mockSnap = {
    id: 'mock-doc-id',
    data: () => ({}),
    exists: () => true,
    get: (_field: string) => undefined,
  };

  class MockTimestamp {
    constructor(
      public seconds: number,
      public nanoseconds: number
    ) {}
    static now() {
      return new MockTimestamp(Math.floor(Date.now() / 1000), 0);
    }
    static fromDate(date: Date) {
      return new MockTimestamp(Math.floor(date.getTime() / 1000), 0);
    }
    toDate() {
      return new Date(this.seconds * 1000);
    }
    toMillis() {
      return this.seconds * 1000;
    }
    toISOString() {
      return this.toDate().toISOString();
    }
  }

  class MockFieldValue {
    constructor(public readonly kind: string) {}
  }

  return {
    collection: vi.fn(() => ({ id: 'mock-collection' })),
    doc: vi.fn(() => ({ id: 'mock-doc-path' })),
    getDoc: vi.fn().mockResolvedValue(mockSnap),
    getDocFromServer: vi.fn().mockResolvedValue(mockSnap),
    getCountFromServer: vi.fn().mockResolvedValue({ data: () => ({ count: 0 }) }),
    getDocs: vi.fn().mockResolvedValue({ docs: [], empty: true, size: 0 }),
    getDocsFromServer: vi.fn().mockResolvedValue({
      docs: [],
      empty: true,
      size: 0,
      metadata: { fromCache: false },
    }),
    setDoc: vi.fn().mockResolvedValue(undefined),
    updateDoc: vi.fn().mockResolvedValue(undefined),
    deleteDoc: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(() => ({})),
    where: vi.fn(() => ({})),
    onSnapshot: vi.fn(() => vi.fn(() => {})),
    orderBy: vi.fn(() => ({})),
    limit: vi.fn(() => ({})),
    startAfter: vi.fn(() => ({})),
    FieldValue: MockFieldValue,
    serverTimestamp: vi.fn(() => new MockFieldValue('serverTimestamp')),
    increment: vi.fn((n: number) => new MockFieldValue(`increment:${n}`)),
    Timestamp: MockTimestamp,
    runTransaction: vi.fn(),
    getFirestore: vi.fn(() => ({})),
    writeBatch: vi.fn(() => ({
      set: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      commit: vi.fn().mockResolvedValue(undefined),
    })),
  };
});

vi.mock('firebase/storage', () => ({
  getStorage: vi.fn(() => ({})),
  ref: vi.fn(() => ({
    fullPath: 'mock-path',
    name: 'mock-file',
  })),
  uploadBytes: vi.fn().mockResolvedValue({}),
  getBlob: vi.fn().mockResolvedValue(new Blob(['mock'], { type: 'application/octet-stream' })),
  getDownloadURL: vi.fn().mockResolvedValue('https://mock-download-url.com'),
  listAll: vi.fn().mockResolvedValue({ prefixes: [], items: [] }),
  deleteObject: vi.fn().mockResolvedValue(undefined),
  getMetadata: vi.fn().mockResolvedValue({
    customMetadata: {},
    timeCreated: new Date().toISOString(),
    size: 1024,
  }),
}));

const mockAuditService = {
  logAuditEvent: vi.fn(),
  logThrottledViewEvent: vi.fn(),
  flushAuditConnectionOutbox: vi.fn().mockResolvedValue(undefined),
  writeAuditConnectionEntry: vi.fn().mockResolvedValue(undefined),
  getAuditLogsInRange: vi.fn().mockResolvedValue([]),
  getAuditLogsByIds: vi.fn().mockResolvedValue([]),
  getAuditLogs: vi.fn().mockResolvedValue([]),
  getAuditLogsForDate: vi.fn().mockResolvedValue([]),
};
vi.mock('@/services/admin/auditService', () => mockAuditService);

// The audit connection tracker writes through Firestore; tests opt into it explicitly.
vi.mock('@/services/admin/auditSession/auditConnectionRuntime', () => ({
  beginCurrentAuditConnection: vi.fn().mockResolvedValue(undefined),
  touchCurrentAuditConnection: vi.fn().mockResolvedValue(undefined),
  markCurrentAuditConnectionOffline: vi.fn(),
  markCurrentAuditConnectionOnline: vi.fn().mockResolvedValue(undefined),
  endCurrentAuditConnection: vi.fn().mockResolvedValue(undefined),
}));

const globalDailyRecordRepositoryPortMock = {
  getForDate: vi.fn().mockResolvedValue(null),
  getForDateWithMeta: vi.fn().mockResolvedValue({ record: null }),
  getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
  getLocalForDate: vi.fn().mockResolvedValue(null),
  getLocalForDateWithMeta: vi.fn().mockResolvedValue({
    record: null,
    hasPendingWrites: false,
    hasPendingWritesForDate: false,
    writeState: 'none',
  }),
  adoptAuthoritativeRecord: vi.fn(async record => record),
  delete: vi.fn(),
  getPreviousDayWithMeta: vi.fn(),
  save: vi.fn().mockResolvedValue({
    date: '2026-01-01',
    savedHere: true,
    state: 'confirmed',
    localCopy: 'current',
  }),
  subscribeDetailed: vi.fn(() => () => {}),
  initializeDay: vi.fn(),
  getAvailableDates: vi.fn().mockResolvedValue([]),
  getMonthRecords: vi.fn().mockResolvedValue([]),
  copyPatientToDateDetailed: vi.fn().mockResolvedValue({
    sourceDate: '2026-01-01',
    targetDate: '2026-01-02',
    outcome: 'clean',
    sourceBedId: 'R1',
    targetBedId: 'R2',
    sourceCompatibilityIntensity: 'none',
    sourceMigrationRulesApplied: [],
  }),
  updatePartial: vi.fn().mockResolvedValue({
    date: '2026-01-01',
    savedHere: true,
    state: 'confirmed',
    localCopy: 'current',
  }),
} satisfies Record<keyof DailyRecordRepositoryPort, ReturnType<typeof vi.fn>>;

vi.mock('@/application/ports/dailyRecordPort', () => ({
  defaultDailyRecordReadPort: globalDailyRecordRepositoryPortMock,
  defaultDailyRecordWritePort: {
    updatePartial: globalDailyRecordRepositoryPortMock.updatePartial,
    save: globalDailyRecordRepositoryPortMock.save,
    delete: globalDailyRecordRepositoryPortMock.delete,
  },
  defaultDailyRecordRepositoryPort: globalDailyRecordRepositoryPortMock,
}));

const IS_DOM_TEST_ENVIRONMENT = typeof document !== 'undefined';

const mockStaffContextValue = {
  nursesList: ['Enfermera 1', 'Enfermera 2'],
  tensList: ['TENS 1', 'TENS 2'],
  professionalsCatalog: [],
  refreshNurses: vi.fn(),
  refreshTens: vi.fn(),
  saveNurses: vi.fn(),
  saveTens: vi.fn(),
};

const mockStabilityRules = {
  isDateLocked: false,
  isDayShiftLocked: false,
  isNightShiftLocked: false,
  canEditField: vi.fn().mockReturnValue(true),
  canPerformActions: true,
  lockReason: undefined,
};

const mockAuthSession = {
  signOut: vi.fn(),
  onAuthSessionStateChange: vi.fn(cb => {
    cb({ status: 'unauthenticated', user: null });
    return () => {};
  }),
  getCurrentAuthSessionState: vi.fn(() => ({ status: 'unauthenticated', user: null })),
  resolveCurrentAuthSessionState: vi.fn().mockResolvedValue({
    status: 'unauthenticated',
    user: null,
  }),
};
vi.mock('@/services/auth/authSession', () => mockAuthSession);

const mockAuthContextValue = {
  currentUser: mockUser,
  authorizedUser: mockUser,
  role: 'viewer' as string,
  isLoading: false,
  isAuthenticated: true,
  isEditor: false,
  isViewer: true,
  isFirebaseConnected: true,
  signOut: vi.fn().mockResolvedValue(undefined),
};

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

const mockVersionContextValue = {
  isOutdated: false,
  appVersion: 1,
  remoteVersion: 1,
  updateReason: 'current',
  runtimeContract: null,
  availableBuildUpdate: null,
  isApplyingBuildUpdate: false,
  checkVersion: vi.fn(),
  checkRuntimeContract: vi.fn(),
  dismissBuildUpdate: vi.fn(),
  applyBuildUpdate: vi.fn().mockResolvedValue(undefined),
  forceUpdate: vi.fn(),
};

// Pure Node domain/repository/script suites never mount React UI trees: only register React
// context/hook defaults when a DOM environment is active so Node tests run against real modules.
if (IS_DOM_TEST_ENVIRONMENT) {
  vi.doMock('@/context/StaffContext', async () => ({
    StaffContext: (await import('react')).createContext(undefined),
    StaffProvider: ({ children }: { children: React.ReactNode }) => children,
    useStaffContext: () => mockStaffContextValue,
  }));
  vi.doMock('@/hooks/useStabilityRules', () => ({
    useStabilityRules: () => mockStabilityRules,
  }));
  vi.doMock('@/context/AuthContext', async () => ({
    // No provider by default: components that read the context directly see nobody signed in.
    AuthContext: (await import('react')).createContext(undefined),
    AuthProvider: ({ children }: { children: React.ReactNode }) => children,
    useAuth: () => mockAuthContextValue,
  }));
  vi.doMock('@/context/AuditContext', () => ({
    AuditProvider: ({ children }: { children: React.ReactNode }) => children,
    useAuditContext: () => mockAuditContextValue,
  }));
  vi.doMock('@/context/VersionContext', () => ({
    VersionProvider: ({ children }: { children: React.ReactNode }) => children,
    useVersion: () => mockVersionContextValue,
  }));
}

export { mockAuditContextValue, mockAuthContextValue };
