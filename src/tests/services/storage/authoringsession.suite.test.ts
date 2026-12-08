import {
  adoptStoredClinicalDerivedState,
  carriesClinicalDerivedLayout,
} from '@/domain/clinical-derived/clinicalDerivedWriteHygiene';
import { ensureDailyRecordClinicalEpisodeIds } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import {
  getStoredSessionOwnerKey,
  SESSION_CLEANUP_PENDING_KEY,
} from '@/services/session/sessionOwnerKey';
import {
  getSessionEpoch,
  getSessionGeneration,
  sessionEpochGuard,
} from '@/services/session/sessionStorageTransition';
import { isClinicalDerivedLayoutRegression } from '@/services/storage/clinicalDerivedImportGuard';
import {
  normalizeDailyRecordAuthorityError,
  shouldRetryDailyRecordAuthorityError,
} from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import {
  extractClinicalAuthorityPatch,
  shouldRouteClinicalAuthorityPatch,
} from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import { stripInheritedAuthorityRepair } from '@/services/storage/firestore/firestoreInheritedRepairSeparation';
import { ConcurrencyError } from '@/services/storage/firestore/firestoreWriteSupport';
import { classifySyncError } from '@/services/storage/syncErrorCatalog';
import {
  admitSyntheticSession,
  clearSyntheticSession,
  replaceStoredSessionOwner,
} from '@/tests/utils/syntheticSession';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('authoringSessionGuard', () => {
  /** The block each CUDYR, Rayen and staff operation copied before the guard (reference only). */
  const copiedBlock = () => {
    const owner = getStoredSessionOwnerKey(),
      generation = getSessionGeneration();
    return () => owner === getStoredSessionOwnerKey() && generation === getSessionGeneration();
  };

  const transitions = {
    unchanged: () => undefined,
    'a new sign-in (new generation)': () =>
      admitSyntheticSession('user:synthetic-b', 'generation-b'),
    'the same person signs in again': () =>
      admitSyntheticSession('user:synthetic-a', 'generation-a-returned'),
    'logged out and back in under the same generation': () => {
      clearSyntheticSession();
      admitSyntheticSession('user:synthetic-a', 'generation-a');
    },
    'another tab replaced the stored owner': () => replaceStoredSessionOwner('user:synthetic-b'),
    'a logout cleanup is pending': () =>
      localStorage.setItem(SESSION_CLEANUP_PENDING_KEY, 'cleanup'),
    'logged out': () => clearSyntheticSession(),
  } as const;

  // Columns: copied block, guardAuthoringSession().isCurrent(), sessionEpochGuard()().
  // The guard differs from the block only where written, on purpose: a pending logout cleanup may
  // already have cleared what the operation would write, and a logout followed by the same person and
  // generation is still a change (the guard keeps the epoch). The epoch belongs to this tab, so a
  // replacement in another tab does not move it until this tab admits it.
  const expected: Record<keyof typeof transitions, [boolean, boolean, boolean]> = {
    unchanged: [true, true, true],
    'a new sign-in (new generation)': [false, false, false],
    'the same person signs in again': [false, false, false],
    'logged out and back in under the same generation': [true, false, false],
    'another tab replaced the stored owner': [false, false, true],
    'a logout cleanup is pending': [true, false, true],
    'logged out': [false, false, false],
  };

  beforeEach(() => admitSyntheticSession('user:synthetic-a', 'generation-a'));
  afterEach(() => {
    localStorage.removeItem(SESSION_CLEANUP_PENDING_KEY);
    clearSyntheticSession();
  });

  describe('one session guard for asynchronous operations', () => {
    it.each(Object.keys(transitions) as Array<keyof typeof transitions>)(
      'answers like the copied block, except where written: %s',
      transition => {
        const block = copiedBlock();
        const guard = guardAuthoringSession();
        const epoch = sessionEpochGuard();
        transitions[transition]();
        expect([block(), guard.isCurrent(), epoch()]).toEqual(expected[transition]);
        if (expected[transition][1]) expect(() => guard.check()).not.toThrow();
        else expect(() => guard.check()).toThrow('La sesión cambió.');
      }
    );

    it('stops on abort before asking about the session, with the signal’s own reason', () => {
      const controller = new AbortController();
      const guard = guardAuthoringSession({
        signal: controller.signal,
        message: 'Vuelva a abrir.',
      });
      expect(guard.isCurrent()).toBe(true);
      controller.abort(new DOMException('superseded', 'AbortError'));
      expect(guard.isCurrent()).toBe(false);
      expect(() => guard.check()).toThrow('superseded');
    });

    it('shows the caller’s message when the session changed', () => {
      const guard = guardAuthoringSession({ message: 'La sesión cambió. Vuelva a abrir el mes.' });
      admitSyntheticSession('user:synthetic-b', 'generation-b');
      expect(() => guard.check()).toThrow('La sesión cambió. Vuelva a abrir el mes.');
    });

    it('guards the epoch a component rendered with: a change before its re-render already counts', () => {
      const rendered = getSessionEpoch();
      admitSyntheticSession('user:synthetic-b', 'generation-b');
      expect(sessionEpochGuard(rendered)()).toBe(false);
      expect(sessionEpochGuard()()).toBe(true);
    });

    it('keys remembered data by person and session, and by nobody when no one is admitted', () => {
      const guard = guardAuthoringSession();
      expect(authoringSessionScope(guard.session)).toBe('user:synthetic-a:generation-a');
      admitSyntheticSession('user:synthetic-b', 'generation-b');
      expect(authoringSessionScope()).toBe('user:synthetic-b:generation-b');
      expect(authoringSessionScope(guard.session)).toBe('user:synthetic-a:generation-a');
      clearSyntheticSession();
      expect(authoringSessionScope()).toBe('');
    });
  });
});

