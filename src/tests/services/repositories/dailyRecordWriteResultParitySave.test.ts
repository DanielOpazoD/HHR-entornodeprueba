// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { cleanup } from '@testing-library/react';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  EDIT,
  baseDay,
  endSession,
  firestoreError,
  observeConsumers,
  readLocalDurability,
  resetParityWorld,
  saveDay,
} from './dailyRecordWriteResultParity.test-support';
import { server, type ServerAnswer } from './dailyRecordWriteResultParityServer.test-support';
import { describeThrown, runSaveInHook } from './dailyRecordWriteResultParityView.test-support';
import { resolveSaveErrorFeedback } from '@/hooks/controllers/dailyRecordSyncNotificationController';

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

/**
 * W14-D1-1 — parity table, whole-day saves (`saveDetailed`, `buildWriteResult` and
 * `buildBlockedWriteResult`) through the mounted useSaveDailyRecordMutation, plus the backup
 * import's deferred save. Same harness and columns as dailyRecordWriteResultParity.test.ts.
 */
interface SaveCase {
  from: string;
  answer?: ServerAnswer;
  arrange?: () => unknown;
  beforeWrite?: () => unknown;
  extra?: { rayenStructuralWriteGuard?: boolean; requireConfirmedRecord?: boolean };
  record?: () => DailyRecord;
  /** The backup import calls the repository itself, without the census mutation. */
  backup?: boolean;
  expected: Record<string, unknown>;
}

const edited = (): DailyRecord => ({ ...baseDay(), handoffNovedadesNightShift: EDIT });
const rayen = { rayenStructuralWriteGuard: true, requireConfirmedRecord: true };

