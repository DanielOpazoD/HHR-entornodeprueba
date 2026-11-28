import { ensureDbReady, hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { resolveCudyrOwningCensusDay } from '@/domain/evaluationScales/importedCudyr';
import type { CudyrArchiveOutboxPayload } from '@/types/domain/cudyrHistory';

/** A read-only, owner-scoped snapshot. Opening a report must never drain or start synchronization. */
export const readPendingCudyrEpisodes = async () => {
  const session = guardAuthoringSession({
    message: 'La sesión cambió durante la lectura de pendientes.',
  });
  const { ownerKey: owner, generation } = session.session;
  if (!owner || !generation) return [];
  session.check();
  await ensureDbReady();
  session.check();
  const rows = await hospitalDB.syncQueue
    .where('[ownerKey+type]')
    .equals([owner, 'ARCHIVE_CUDYR'])
    .filter(row => row.status !== 'RETIRED')
    .toArray();
  session.check();
  return rows.map(row => {
    const request = (row.payload as CudyrArchiveOutboxPayload).request;
    return {
      clinicalEpisodeId:
        request.capture?.clinicalEpisodeId || request.evaluations[0]?.clinicalEpisodeId || '',
      dates: [
        ...new Set([
          request.authorityDate,
          ...request.evaluations.map(item => resolveCudyrOwningCensusDay(item.recordedAt) || ''),
        ]),
      ],
    };
  });
};
