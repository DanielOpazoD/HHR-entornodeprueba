export interface EmulatorFirebaseBinding {
  getDb: () => unknown;
  getAuth: () => unknown;
  getStorage: () => unknown;
  getFunctions: () => unknown;
  getStorageInstance: () => Promise<unknown>;
  getFunctionsInstance: () => Promise<unknown>;
  getRegionalFunctionsInstance: () => Promise<unknown>;
  ensureFirestoreReady: () => Promise<void>;
  firebaseReady: Promise<unknown>;
  mountConfigWarning: () => void;
}

const createDefaultEmulatorFirebaseBinding = (): EmulatorFirebaseBinding => ({
  getDb: () => null,
  getAuth: () => null,
  getStorage: () => ({}),
  getFunctions: () => ({}),
  getStorageInstance: async () => ({}),
  getFunctionsInstance: async () => ({}),
  getRegionalFunctionsInstance: async () => ({}),
  ensureFirestoreReady: async () => undefined,
  firebaseReady: Promise.resolve(),
  mountConfigWarning: () => {},
});

let currentBinding: EmulatorFirebaseBinding = createDefaultEmulatorFirebaseBinding();

export const setEmulatorFirebaseBinding = (overrides: Partial<EmulatorFirebaseBinding>): void => {
  currentBinding = {
    ...createDefaultEmulatorFirebaseBinding(),
    ...overrides,
  };
};

export const resetEmulatorFirebaseBinding = (): void => {
  currentBinding = createDefaultEmulatorFirebaseBinding();
};

export const createEmulatorFirebaseConfigMock = () => ({
  get db() {
    return currentBinding.getDb();
  },
  get auth() {
    return currentBinding.getAuth();
  },
  get storage() {
    return currentBinding.getStorage();
  },
  get functions() {
    return currentBinding.getFunctions();
  },
  get firebaseReady() {
    return currentBinding.firebaseReady;
  },
  ensureFirestoreReady: () => currentBinding.ensureFirestoreReady(),
  getStorageInstance: () => currentBinding.getStorageInstance(),
  getFunctionsInstance: () => currentBinding.getFunctionsInstance(),
  getRegionalFunctionsInstance: () => currentBinding.getRegionalFunctionsInstance(),
  activateFirebaseAppCheckIfConfigured: async () => null,
  mountConfigWarning: () => currentBinding.mountConfigWarning(),
});
