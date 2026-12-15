import type { DailyRecordWritePort } from '@/application/ports/dailyRecordPort';
import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';

// A background edit can stay in its author's queue. Resolving an admin conflict needs server confirmation.
export async function updateHistoricalPatient(
  repository: Pick<DailyRecordWritePort, 'updatePartial'>,
  author: AuthoringSessionGuard,
  baseRecord: DailyRecord,
  patch: DailyRecordPatch,
  mode: 'background' | 'resolve'
) {
  author.check();
  const result = await repository.updatePartial(baseRecord.date, patch, {
    baseRecord,
    authoringSession: author.session,
    requireAtomicCas: true,
    requireRemoteAuthorityFirst: mode === 'resolve',
  });
  author.check();
  if (
    result.date !== baseRecord.date ||
    (result.state !== 'confirmed' &&
      !(mode === 'background' && result.state === 'local' && result.savedHere))
  )
    throw new Error('No se confirmó la corrección del historial.');
}