export const SAVE_CASES: Record<string, SaveCase> = {
  'el servidor confirma el día completo': {
    from: 'dailyRecordRepositoryWriteService.ts:280 (dailyRecordRemotePersistenceController.ts:465)',
    expected: {
      vista: 'conserva la edición',
      cuadro: 'saved',
      aviso: 'Censo guardado: Los cambios quedaron confirmados en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'no aplica',
      },
      historico: 'lanza Error: No se confirmó la conciliación del censo histórico.',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  'el servidor confirma el día completo y devuelve su versión': {
    from: 'dailyRecordRemotePersistenceController.ts:451-463 (completeConfirmedLocalWrite)',
    answer: { kind: 'accepts_with_receipt' },
    expected: {
      vista: 'muestra la versión del servidor',
      cuadro: 'saved',
      aviso: 'Censo guardado: Los cambios quedaron confirmados en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'no aplica',
      },
      historico: 'confirmada',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  'sin red: el día completo queda bloqueado sin guardar localmente': {
    from: 'dailyRecordRemotePersistenceController.ts (online-first network failure)',
    answer: { kind: 'refuses', error: () => firestoreError('unavailable') },
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Guardado bloqueado: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      repositorio: 'lanza Error: synthetic unavailable',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'no aplica',
      },
      historico: 'lanza Error: synthetic unavailable',
      rayen: 'lanza Error: synthetic unavailable',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'el servidor rechaza el día completo sin reintento': {
    from: 'dailyRecordRemotePersistenceController.ts (online-first non-network failure)',
    answer: { kind: 'refuses', error: () => firestoreError('permission-denied') },
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Guardado bloqueado: No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.',
      repositorio: 'lanza Error: synthetic permission-denied',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'no aplica',
      },
      historico: 'lanza Error: synthetic permission-denied',
      rayen: 'lanza Error: synthetic permission-denied',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'el servidor usa un formato más nuevo que esta versión': {
    from: 'dailyRecordWriteState.ts:138-156,187-229 (dailyRecordRepositoryWriteService.ts:186)',
    arrange: () => (server.remoteDay = { ...server.remoteDay!, schemaVersion: 999 }),
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Versión de Datos Antigua: Tu aplicación está desactualizada (v1) y el registro en la nube usa el nuevo formato v999.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Tu aplicación está desactualizada (v1) y el registro en la nube usa el nuevo formato v999.',
      repositorio:
        'lanza VersionMismatchError: Tu aplicación está desactualizada (v1) y el registro en la nube usa el nuevo formato v999.',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'no aplica',
      },
      historico:
        'lanza VersionMismatchError: Tu aplicación está desactualizada (v1) y el registro en la nube usa el nuevo formato v999.',
      rayen:
        'lanza VersionMismatchError: Tu aplicación está desactualizada (v1) y el registro en la nube usa el nuevo formato v999.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  // Patient erasure on whole-day save fails closed as blocked DataRegressionError (no auto-merge).
  'el día completo vaciaría una cama que el servidor tiene ocupada': {
    from: 'dailyRecordRepositoryWriteService.ts (blocked DataRegressionError)',
    record: () => {
      const day = edited();
      day.beds.R1 = { ...day.beds.R1, patientName: '', rut: '', clinicalEpisodeId: '' };
      return day;
    },
    expected: {
      vista: 'vuelve al valor anterior',
      cuadro: 'error',
      aviso:
        'Protección de Datos: Se detectó una pérdida masiva de datos (50.0%). El guardado fue bloqueado.',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: Se detectó una pérdida masiva de datos (50.0%). El guardado fue bloqueado.',
      repositorio:
        'lanza DataRegressionError: Se detectó una pérdida masiva de datos (50.0%). El guardado fue bloqueado.',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'no aplica',
      },
      historico:
        'lanza DataRegressionError: Se detectó una pérdida masiva de datos (50.0%). El guardado fue bloqueado.',
      rayen:
        'lanza DataRegressionError: Se detectó una pérdida masiva de datos (50.0%). El guardado fue bloqueado.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'importación estructural de Rayen confirmada por el servidor': {
    from: 'dailyRecordRemotePersistenceController.ts:351-379',
    extra: rayen,
    answer: { kind: 'accepts_with_receipt' },
    expected: {
      vista: 'muestra la versión del servidor',
      cuadro: 'saved',
      aviso: 'Censo guardado: Los cambios quedaron confirmados en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'no aplica',
      },
      historico: 'confirmada',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
  // W14-D1 H3 (whole day): the flow throws but the departing session's view keeps the edit.
  'importación estructural de Rayen: la sesión terminó antes de enviar': {
    from: 'dailyRecordRemotePersistenceController.ts:286-310',
    extra: rayen,
    beforeWrite: endSession,
    expected: {
      vista: 'conserva la edición',
      cuadro: 'error',
      aviso: 'sin aviso',
      flujo:
        'lanza DailyRecordWriteBlockedOutcomeError: La sesión cambió. La operación no fue enviada ni guardada.',
      repositorio: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: false,
        especialidad: 'no aplica',
      },
      historico: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      rayen: 'lanza Error: La sesión cambió antes de enviar la escritura.',
      cola: {},
      notaGuardada: 'NOCHE BASE',
    },
  },
  'respaldo importado: se confirma directamente en el servidor': {
    from: 'dailyRecordRepositoryWriteService.ts (online-first backup_restore)',
    backup: true,
    expected: {
      vista: 'no aplica: no pasa por el censo en pantalla',
      cuadro: 'no aplica',
      aviso: 'Censo guardado: Los cambios quedaron confirmados en el servidor.',
      flujo: 'sigue',
      repositorio: 'sigue',
      ingreso: 'no aplica',
      confirmado: {
        cuadroYAviso: true,
        especialidad: 'no aplica',
      },
      historico: 'lanza Error: No se confirmó la conciliación del censo histórico.',
      rayen: 'sigue',
      cola: {},
      notaGuardada: 'NOTA SINTETICA A',
    },
  },
};

const observeSave = async (testCase: SaveCase) => {
  if (testCase.answer) server.answer = testCase.answer;
  await testCase.arrange?.();
  const record = testCase.record?.() ?? edited();
  const run = testCase.backup
    ? {
        result: await saveDay(record, { writeOrigin: 'backup_restore' }),
        error: undefined,
        vista: 'no aplica: no pasa por el censo en pantalla',
        cuadro: 'no aplica',
      }
    : await runSaveInHook(record, testCase.extra, testCase.beforeWrite);
  const durability = await readLocalDurability();
  if (!run.result) {
    const feedback = resolveSaveErrorFeedback(run.error);
    return {
      vista: run.vista,
      cuadro: run.cuadro,
      lanza: describeThrown(run.error),
      aviso: `${feedback.title}: ${feedback.message}`,
      ...durability,
    };
  }
  return {
    vista: run.vista,
    cuadro: run.cuadro,
    ...(await observeConsumers(run.result, record, 'save')),
    ...durability,
  };
};

describe('write-result parity: a whole-day save', () => {
  beforeEach(async () => {
    vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
      uid: 'synthetic-parity-A',
    } as unknown as User);
    await resetParityWorld();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(Object.keys(SAVE_CASES))('%s', async name => {
    const observed = await observeSave(SAVE_CASES[name]);
    if (process.env.PARITY_DUMP) process.stdout.write(`PARITY ${JSON.stringify(observed)}\n`);
    expect(observed).toEqual(SAVE_CASES[name].expected);
  });
});
