// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { cleanup } from '@testing-library/react';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  ConcurrencyError,
  createFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';
import {
  ELSEWHERE,
  baseDay,
  endSession,
  firestoreError,
  patchDay,
  resetParityWorld,
} from './dailyRecordWriteResultParity.test-support';
import {
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import { server, type ServerAnswer } from './dailyRecordWriteResultParityServer.test-support';
import { observePatchCase, type ParityCase } from './dailyRecordWriteResultParityView.test-support';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

vi.mock('@/services/storage/firestore/firestoreRecordWrites', async importOriginal =>
  (await import('./dailyRecordWriteResultParityServer.test-support')).scriptedFirestoreRecordWrites(
    importOriginal
  )
);
vi.mock('@/services/storage/firestore/firestoreRecordQueries', async importOriginal =>
  (
    await import('./dailyRecordWriteResultParityServer.test-support')
  ).scriptedFirestoreRecordQueries(importOriginal)
);
// The specialty consumer calls the write service itself: it gets the row's result once.
vi.mock('@/services/repositories/dailyRecordRepositoryWriteService', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('@/services/repositories/dailyRecordRepositoryWriteService')
    >();
  return { ...actual, updatePartialDetailed: vi.fn(actual.updatePartialDetailed) };
});

/**
 * Online-first write-result parity table of one census edit sent directly
 * (`updatePartialDetailed` -> `persistLocalAndAttemptRemoteSync`). Each row produces a shape
 * with the shipped repository and IndexedDB cache, mounted under the census mutation hook; the
 * server's answer is the only scripted input.
 */
const refuses = (error: () => unknown): ServerAnswer => ({ kind: 'refuses', error });
/** A clinical event: the census shows it only when the mutation publishes the write's record. */
const EVENT_PATCH = {
  'beds.R1.clinicalEvents': [
    {
      id: 'evento-sintetico-paridad',
      name: 'PROCEDIMIENTO SINTETICO',
      date: '2026-11-17',
      createdAt: '2026-11-17T09:00:00.000Z',
    },
  ],
} as unknown as DailyRecordPatch;
const shownEvents = (record: DailyRecord | null | undefined) =>
  JSON.stringify(record?.beds?.R1?.clinicalEvents ?? []);
const versionConflict = () =>
  new ConcurrencyError('synthetic version conflict', 'version_mismatch');

