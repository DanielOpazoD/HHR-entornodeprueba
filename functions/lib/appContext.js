const { HOSPITAL_CAPACITY, ensureFirebaseProjectRuntimeEnv } = require('./runtime/runtimeConfig');

/** @type {import('firebase-admin/app').App | null} */
let cachedApp = null;
/** @type {import('firebase-admin/auth').Auth | null} */
let cachedAuth = null;
/** @type {import('firebase-admin/firestore').Firestore | null} */
let cachedFirestore = null;
/** @type {import('firebase-admin/storage').Storage | null} */
let cachedStorage = null;
/** @type {typeof import('firebase-admin/firestore') | null} */
let cachedFirestoreModule = null;

const getAppInstance = () => {
  if (!cachedApp) {
    ensureFirebaseProjectRuntimeEnv();
    const { getApps, initializeApp } = require('firebase-admin/app');
    cachedApp = getApps()[0] || initializeApp();
  }
  return cachedApp;
};

const getFirestoreModule = () => {
  if (!cachedFirestoreModule) {
    cachedFirestoreModule = require('firebase-admin/firestore');
  }
  return cachedFirestoreModule;
};

const getAuthInstance = () => {
  if (!cachedAuth) {
    const { getAuth } = require('firebase-admin/auth');
    cachedAuth = getAuth(getAppInstance());
  }
  return cachedAuth;
};

const getFirestoreInstance = () => {
  if (!cachedFirestore) {
    // The policy guard and the handler must share the same first Firestore
    // initialization. Login and public settings use REST on isolated cold starts.
    const target = process.env.FUNCTION_TARGET?.trim();
    const useRest =
      !process.env.FIRESTORE_EMULATOR_HOST &&
      (target === 'signInWithRutSantiago' || target === 'eloisaExtensionPolicySantiago');
    const { getFirestore, initializeFirestore } = getFirestoreModule();
    cachedFirestore = useRest
      ? initializeFirestore(getAppInstance(), { preferRest: true })
      : getFirestore(getAppInstance());
  }
  return cachedFirestore;
};

const getStorageInstance = () => {
  if (!cachedStorage) {
    const { getStorage } = require('firebase-admin/storage');
    cachedStorage = getStorage(getAppInstance());
  }
  return cachedStorage;
};

module.exports = {
  get app() {
    return getAppInstance();
  },
  get auth() {
    return getAuthInstance();
  },
  get firestore() {
    return getFirestoreInstance();
  },
  get storage() {
    return getStorageInstance();
  },
  get FieldValue() {
    return getFirestoreModule().FieldValue;
  },
  get Timestamp() {
    return getFirestoreModule().Timestamp;
  },
  HOSPITAL_CAPACITY,
};
