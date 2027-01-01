// Shared strict type definitions for critical backend modules checked by functions/tsconfig.strict.json
// (functions/lib/daily-record/, functions/lib/accounts/, functions/lib/document-scanner/scanner*.js and their imports).

declare global {
  type JsonRecord = Record<string, unknown>;

  interface FirestoreTimestampLike {
    readonly seconds: number;
    readonly nanoseconds: number;
    toDate(): Date;
    toMillis(): number;
  }

  interface FirestoreTimestampStaticLike {
    now(): FirestoreTimestampLike;
    fromDate(date: Date): FirestoreTimestampLike;
    fromMillis(millis: number): FirestoreTimestampLike;
  }

  interface FirestoreFieldValueStaticLike {
    delete(): unknown;
    serverTimestamp(): unknown;
    increment(n: number): unknown;
    arrayUnion(...elements: unknown[]): unknown;
    arrayRemove(...elements: unknown[]): unknown;
  }

  interface FirestoreDocumentSnapshotLike<T = JsonRecord> {
    readonly id: string;
    readonly exists: boolean;
    readonly ref?: FirestoreDocumentRefLike;
    readonly createTime?: FirestoreTimestampLike;
    readonly updateTime?: FirestoreTimestampLike;
    readonly readTime?: FirestoreTimestampLike;
    data(): T | undefined;
    get?(fieldPath: string): unknown;
  }

  interface FirestoreQuerySnapshotLike<T = JsonRecord> {
    readonly empty: boolean;
    readonly size: number;
    readonly docs: Array<FirestoreDocumentSnapshotLike<T>>;
    forEach?(callback: (doc: FirestoreDocumentSnapshotLike<T>) => void): void;
  }

  interface FirestoreQueryLike {
    where(fieldPath: string, opStr: string, value: unknown): FirestoreQueryLike;
    orderBy(fieldPath: string, directionStr?: 'asc' | 'desc'): FirestoreQueryLike;
    limit(limit: number): FirestoreQueryLike;
    startAfter(...fieldValues: unknown[]): FirestoreQueryLike;
    select(...fields: string[]): FirestoreQueryLike;
    get(): Promise<FirestoreQuerySnapshotLike>;
  }

  interface FirestoreCollectionRefLike extends FirestoreQueryLike {
    readonly id: string;
    readonly path: string;
    doc(documentPath?: string): FirestoreDocumentRefLike;
    add(data: JsonRecord): Promise<FirestoreDocumentRefLike>;
  }

  interface FirestoreDocumentRefLike {
    readonly id: string;
    readonly path: string;
    readonly parent?: FirestoreCollectionRefLike;
    collection(collectionPath: string): FirestoreCollectionRefLike;
    get(): Promise<FirestoreDocumentSnapshotLike>;
    set(data: JsonRecord, options?: { merge?: boolean; mergeFields?: string[] }): Promise<unknown>;
    update(data: JsonRecord): Promise<unknown>;
    delete(): Promise<unknown>;
  }

  interface FirestoreTransactionLike {
    getAll<T extends FirestoreDocumentRefLike[]>(
      ...refs: T
    ): Promise<{ [K in keyof T]: FirestoreDocumentSnapshotLike }>;
    get(
      refOrQuery: FirestoreDocumentRefLike | FirestoreQueryLike
    ): Promise<FirestoreDocumentSnapshotLike & FirestoreQuerySnapshotLike>;
    set(
      ref: FirestoreDocumentRefLike,
      data: JsonRecord,
      options?: { merge?: boolean; mergeFields?: string[] }
    ): FirestoreTransactionLike | void;
    update(ref: FirestoreDocumentRefLike, data: JsonRecord): FirestoreTransactionLike | void;
    create(ref: FirestoreDocumentRefLike, data: JsonRecord): FirestoreTransactionLike | void;
    delete(ref: FirestoreDocumentRefLike): FirestoreTransactionLike | void;
  }

  interface FirestoreWriteBatchLike {
    set(
      ref: FirestoreDocumentRefLike,
      data: JsonRecord,
      options?: { merge?: boolean; mergeFields?: string[] }
    ): FirestoreWriteBatchLike | void;
    update(ref: FirestoreDocumentRefLike, data: JsonRecord): FirestoreWriteBatchLike | void;
    delete(ref: FirestoreDocumentRefLike): FirestoreWriteBatchLike | void;
    commit(): Promise<unknown>;
  }

  interface FirestoreLike {
    collection(collectionPath: string): FirestoreCollectionRefLike;
    doc(documentPath: string): FirestoreDocumentRefLike;
    batch(): FirestoreWriteBatchLike;
    runTransaction<T>(
      updateFunction: (transaction: FirestoreTransactionLike) => Promise<T>,
      options?: { readOnly?: boolean; readTime?: FirestoreTimestampLike }
    ): Promise<T>;
  }

  type FirestoreDatabaseLike = FirestoreLike | import('firebase-admin/firestore').Firestore;

  interface FirebaseAuthTokenLike {
    email?: string;
    email_verified?: boolean;
    role?: string;
    hhrAccountVersion?: number;
    auth_time?: number;
    firebase?: {
      sign_in_provider?: string;
    };
    [key: string]: unknown;
  }

  interface CallableAuthContextLike {
    uid: string;
    token?: FirebaseAuthTokenLike;
  }

  interface HttpRequestLike {
    method?: string;
    url?: string;
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
    query?: Record<string, unknown>;
    body?: unknown;
    get?(headerName: string): string | string[] | undefined;
    header?(headerName: string): string | string[] | undefined;
    socket?: { remoteAddress?: string };
    connection?: { remoteAddress?: string };
  }

  interface HttpResponseLike {
    status(code: number): HttpResponseLike;
    type(contentType: string): HttpResponseLike;
    json(body: unknown): unknown;
    send(body?: unknown): unknown;
    set(field: string | Record<string, string>, value?: string): HttpResponseLike;
    setHeader?(field: string, value: string | string[]): void;
    end(chunk?: unknown): unknown;
  }

  interface CallableContextLike {
    auth?: CallableAuthContextLike | null;
    rawRequest?: HttpRequestLike;
    app?: { appId?: string; token?: unknown } | null;
  }

  type ResolveRoleForEmailFn = (
    email: string | undefined,
    context?: CallableContextLike,
    options?: { bypassRolesCache?: boolean }
  ) => Promise<string | null | undefined>;

  interface FirebaseAuthUserRecordLike {
    uid: string;
    email?: string;
    displayName?: string;
    disabled?: boolean;
    customClaims?: Record<string, unknown>;
  }

  interface FirebaseAuthLike {
    getUser(uid: string): Promise<FirebaseAuthUserRecordLike>;
    getUserByEmail(email: string): Promise<FirebaseAuthUserRecordLike>;
    createUser(properties: JsonRecord): Promise<FirebaseAuthUserRecordLike>;
    updateUser(uid: string, properties: JsonRecord): Promise<FirebaseAuthUserRecordLike>;
    deleteUser(uid: string): Promise<void>;
    setCustomUserClaims(uid: string, claims: Record<string, unknown> | null): Promise<void>;
    revokeRefreshTokens(uid: string): Promise<void>;
  }

  interface StorageFileLike {
    name?: string;
    save(data: Buffer | Uint8Array | string, options?: JsonRecord): Promise<unknown>;
    download(): Promise<[Buffer]>;
    exists(): Promise<[boolean]>;
    delete(options?: JsonRecord): Promise<unknown>;
    getMetadata(): Promise<[JsonRecord]>;
    setMetadata(metadata: JsonRecord): Promise<[JsonRecord]>;
    getSignedUrl?(options: JsonRecord): Promise<[string]>;
    createReadStream?(): NodeJS.ReadableStream;
  }

  interface StorageBucketLike {
    name: string;
    file(path: string): StorageFileLike;
  }

  interface FirebaseStorageLike {
    bucket(name?: string): StorageBucketLike;
  }

  interface SyncContractInput {
    mutationId?: string;
    expectedVersion?: string;
    baseRevision?: number | string;
    changedPaths?: string[];
    clientId?: string;
    mutationIds?: string[];
    resolution?: string;
    [key: string]: unknown;
  }

  interface IntentionalBedClearInput {
    bedId: string;
    target?: 'bed' | 'clinicalCrib';
    confirmedLastUpdated?: string;
    confirmedOccupant?: JsonRecord;
    [key: string]: unknown;
  }

  interface SpecialtyIntentInput {
    kind: 'manual' | 'accept_ai';
    bedId: string;
    target?: 'patient' | 'clinicalCrib';
    episodeId?: string;
    value?: string;
    requestId?: string;
    [key: string]: unknown;
  }

  interface DailyRecordPatientDoc extends JsonRecord {
    bedId?: string;
    patientName?: string;
    rut?: string;
    documentType?: string;
    age?: string;
    pathology?: string;
    specialty?: string;
    status?: string;
    admissionDate?: string;
    admissionTime?: string;
    firstSeenDate?: string | null;
    clinicalEpisodeId?: string;
    isBlocked?: boolean;
    blockedReason?: string;
    bedMode?: string;
    hasCompanionCrib?: boolean;
    clinicalCrib?: DailyRecordPatientDoc | null;
    vitalSigns?: JsonRecord | null;
    vitalSignsHistory?: unknown[] | null;
    evaluationScores?: JsonRecord | null;
    devices?: unknown[];
    deviceDetails?: JsonRecord | null;
    deviceInstanceHistory?: unknown[];
    clinicalSyncCheckpoint?: JsonRecord | null;
    clinicalCarryover?: JsonRecord | null;
  }

  interface DailyRecordMetaDoc extends JsonRecord {
    revision?: number;
    updatedAt?: FirestoreTimestampLike | string;
    lastMutationId?: string;
    lastWriterClientId?: string;
    lastChangedPaths?: string[];
    fieldWrites?: JsonRecord;
  }

  interface DailyRecordDoc extends JsonRecord {
    date?: string;
    dateTimestamp?: number | null;
    lastUpdated?: FirestoreTimestampLike | string | number;
    beds?: Record<string, DailyRecordPatientDoc | undefined>;
    bedTypeOverrides?: Record<string, string | null | undefined>;
    discharges?: JsonRecord[];
    transfers?: JsonRecord[];
    cma?: JsonRecord[];
    clinicalDerivedLayout?: {
      version?: number;
      generation?: string;
    } | null;
    meta?: DailyRecordMetaDoc;
  }
}

export {};