export const DIRECT_SEND_CASES: Record<string, ParityCase> = {
  'el servidor confirma sin devolver su versión': {
    from: 'dailyRecordRemotePersistenceController.ts (confirmed without receipt)',
    expected: {
      vista: 'conserva la edición',
      cuadro: 'saved',
      aviso: 'Cambio guardado: La actualización quedó confirmada en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'sigue',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'confirmada',
      },
      historico: 'confirmed',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  'el servidor confirma y devuelve su versión': {
    from: 'dailyRecordRemotePersistenceController.ts (confirmed with receipt)',
    answer: { kind: 'accepts_with_receipt' },
    expected: {
      vista: 'muestra la versión del servidor',
      cuadro: 'saved',
      aviso: 'Cambio guardado: La actualización quedó confirmada en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'sigue',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'confirmada',
      },
      historico: 'confirmed',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  'solo en este equipo: modo local explícito (manual_override)': {
    from: 'dailyRecordRemotePersistenceController.ts (manual_override)',
    arrange: () => setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' }),
    expected: {
      vista: 'conserva la edición',
      cuadro: 'local',
      aviso:
        'Cambio sólo local: La actualización quedó guardada en este dispositivo, sin confirmación del servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'sigue',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: No se confirmó la especialidad en el censo remoto.',
      },
      historico: 'confirmed',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  'sin servidor habilitado (sin manual_override): bloqueado sin guardar localmente': {
    from: 'dailyRecordRemotePersistenceController.ts (offline blocked)',
    arrange: () => setFirestoreEnabled(false),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Actualización bloqueada: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      repositorio:
        'lanza Error: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      ingreso:
        'lanza Error: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      confirmado: {
        cuadroYAviso: false,
        especialidad:
          'lanza Error: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      },
      historico:
        'lanza Error: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      rayen:
        'lanza Error: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'sin red: el cambio queda bloqueado sin guardar localmente': {
    from: 'dailyRecordRemotePersistenceController.ts (online-first network failure)',
    answer: refuses(() => firestoreError('unavailable')),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Actualización bloqueada: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      repositorio: 'lanza Error: synthetic unavailable',
      ingreso: 'lanza Error: synthetic unavailable',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: synthetic unavailable',
      },
      historico: 'lanza Error: synthetic unavailable',
      rayen: 'lanza Error: synthetic unavailable',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'el servidor rechaza sin reintento': {
    from: 'dailyRecordRemotePersistenceController.ts (online-first non-network failure)',
    answer: refuses(() => firestoreError('permission-denied')),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Actualización bloqueada: No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.',
      repositorio: 'lanza Error: synthetic permission-denied',
      ingreso: 'lanza Error: synthetic permission-denied',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: synthetic permission-denied',
      },
      historico: 'lanza Error: synthetic permission-denied',
      rayen: 'lanza Error: synthetic permission-denied',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'otro equipo cambió otro campo y el reintento también falla por versión: bloqueado por conflicto':
    {
      from: 'dailyRecordRemotePersistenceController.ts (online-first concurrency conflict)',
      answer: refuses(versionConflict),
      arrange: () =>
        (server.remoteDay = {
          ...server.remoteDay!,
          lastUpdated: '2026-11-17T09:00:00.000Z',
          handoffNovedadesDayShift: 'DIA CAMBIADO EN OTRO EQUIPO',
        }),
      expected: {
        vista: 'vuelve al valor anterior',
        cuadro: 'error',
        aviso: 'Actualización bloqueada: synthetic version conflict',
        flujo: 'lanza DailyRecordWriteBlockedOutcomeError: synthetic version conflict',
        repositorio: 'lanza ConcurrencyError: synthetic version conflict',
        ingreso: 'lanza ConcurrencyError: synthetic version conflict',
        confirmado: {
          cuadroYAviso: false,
          especialidad: 'lanza ConcurrencyError: synthetic version conflict',
        },
        historico: 'lanza ConcurrencyError: synthetic version conflict',
        rayen: 'lanza ConcurrencyError: synthetic version conflict',
        cola: {},
        notaGuardada: 'NOCHE BASE',
      },
    },
  'otro equipo cambió el mismo campo: bloqueado por conflicto': {
    from: 'dailyRecordRemotePersistenceController.ts (field changed elsewhere)',
    answer: refuses(createFieldChangedElsewhereError),
    arrange: () =>
      (server.remoteDay = {
        ...server.remoteDay!,
        lastUpdated: '2026-11-17T09:00:00.000Z',
        handoffNovedadesNightShift: ELSEWHERE,
      }),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Actualización bloqueada: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      repositorio:
        'lanza ConcurrencyError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      ingreso:
        'lanza ConcurrencyError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      confirmado: {
        cuadroYAviso: false,
        especialidad:
          'lanza ConcurrencyError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      },
      historico:
        'lanza ConcurrencyError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      rayen:
        'lanza ConcurrencyError: El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'conflicto que no se puede rebasar (el servidor no tiene el día)': {
    from: 'dailyRecordRemotePersistenceController.ts (unrebasable conflict)',
    answer: refuses(versionConflict),
    arrange: () => (server.remoteDay = null),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso: 'Actualización bloqueada: synthetic version conflict',
      flujo: 'lanza DailyRecordWriteBlockedOutcomeError: synthetic version conflict',
      repositorio: 'lanza ConcurrencyError: synthetic version conflict',
      ingreso: 'lanza ConcurrencyError: synthetic version conflict',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza ConcurrencyError: synthetic version conflict',
      },
      historico: 'lanza ConcurrencyError: synthetic version conflict',
      rayen: 'lanza ConcurrencyError: synthetic version conflict',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'la sesión terminó antes de guardar: no envía ni guarda el cambio': {
    from: 'dailyRecordRemotePersistenceController.ts (rejectForeignWrite pre-dispatch)',
    beforeWrite: endSession,
    expected: {
      vista: 'conserva la edición',
      cuadro: 'error',
      aviso: 'sin aviso',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: La sesión cambió. La operación no fue enviada ni guardada.',
      repositorio: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      ingreso: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      },
      historico: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      rayen: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'la sesión termina durante el envío directo': {
    from: 'dailyRecordRemotePersistenceController.ts (rejectForeignWrite on failure)',
    answer: { kind: 'refuses_after_session_ends', error: () => firestoreError('unavailable') },
    expected: {
      vista: 'conserva la edición',
      cuadro: 'error',
      aviso: 'sin aviso',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: La sesión cambió. La operación no fue enviada ni guardada.',
      repositorio: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      ingreso: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      },
      historico: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      rayen: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  // Disagree: the box says «saved», yet the census shows the event only after its next read:
  // a server answer without its version leaves the mutation no record to publish.
  'un evento clínico confirmado por el servidor': {
    from: 'usePatchDailyRecordMutation.ts onSuccess (confirmado)',
    patch: EVENT_PATCH,
    read: shownEvents,
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'saved',
      aviso: 'Cambio guardado: La actualización quedó confirmada en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'sigue',
      confirmado: { cuadroYAviso: true, especialidad: 'confirmada' },
      historico: 'confirmed',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'un evento clínico sin red: bloqueado y revertido': {
    from: 'usePatchDailyRecordMutation.ts onSuccess (evento clínico bloqueado)',
    patch: EVENT_PATCH,
    read: shownEvents,
    answer: refuses(() => firestoreError('unavailable')),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Actualización bloqueada: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      repositorio: 'lanza Error: synthetic unavailable',
      ingreso: 'lanza Error: synthetic unavailable',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: synthetic unavailable',
      },
      historico: 'lanza Error: synthetic unavailable',
      rayen: 'lanza Error: synthetic unavailable',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'un evento clínico en modo local explícito (manual_override)': {
    from: 'usePatchDailyRecordMutation.ts onSuccess (solo local)',
    patch: EVENT_PATCH,
    read: shownEvents,
    arrange: () => setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' }),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'local',
      aviso:
        'Cambio sólo local: La actualización quedó guardada en este dispositivo, sin confirmación del servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'sigue',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'lanza Error: No se confirmó la especialidad en el censo remoto.',
      },
      historico: 'confirmed',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
};

describe('write-result parity: a census edit sent directly', () => {
  beforeEach(async () => {
    vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
      uid: 'synthetic-parity-A',
    } as unknown as User);
    await resetParityWorld();
  });
  afterEach(() => {
    setFirestoreEnabled(true);
    cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(Object.keys(DIRECT_SEND_CASES))('%s', async name => {
    const observed = await observePatchCase(DIRECT_SEND_CASES[name]);
    if (process.env.PARITY_DUMP) process.stdout.write(`PARITY ${JSON.stringify(observed)}\n`);
    expect(observed).toEqual(DIRECT_SEND_CASES[name].expected);
  });

  it('blocks an offline clinical event without writing unconfirmed data locally or queuing it', async () => {
    const day = baseDay();
    const otherOccupant = {
      patientName: 'OTRO PACIENTE SINTÉTICO',
      clinicalEpisodeId: 'ep_synthetic_parity_R2',
      pathology: 'OTRO DIAGNÓSTICO',
    };
    day.beds.R2 = { ...day.beds.R1, bedId: 'R2', ...otherOccupant };
    await hospitalDB.dailyRecords.put(day);
    server.remoteDay = day;
    server.answer = refuses(() => firestoreError('unavailable'));

    const result = await patchDay(EVENT_PATCH, { baseRecord: day });

    expect(result).toMatchObject({ savedHere: false, state: 'not_saved', reason: 'blocked' });
    const stored = await hospitalDB.dailyRecords.get(day.date);
    expect(stored?.beds.R1.clinicalEvents).toEqual([]);
    expect(stored?.beds.R2).toMatchObject(otherOccupant);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  });
});