describe('clinicalDerivedWriteHygiene', () => {
  type Holder = Record<string, unknown>;
  type Day = Record<string, unknown> & { beds: Record<string, Holder> };

  const DATE = '2026-11-02';
  const marker = { version: 1, generation: 'gen_synthetic_a' };

  const moved = (label: string) => ({
    clinicalSyncCheckpoint: {
      version: 3,
      fingerprintVersion: 1,
      sources: { vitals: { watermark: label } },
    },
    vitalSignsHistory: [
      { recordedDate: DATE, recordedAt: `${DATE}T08:00:00`, heartRate: 80, author: label },
    ],
  });

  const patient = (
    clinicalEpisodeId: string | undefined,
    label: string,
    extra: Holder = {}
  ): Holder => ({
    patientName: `Paciente sintético ${label}`,
    rut: '11.111.111-1',
    documentType: 'RUT',
    ...(clinicalEpisodeId ? { clinicalEpisodeId } : {}),
    ...moved(label),
    ...extra,
  });

  const day = (beds: Record<string, Holder>, extra: Holder = {}): Day => ({
    date: DATE,
    lastUpdated: `${DATE}T10:00:00.000Z`,
    beds,
    ...extra,
  });

  const bed = (record: Day, bedId: string): Holder => record.beds[bedId];
  const crib = (record: Day, bedId: string): Holder => bed(record, bedId).clinicalCrib as Holder;

  describe('adoptStoredClinicalDerivedState · unmarked days are a no-op', () => {
    it('returns the very same record when neither side carries a marker', () => {
      const local = day({ R1: patient('ep_a', 'local') }, { meta: { revision: 2 } });
      const stored = day({ R1: patient('ep_a', 'stored') }, { meta: { revision: 9 } });
      expect(adoptStoredClinicalDerivedState(local, stored)).toBe(local);
      expect(adoptStoredClinicalDerivedState(local, undefined)).toBe(local);
    });

    it('strips a local marker when the day does not exist yet (create) and keeps everything else', () => {
      const local = day(
        { R1: patient('ep_a', 'local') },
        { clinicalDerivedLayout: marker, meta: { revision: 4 } }
      );
      const created = adoptStoredClinicalDerivedState(local, undefined);
      expect('clinicalDerivedLayout' in created).toBe(false);
      expect(created).toEqual({ ...day({ R1: patient('ep_a', 'local') }), meta: { revision: 4 } });
      expect(local.clinicalDerivedLayout).toEqual(marker);
    });

    it('never adds a marker to a stored unmarked day; its moved fields stay embedded as today', () => {
      const local = day({ R1: patient('ep_a', 'local') }, { clinicalDerivedLayout: marker });
      const written = adoptStoredClinicalDerivedState(
        local,
        day({ R1: patient('ep_a', 'stored') })
      );
      expect('clinicalDerivedLayout' in written).toBe(false);
      expect(bed(written, 'R1')).toEqual(patient('ep_a', 'local'));
    });

    it('drops a key left as undefined, which sanitizeForFirestore would write as null', () => {
      const local = { ...day({}), clinicalDerivedLayout: undefined };
      expect('clinicalDerivedLayout' in adoptStoredClinicalDerivedState(local, undefined)).toBe(
        false
      );
    });
  });

  describe('adoptStoredClinicalDerivedState · a pre-split local copy over a split stored day', () => {
    const stored = day(
      {
        // ep_a was split: its document holds the data, the day keeps nothing.
        R1: patient('ep_a', 'stored-a', {
          clinicalSyncCheckpoint: undefined,
          vitalSignsHistory: undefined,
        }),
        // ep_b is not split yet: its embedded copy is the only one.
        R2: {
          ...patient('ep_mother', 'stored-mother'),
          clinicalCrib: patient('ep_newborn', 'stored-newborn'),
        },
        R3: patient('ep_c', 'stored-c'),
      },
      { clinicalDerivedLayout: marker, meta: { revision: 7, lastMutationId: 'server-mutation' } }
    );
    const local = day(
      {
        R1: patient('ep_a', 'local-a'),
        R2: {
          ...patient('ep_mother', 'local-mother', { documentType: 'Pasaporte', rut: 'AB1234567' }),
          clinicalCrib: patient('ep_newborn', 'local-newborn'),
        },
        // ep_c moved from R3 (stored) to R4 (local); R3 now holds a new episode.
        R3: patient('ep_new', 'local-new'),
        R4: patient('ep_c', 'local-c'),
      },
      { meta: { revision: 3 } }
    );

    it('writes no local moved field and carries the stored marker and meta', () => {
      const written = adoptStoredClinicalDerivedState(local, stored);
      expect(written.clinicalDerivedLayout).toEqual(marker);
      expect(written.meta).toEqual({ revision: 7, lastMutationId: 'server-mutation' });
      // Every moved-field value left in the day comes from the stored copy.
      const movedValues = Object.values(written.beds)
        .flatMap(holder => [holder, holder.clinicalCrib as Holder | undefined])
        .filter((holder): holder is Holder => Boolean(holder))
        .flatMap(holder => [holder.clinicalSyncCheckpoint, holder.vitalSignsHistory])
        .filter(value => value !== undefined);
      expect(movedValues).toHaveLength(6);
      movedValues.forEach(value => expect(JSON.stringify(value)).toMatch(/"stored-/));
    });

    it('takes each episode’s moved fields from the stored day, wherever it sits', () => {
      const written = adoptStoredClinicalDerivedState(local, stored);
      // Split episode: nothing embedded stays nothing (the document wins on read).
      expect('vitalSignsHistory' in bed(written, 'R1')).toBe(false);
      expect('clinicalSyncCheckpoint' in bed(written, 'R1')).toBe(false);
      // Mother and newborn are distinct episodes; each keeps its own stored embedded copy.
      expect(bed(written, 'R2').vitalSignsHistory).toEqual(
        moved('stored-mother').vitalSignsHistory
      );
      expect(crib(written, 'R2').clinicalSyncCheckpoint).toEqual(
        moved('stored-newborn').clinicalSyncCheckpoint
      );
      // Matched by episode, not by bed: the moved episode brings its copy, the new one has none.
      expect(bed(written, 'R4').vitalSignsHistory).toEqual(moved('stored-c').vitalSignsHistory);
      expect('vitalSignsHistory' in bed(written, 'R3')).toBe(false);
    });

    it('leaves identity and every other local field alone (a passport stays a passport)', () => {
      const written = adoptStoredClinicalDerivedState(local, stored);
      expect(bed(written, 'R2')).toMatchObject({
        patientName: 'Paciente sintético local-mother',
        documentType: 'Pasaporte',
        rut: 'AB1234567',
        clinicalEpisodeId: 'ep_mother',
      });
      expect(written.lastUpdated).toBe(local.lastUpdated);
    });

    it('never mutates its inputs and never shares stored objects with the result', () => {
      const before = structuredClone({ local, stored });
      const written = adoptStoredClinicalDerivedState(local, stored);
      expect({ local, stored }).toEqual(before);
      (bed(written, 'R2').vitalSignsHistory as unknown[]).push('changed');
      (written.meta as Holder).revision = 99;
      expect({ local, stored }).toEqual(before);
    });

    it('treats a marker it does not understand as split and copies it verbatim', () => {
      const future = { version: 2, generation: 'gen_b', shards: 2 };
      const written = adoptStoredClinicalDerivedState(local, {
        ...stored,
        clinicalDerivedLayout: future,
      });
      expect(written.clinicalDerivedLayout).toEqual(future);
      expect('vitalSignsHistory' in bed(written, 'R1')).toBe(false);
    });

    it('matches an id stored twice only in its own slot, and a holder without id only its own patient', () => {
      const twice = day(
        {
          R1: patient('ep_dup', 'stored-r1'),
          R2: patient('ep_dup', 'stored-r2'),
          R5: patient(undefined, 'stored-r5'),
        },
        { clinicalDerivedLayout: marker }
      );
      const written = adoptStoredClinicalDerivedState(
        day({
          R1: patient('ep_dup', 'local-r1'),
          R3: patient('ep_dup', 'local-r3'),
          R5: patient(undefined, 'local-r5'),
          R6: patient(undefined, 'local-r6', { rut: '33.333.333-3' }),
        }),
        twice
      );
      expect(bed(written, 'R1').vitalSignsHistory).toEqual(moved('stored-r1').vitalSignsHistory);
      expect('vitalSignsHistory' in bed(written, 'R3')).toBe(false);
      expect(bed(written, 'R5').vitalSignsHistory).toEqual(moved('stored-r5').vitalSignsHistory);
      expect('vitalSignsHistory' in bed(written, 'R6')).toBe(false);
    });

    it('never hands an id-less stored patient’s copy to another patient or a cleared bed', () => {
      const storedY = day(
        { R1: patient(undefined, 'stored-y', { rut: '22.222.222-2' }) },
        { clinicalDerivedLayout: marker }
      );
      const other = adoptStoredClinicalDerivedState(
        day({ R1: patient(undefined, 'local-x', { rut: '33.333.333-3' }) }),
        storedY
      );
      expect(bed(other, 'R1')).not.toHaveProperty('vitalSignsHistory');
      expect(bed(other, 'R1')).not.toHaveProperty('clinicalSyncCheckpoint');
      const cleared = adoptStoredClinicalDerivedState(
        day({ R1: { patientName: '', rut: '' } }),
        storedY
      );
      expect(bed(cleared, 'R1')).toEqual({ patientName: '', rut: '' });
    });

    it('keeps the only copy of an id-less stored patient when the save backfilled a legacy id', () => {
      const identity = { rut: '22.222.222-2', admissionDate: '2026-11-01' };
      const stored = day(
        { R1: patient(undefined, 'stored-y', identity) },
        { clinicalDerivedLayout: marker }
      );
      // Every client save backfills a legacy id from the identity (dailyRecordPersistencePreparation).
      const local = ensureDailyRecordClinicalEpisodeIds(
        day({ R1: patient(undefined, 'local-y', identity) }) as never
      ) as Day;
      expect(bed(local, 'R1').clinicalEpisodeId).toMatch(/^legacy_ep_/);

      const written = adoptStoredClinicalDerivedState(local, stored);
      expect(bed(written, 'R1').vitalSignsHistory).toEqual(moved('stored-y').vitalSignsHistory);
      expect(bed(written, 'R1').clinicalSyncCheckpoint).toEqual(
        moved('stored-y').clinicalSyncCheckpoint
      );
    });

    it('ignores a blocked bed that kept a stale id, so the active episode still matches', () => {
      const stored = day(
        {
          R1: patient('ep_a', 'stored-a'),
          R5: { isBlocked: true, clinicalEpisodeId: 'ep_a' },
        },
        { clinicalDerivedLayout: marker }
      );
      const written = adoptStoredClinicalDerivedState(
        day({
          R2: patient('ep_a', 'local-a'),
          R5: { isBlocked: true, clinicalEpisodeId: 'ep_a', ...moved('local-blocked') },
        }),
        stored
      );
      expect(bed(written, 'R2').vitalSignsHistory).toEqual(moved('stored-a').vitalSignsHistory);
      expect(bed(written, 'R5')).toEqual({ isBlocked: true, clinicalEpisodeId: 'ep_a' });
    });

    it('drops the local meta when the stored split day has none', () => {
      const written = adoptStoredClinicalDerivedState(
        day({}, { meta: { revision: 3 } }),
        day({}, { clinicalDerivedLayout: marker })
      );
      expect(written).not.toHaveProperty('meta');
    });

    it('keeps a stored null marker as the rules see it: present, with the stored meta', () => {
      const written = adoptStoredClinicalDerivedState(local, {
        ...stored,
        clinicalDerivedLayout: null,
      });
      expect(written.clinicalDerivedLayout).toBeNull();
      expect(written.meta).toEqual(stored.meta);
      expect('vitalSignsHistory' in bed(written, 'R1')).toBe(false);
    });
  });

  describe('isClinicalDerivedLayoutRegression', () => {
    const localSplit = day(
      {},
      { clinicalDerivedLayout: marker, lastUpdated: `${DATE}T12:00:00.000Z` }
    );
    const otherGeneration = {
      clinicalDerivedLayout: { version: 1, generation: 'gen_synthetic_b' },
    };

    it.each([
      ['an older copy without marker', `${DATE}T11:00:00.000Z`, {}, true],
      ['a copy of the same version without marker', `${DATE}T12:00:00.000Z`, {}, true],
      ['an unreadable timestamp', 'not-a-date', {}, true],
      ['an older copy from another generation', `${DATE}T11:00:00.000Z`, otherGeneration, true],
      ['a strictly newer copy without marker', `${DATE}T13:00:00.000Z`, {}, false],
      [
        'a strictly newer copy from another generation',
        `${DATE}T13:00:00.000Z`,
        otherGeneration,
        false,
      ],
    ])('over a local split day, %s → %s', (_label, lastUpdated, extra, expected) => {
      expect(
        isClinicalDerivedLayoutRegression(localSplit, day({}, { lastUpdated, ...extra }))
      ).toBe(expected);
    });

    it('never blocks when the local day is unmarked, missing, or the copy keeps its marker', () => {
      const older = day({}, { lastUpdated: `${DATE}T01:00:00.000Z` });
      expect(isClinicalDerivedLayoutRegression(day({}), older)).toBe(false);
      expect(isClinicalDerivedLayoutRegression(null, older)).toBe(false);
      expect(
        isClinicalDerivedLayoutRegression(localSplit, { ...older, clinicalDerivedLayout: marker })
      ).toBe(false);
    });

    it('counts a null marker as present, like the rules', () => {
      expect(carriesClinicalDerivedLayout({ clinicalDerivedLayout: null })).toBe(true);
      expect(carriesClinicalDerivedLayout({ clinicalDerivedLayout: marker })).toBe(true);
      expect(carriesClinicalDerivedLayout({ clinicalDerivedLayout: undefined })).toBe(false);
      expect(carriesClinicalDerivedLayout({})).toBe(false);
    });
  });
});

describe('dailyRecordAuthorityCallableClient', () => {
  describe('dailyRecordAuthorityCallableClient', () => {
    it.each([
      'revision_mismatch: base revision 38 does not match remote revision 40',
      'Daily record changed remotely before the authorized write transaction.',
    ])('normalizes the technical version conflict %s', message => {
      const normalized = normalizeDailyRecordAuthorityError({
        code: 'functions/aborted',
        message,
      });

      expect(normalized).toBeInstanceOf(ConcurrencyError);
      expect(normalized).toMatchObject({ name: 'ConcurrencyError', reason: 'version_mismatch' });
      expect(String((normalized as Error).message)).toMatch(/versión más reciente/i);
    });

    it.each(['Specialty decision changed.', 'Specialty episode changed.'])(
      'retains the semantic classification for %s',
      message => {
        expect(
          normalizeDailyRecordAuthorityError({ code: 'functions/aborted', message })
        ).toMatchObject({ name: 'ConcurrencyError', reason: 'semantic_conflict' });
      }
    );

    it.each(['functions/invalid-argument', 'functions/permission-denied', 'functions/aborted'])(
      'does not retry a deterministic authority rejection (%s)',
      code => {
        expect(shouldRetryDailyRecordAuthorityError({ code })).toBe(false);
      }
    );

    it('keeps transient authority failures retryable', () => {
      expect(shouldRetryDailyRecordAuthorityError({ code: 'functions/unavailable' })).toBe(true);
      expect(shouldRetryDailyRecordAuthorityError({ code: 'functions/internal' })).toBe(true);
    });

    it('does not retry a normalized concurrency conflict', () => {
      expect(shouldRetryDailyRecordAuthorityError(new ConcurrencyError('stale'))).toBe(false);
    });
  });

  it('keeps a missing authority base as non-retryable validation, never an automatic version rebase', () => {
    const normalized = normalizeDailyRecordAuthorityError({
      code: 'functions/failed-precondition',
      message: 'base_required: An existing daily record requires a verifiable base version.',
    });
    expect(normalized).not.toBeInstanceOf(ConcurrencyError);
    expect(classifySyncError(normalized)).toMatchObject({
      category: 'validation',
      retryable: false,
    });
    expect(shouldRetryDailyRecordAuthorityError(normalized)).toBe(false);
  });
});

describe('firestoreDailyRecordAuthorityRoutingClassifier', () => {
  describe('shouldRouteClinicalAuthorityPatch · acompañantes derivados', () => {
    it('acepta un patch clínico con acompañantes derivados válidos (dateTimestamp, clinicalEpisodeId)', () => {
      const patch = {
        'beds.R3.status': 'De cuidado',
        dateTimestamp: 1_772_150_400_000,
        'beds.R3.clinicalEpisodeId': 'ep-r3',
      };

      expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(true);
      // El callable recibe sólo el sobre clínico; los derivados no viajan.
      expect(Object.keys(extractClinicalAuthorityPatch(patch))).toEqual(['beds.R3.status']);
    });

    it('sigue rechazando un patch clínico mezclado con un campo estructural real', () => {
      const patch = {
        'beds.R3.status': 'Grave',
        'beds.R3.patientName': 'Otro Nombre',
      };

      expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(false);
    });

    it('no clasifica sub-campos anidados de clinicalEpisodeId como derivados', () => {
      const patch = {
        'beds.R3.status': 'Grave',
        'beds.R3.clinicalEpisodeId.origin': 'manual',
      };

      expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(false);
    });
  });
});

describe('firestoreInheritedRepairSeparation', () => {
  const MIXED_PATCH = {
    'beds.R1.patientName': 'Ana Patricia Gomez Prueba',
    'beds.R1.firstName': 'Ana Patricia',
    // Divergencia local heredada de un parche mixto antiguo (bug ya corregido):
    'beds.R1.pathology': '',
    dateTimestamp: 1234,
  };

  describe('stripInheritedAuthorityRepair', () => {
    it('poda la reparación clínica heredada cuando la intención es estructural', () => {
      // Caso real (31-08): pathology:'' envenenado bloqueaba TODA escritura del
      // registro con «mezcla campos clínicos y estructurales» — incluida la
      // reparación misma, así que nunca sanaba.
      const stripped = stripInheritedAuthorityRepair(MIXED_PATCH, [
        'beds.R1.patientName',
        'beds.R1.firstName',
      ]);

      expect(Object.keys(stripped).sort()).toEqual([
        'beds.R1.firstName',
        'beds.R1.patientName',
        'dateTimestamp',
      ]);
    });

    it('poda la reparación estructural heredada cuando la intención es clínica', () => {
      const stripped = stripInheritedAuthorityRepair(
        {
          'beds.R1.pathology': 'Bradicardia, no especificada',
          'beds.R1.firstName': 'Divergencia Heredada',
          dateTimestamp: 1234,
        },
        ['beds.R1.pathology']
      );

      expect(Object.keys(stripped).sort()).toEqual(['beds.R1.pathology', 'dateTimestamp']);
    });

    it('nunca poda una ruta pedida explícitamente aunque cruce autoridades', () => {
      // Intención mixta explícita → sin poda: mandan los rechazos fail-closed.
      expect(
        stripInheritedAuthorityRepair(MIXED_PATCH, ['beds.R1.patientName', 'beds.R1.pathology'])
      ).toBe(MIXED_PATCH);
    });

    it('sin contrato semántico o sin mezcla real devuelve el parche intacto', () => {
      expect(stripInheritedAuthorityRepair(MIXED_PATCH, undefined)).toBe(MIXED_PATCH);
      expect(stripInheritedAuthorityRepair(MIXED_PATCH, [])).toBe(MIXED_PATCH);
      const structuralOnly = { 'beds.R1.patientName': 'Ana' };
      expect(stripInheritedAuthorityRepair(structuralOnly, ['beds.R1.patientName'])).toBe(
        structuralOnly
      );
      const clinicalOnly = { 'beds.R1.pathology': 'Bradicardia' };
      expect(stripInheritedAuthorityRepair(clinicalOnly, ['beds.R1.pathology'])).toBe(clinicalOnly);
    });

    it('poda reparaciones de cama heredadas cuando la intención solo cambia el documento', () => {
      expect(
        stripInheritedAuthorityRepair(
          { handoffNovedadesDayShift: 'Nota', 'beds.R1.pathology': '' },
          ['handoffNovedadesDayShift']
        )
      ).toEqual({ handoffNovedadesDayShift: 'Nota' });
    });

    it('mantiene puro un parche histórico de movimientos frente a reparaciones de cama', () => {
      const discharges = [{ id: 'd-1', clinicalEpisodeId: '910001' }];
      expect(
        stripInheritedAuthorityRepair(
          {
            discharges,
            transfers: [],
            cma: [],
            'beds.H4C1.patientName': '',
            'beds.H4C1.pathology': '',
            dateTimestamp: 1,
          },
          ['discharges', 'transfers', 'cma']
        )
      ).toEqual({ discharges, transfers: [], cma: [], dateTimestamp: 1 });
    });
  });
});
