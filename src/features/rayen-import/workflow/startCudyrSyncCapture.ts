import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ClinicalFillDeps } from '../contracts/clinicalFillContracts';
import { captureClinicalCudyrSource } from '../domain/clinicalCudyrPreflight';
import { persistCudyrSyncCapture } from '../domain/persistCudyrSyncCapture';
import { collectCudyrDailyFacts } from '@/services/cudyr/cudyrReportFacts';
import { linkedMaternalRut, newbornOwnRut } from '../domain/clinicalCribMaternalAssociation';
import type { ClinicalFillStageTimer } from '../domain/clinicalFillPerformance';

/** One source fetch supplies both the daily projection and the independent permanent archive. */
export const startCudyrSyncCapture = (input: {
  record: DailyRecord;
  censusDate: string;
  deps: ClinicalFillDeps;
  captureEpisodes: string[];
  needsRead: boolean;
  trackRequest: Parameters<typeof captureClinicalCudyrSource>[0]['trackRequest'];
  recordTimeout: (value: unknown) => void;
  measure?: ClinicalFillStageTimer;
}) => {
  const measure: ClinicalFillStageTimer = input.measure ?? ((_stage, operation) => operation());
  const { deps, record } = input;
  const preflight = input.needsRead
    ? captureClinicalCudyrSource({
        fetch: deps.fetchCudyrCategories,
        trackRequest: input.trackRequest,
        recordTimeout: input.recordTimeout,
        requireCompleteMetadata: Boolean(deps.archiveCudyrCapture),
      })
    : Promise.resolve({
        source: { map: new Map(), historyAvailable: false },
        unavailableError: undefined,
      });
  const archive =
    deps.archiveCudyrCapture && input.captureEpisodes.length
      ? preflight.then(({ source }) => {
          const observedAt = deps.now().toISOString();
          let dailyFacts: ReturnType<typeof collectCudyrDailyFacts> | undefined;
          return measure('cudyrArchive', () =>
            persistCudyrSyncCapture({
              censusDate: input.censusDate,
              runId: deps.diagnosticRunId ?? record.rayenSync?.runId ?? '',
              captureId: deps.createId(),
              observedAt,
              episodes: input.captureEpisodes,
              source,
              write: deps.archiveCudyrCapture!,
              signal: deps.signal,
              measure,
              ...(deps.onCudyrPlacementsArchived
                ? { onPlacementsArchived: deps.onCudyrPlacementsArchived }
                : {}),
              ...(deps.recoverCudyrPlacements
                ? {
                    recoverPlacements: (episode: string) => {
                      dailyFacts ??= collectCudyrDailyFacts(record);
                      const facts = dailyFacts.filter(f => f.patient.clinicalEpisodeId === episode);
                      const maternalFor = (fact: (typeof facts)[number]) => {
                        const parent = record.beds[fact.placement.bedId ?? ''];
                        const decision = fact.patient.neonatalPlacementDecision;
                        const link = decision?.clinicalEpisodeId === episode ? decision : undefined;
                        const stored = link?.maternalRut || fact.patient.neonatalMaternalRut;
                        if (
                          fact.placement.section !== 'crib' ||
                          parent?.clinicalCrib?.clinicalEpisodeId !== episode ||
                          (link && link.parentEpisodeId !== parent.clinicalEpisodeId)
                        )
                          return stored || '';
                        return linkedMaternalRut(parent, episode) || stored || parent.rut;
                      };
                      const key = (rut: string) => rut.replace(/[^0-9a-z]/gi, '').toUpperCase();
                      const identities = new Set(
                        facts
                          .map(f => key(newbornOwnRut(f.patient) || maternalFor(f)))
                          .filter(Boolean)
                      );
                      const maternal = facts.every(
                        f =>
                          f.placement.section === 'crib' ||
                          f.placement.isClinicalCrib ||
                          f.patient.bedMode === 'Cuna' ||
                          Boolean(f.patient.neonatalMaternalRut) ||
                          (f.patient.neonatalPlacementDecision?.clinicalEpisodeId === episode &&
                            Boolean(f.patient.neonatalPlacementDecision.maternalRut))
                      );
                      // A newborn with no RUN of its own, once it left with its mother, has no
                      // document left in the census. The report is read by exact episode and its
                      // reader accepts that only when it prints the delivery folio alone.
                      if (identities.size > 1 || (!identities.size && !(facts.length && maternal)))
                        return Promise.reject(new Error('Identidad de episodio ambigua.'));
                      const parents = new Set(facts.map(f => key(maternalFor(f))).filter(Boolean));
                      const allowManualDocumentOverride =
                        facts.length > 0 &&
                        facts.every(
                          f =>
                            f.patient.documentManualOverride === true &&
                            Boolean(key(newbornOwnRut(f.patient)))
                        );
                      const placement = facts.length === 1 ? facts[0]?.placement : undefined;
                      const parent =
                        placement?.section === 'crib'
                          ? record.beds[placement.bedId ?? '']
                          : undefined;
                      const decision = parent?.clinicalCrib?.neonatalPlacementDecision;
                      const linkedRun = linkedMaternalRut(parent, episode);
                      const reviewedCribRun =
                        linkedRun &&
                        decision?.sourceRun &&
                        key(decision.maternalRut ?? '') === key(linkedRun)
                          ? key(decision.sourceRun)
                          : undefined;
                      return deps.recoverCudyrPlacements!(
                        episode,
                        [...identities][0] ?? '',
                        observedAt,
                        maternal ? 'maternal' : 'patient',
                        maternal && parents.size === 1 ? [...parents][0] : undefined,
                        ...(allowManualDocumentOverride || reviewedCribRun
                          ? [{ allowManualDocumentOverride, reviewedCribRun }]
                          : [])
                      );
                    },
                  }
                : {}),
            })
          );
        })
      : Promise.resolve([]);
  return { preflight, archive };
};
