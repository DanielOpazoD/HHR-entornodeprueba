import { RayenPreviousDayReview } from './RayenPreviousDayReview';
import { NeonatalSourceChanges } from './NeonatalSourceChanges';
import { NeonatalPlacementReview } from './NeonatalPlacementReview';
import { RayenImportConfirmButton } from './RayenImportConfirmButton';
import type { NeonatalPlacementResolution } from '../contracts/neonatalPlacementReview';
import React from 'react';
import { ClipboardList, RefreshCw } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import type {
  BedOccupancyCollisionResolution,
  CensusImportDiff,
  ClinicalCribDischargeRepair,
  CmaAdmissionResolution,
} from '../contracts/censusImportDiff';
import {
  ddmmyyyy,
  HistoricalReconstructionReview,
  MovementRow,
  Section,
  VerificationBadges,
} from './RayenImportDiffReviewParts';
import { summarizePatientUpdates } from './rayenImportUpdatePresentation';
import type { RayenSyncStage } from '../hooks/rayenSyncExecutionState';
import { EquivalentBedCollisionReview } from './EquivalentBedCollisionReview';
import { reservedRayenStructuralTargetBedIds } from '../domain/bedOccupancyCollisionPolicy';
import { RayenAdmissionReview } from './RayenAdmissionReview';
import { areCmaAdmissionsResolved } from '../domain/cmaAdmissionReview';
import { RayenReportEgresoStamp } from './RayenReportEgresoStamp';
import { SYNC_TONE } from './syncTone';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const ClinicalCribDischargeRepairReview = ({
  repairs = [],
}: {
  repairs?: readonly ClinicalCribDischargeRepair[];
}) => (
  <Section title="Corregir egresos RN duplicados" count={repairs.length}>
    {repairs.map(repair => (
      <MovementRow key={repair.duplicate.id} bed={repair.kept.bedName}>
        {repair.kept.patientName} · conservar un solo egreso del{' '}
        {ddmmyyyy(repair.kept.movementDate ?? '')} a las {repair.kept.time}.
        {repair.kept.time !== repair.duplicate.time && (
          <p className="text-xs text-slate-600">
            La copia del informe figura a las {repair.duplicate.time}. Ambas filas proceden de la
            misma importación y del mismo episodio RN; se conserva la hora del registro completo.
          </p>
        )}
        <p className="text-xs text-slate-500">
          La copia duplicada quedará archivada; se conserva el registro con ingreso y datos clínicos
          completos. No suma otro egreso.
        </p>
      </MovementRow>
    ))}
  </Section>
);

const reservedRayenTargetBedIds = (diff: CensusImportDiff | null): string[] =>
  diff ? reservedRayenStructuralTargetBedIds(diff) : [];

export interface RayenImportPreviewModalProps {
  isOpen: boolean;
  diff: CensusImportDiff | null;
  stage?: RayenSyncStage | null;
  error: string | null;
  isApplied?: boolean;
  targetDate?: string | null;
  onConfirm: (
    applyPreviousDays: boolean,
    bedCollisionResolutions?: BedOccupancyCollisionResolution[],
    cmaAdmissionResolutions?: CmaAdmissionResolution[],
    neonatalResolutions?: NeonatalPlacementResolution[],
    neonatalSourceAcknowledgements?: string[]
  ) => void;
  onCancel: () => void;
}
const dischargeKindLabel: Record<string, string> = {
  alta: 'Alta',
  traslado: 'Traslado a otro hospital',
  cma: 'Egreso CMA',
};
export const RayenImportPreviewModal: React.FC<RayenImportPreviewModalProps> = ({
  isOpen,
  diff,
  stage,
  error,
  isApplied = false,
  targetDate,
  onConfirm,
  onCancel,
}) => {
  const allPreviousDayEdits = diff?.previousDayEdits ?? [];
  const previousDayEdits = allPreviousDayEdits.filter(edit => !edit.automaticNightAdmission);
  const needsPreviousDayAck = previousDayEdits.length > 0;
  const hasActionablePreviousDayEdit = previousDayEdits.some(
    edit =>
      edit.patientNames.length > 0 &&
      edit.recordExists &&
      edit.withinEditingWindow &&
      !edit.isSigned
  );
  const hasChanges =
    !!diff &&
    (diff.summary.admissions +
      diff.summary.updates +
      diff.summary.moves +
      diff.summary.discharges +
      diff.pendingAdministrativeDischarges.length +
      (diff.reportEgresos?.length ?? 0) +
      (diff.clinicalCribDischargeRepairs?.length ?? 0) >
      0 ||
      (diff.bedOccupancyCollisions?.length ?? 0) > 0 ||
      (diff.neonatalPlacementReviews?.length ?? 0) > 0 ||
      (diff.neonatalSourceChanges?.length ?? 0) > 0 ||
      hasActionablePreviousDayEdit ||
      allPreviousDayEdits.some(edit => edit.automaticNightAdmission));
  const hasReviewContent = hasChanges || needsPreviousDayAck;
  const previousDays = new Set(allPreviousDayEdits.map(edit => edit.day));
  const [neonatalResolutions, setNeonatalResolutions] = React.useState<
    NeonatalPlacementResolution[]
  >([]);
  const [neonatalSourceAcknowledgements, setNeonatalSourceAcknowledgements] = React.useState<
    string[]
  >([]);
  const [acceptedPreviousDays, setAcceptedPreviousDays] = React.useState(false);
  const [cmaAdmissionResolutions, setCmaAdmissionResolutions] = React.useState<
    CmaAdmissionResolution[]
  >([]);
  const [collisionResolutions, setCollisionResolutions] = React.useState<
    BedOccupancyCollisionResolution[]
  >([]);
  const reviewChanged = useChangedOnRender([
    isOpen,
    diff?.admissions,
    diff?.bedOccupancyCollisions,
    diff?.neonatalPlacementReviews,
    diff?.neonatalSourceChanges,
  ]);
  if (reviewChanged && isOpen) {
    setAcceptedPreviousDays(false);
    setNeonatalResolutions([]);
    setNeonatalSourceAcknowledgements([]);
    setCmaAdmissionResolutions([]);
    setCollisionResolutions([]);
  }
  const hasConflicts = Boolean(diff?.summary.conflicts);
  const { count: updateCount, cribPlacements } = React.useMemo(
    () => summarizePatientUpdates(diff?.updates ?? []),
    [diff?.updates]
  );
  const historicalConflicts =
    diff?.conflicts.filter(entry => entry.code === 'historical-reconstruction') ?? [];
  const blockingConflicts =
    diff?.conflicts.filter(
      entry =>
        entry.code !== 'historical-reconstruction' && entry.code !== 'cma-physical-bed-collision'
    ) ?? [];
  const bedCollisions = diff?.bedOccupancyCollisions ?? [];
  const needsCmaAdmissionAck = Boolean(diff?.admissions.some(entry => entry.isCma));
  const reservedCollisionTargetBedIds = reservedRayenTargetBedIds(diff);
  const allBedCollisionsResolved = collisionResolutions.length === bedCollisions.length;
  const canReview =
    !stage ||
    stage.type === 'awaiting_review' ||
    (stage.type === 'needs_review' && stage.scope === 'structure');
  const showReview = (hasReviewContent || hasConflicts) && canReview && !isApplied;
  const confirmLabel = hasActionablePreviousDayEdit
    ? acceptedPreviousDays
      ? 'Confirmar censo y días previos'
      : 'Confirmar solo censo seleccionado'
    : 'Confirmar e importar';
  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onCancel}
      title={
        <span className="flex flex-wrap items-baseline gap-x-3">
          <span>Sincronizar con Eloísa</span>
          {targetDate && (
            <span
              className="text-xs font-medium tabular-nums text-slate-500"
              data-testid="rayen-import-target-date"
            >
              Censo del {ddmmyyyy(targetDate)}
            </span>
          )}
        </span>
      }
      icon={<RefreshCw size={16} />}
      size="xl"
      variant="white"
      headerIconColor="text-teal-700"
      bodyClassName="flex min-h-0 max-h-[min(75dvh,calc(100dvh-8rem))] flex-col !overflow-hidden"
      dataModule="rayen-import"
      dataTestId="rayen-import-preview"
    >
      <div className="min-h-0 overflow-y-auto px-4 py-3" data-testid="rayen-import-review-scroll">
        {!diff ? (
          <p className="text-sm text-slate-600">Preparando la revisión del censo…</p>
        ) : (
          <>
            {!hasChanges && !hasConflicts && canReview && !isApplied && (
              <p className="py-2 text-sm text-slate-600">
                Sin cambios de camas, ingresos ni egresos.
              </p>
            )}
            {!showReview && hasConflicts && (
              <>
                <HistoricalReconstructionReview conflicts={historicalConflicts} />
                <Section title="Cambios que requieren revisión" count={blockingConflicts.length}>
                  {blockingConflicts.map((entry, index) => (
                    <li key={`pending-${index}`} className={SYNC_TONE.review.text}>
                      {entry.bedId ? `${entry.bedId}: ` : ''}
                      {entry.reason}
                    </li>
                  ))}
                </Section>
              </>
            )}
            {showReview && (
              <div>
                {updateCount > 0 && (
                  <p className="flex items-center gap-2 rounded-md bg-slate-50 px-2.5 py-2 text-[13px] font-medium text-slate-700">
                    <ClipboardList size={15} className="text-teal-700" aria-hidden="true" />
                    <span>
                      {updateCount === 1
                        ? '1 actualización de datos'
                        : `${updateCount} actualizaciones de datos`}
                    </span>
                  </p>
                )}
                <RayenAdmissionReview
                  admissions={diff.admissions}
                  cmaAdmissionResolutions={cmaAdmissionResolutions}
                  onCmaAdmissionResolutionsChange={setCmaAdmissionResolutions}
                />
                <NeonatalPlacementReview
                  reviews={diff.neonatalPlacementReviews ?? []}
                  choices={neonatalResolutions}
                  onChange={setNeonatalResolutions}
                />
                <Section title="Asignaciones de cuna" count={cribPlacements.length}>
                  {cribPlacements.map(entry => (
                    <MovementRow key={entry.bedId} bed={`C-${entry.bedId}`}>
                      {entry.patientName}
                    </MovementRow>
                  ))}
                </Section>
                <Section title="Movimientos de cama" count={diff.moves.length}>
                  {diff.moves.map(entry => (
                    <MovementRow
                      key={`mov-${entry.fromBedId}-${entry.toBedId}`}
                      bed={`${entry.fromBedId} → ${entry.toBedId}`}
                    >
                      {entry.patientName}
                    </MovementRow>
                  ))}
                </Section>
                <Section
                  title="Egresos"
                  count={diff.discharges.length}
                  confirmedDischarges={diff.discharges.every(
                    entry =>
                      entry.reason === 'administrative-discharge' ||
                      entry.verification?.hospitalDischarge === 'confirmed'
                  )}
                >
                  {diff.discharges.map(entry => (
                    <MovementRow bed={entry.bedId} key={`dis-${entry.bedId}-${entry.rut}`}>
                      <div>
                        {entry.patientName}
                        <span className="ml-1.5 text-xs text-slate-600">
                          · {dischargeKindLabel[entry.kind] ?? entry.kind}
                        </span>
                        {entry.status === 'Fallecido' && (
                          <span className="ml-1 text-red-600">(Fallecido)</span>
                        )}
                        {entry.historicalMovementRecorded ? (
                          <span className="ml-1 font-medium text-teal-700">
                            → ya registrado el {ddmmyyyy(entry.correctedDay)}; se retirará la copia
                            de este censo sin agregar otro egreso
                          </span>
                        ) : (
                          previousDays.has(entry.correctedDay ?? '') && (
                            <span className={`ml-1 font-medium ${SYNC_TONE.info.text}`}>
                              → se grabará el {ddmmyyyy(entry.correctedDay)}
                              {entry.correctedTime ? ` ${entry.correctedTime} (hora isla)` : ''}, no
                              hoy
                            </span>
                          )
                        )}
                      </div>
                      {entry.associatedClinicalCrib && (
                        <div className="text-xs text-slate-600">
                          ↳ Alta asociada — {entry.associatedClinicalCrib.patientName}{' '}
                          <span className="text-slate-500">(cuna RN)</span>
                        </div>
                      )}
                    </MovementRow>
                  ))}
                </Section>
                <Section
                  title="Pendientes de alta administrativa (se mantienen en cama)"
                  count={diff.pendingAdministrativeDischarges.length}
                >
                  {diff.pendingAdministrativeDischarges.map(entry => (
                    <MovementRow bed={entry.bedId} key={`pnd-${entry.bedId}-${entry.rut}`}>
                      <div>
                        {entry.patientName}
                        <span className="block text-xs text-slate-600">
                          {entry.signal === 'clinical-closure'
                            ? 'cierre clínico registrado; egreso hospitalario aún no detectado'
                            : 'no aparece en Ficha Médico; se conserva en cama hasta confirmar el egreso'}
                        </span>
                      </div>
                      <VerificationBadges verification={entry.verification} />
                    </MovementRow>
                  ))}
                </Section>

                <HistoricalReconstructionReview conflicts={historicalConflicts} />

                {bedCollisions.length > 0 && (
                  <EquivalentBedCollisionReview
                    collisions={bedCollisions}
                    reservedTargetBedIds={reservedCollisionTargetBedIds}
                    onChange={setCollisionResolutions}
                  />
                )}

                <Section title="Cambios que requieren revisión" count={blockingConflicts.length}>
                  {blockingConflicts.map((entry, index) => (
                    <li key={`con-${index}`} className={SYNC_TONE.review.text}>
                      {entry.scope === 'clinical-crib'
                        ? `${entry.patientName}: `
                        : entry.bedId
                          ? `${entry.bedId}: `
                          : ''}
                      {entry.reason}
                    </li>
                  ))}
                </Section>

                <Section
                  title="Egresos no registrados en HHR (se agregarán a altas)"
                  count={diff.reportEgresos?.length ?? 0}
                  confirmedDischarges
                >
                  {(diff.reportEgresos ?? []).map((entry, index) => (
                    <MovementRow bed={entry.bedLabel || '—'} key={`rep-${entry.run}-${index}`}>
                      {entry.patientName} <span className="text-slate-500">({entry.run})</span>:{' '}
                      {dischargeKindLabel[entry.kind] ?? entry.kind}
                      {entry.destino && <span className="text-slate-600"> · {entry.destino}</span>}
                      <RayenReportEgresoStamp
                        entry={entry}
                        isPreviousDay={previousDays.has(entry.correctedDay ?? '')}
                      />
                      {entry.status === 'Fallecido' && (
                        <span className="ml-1 text-red-600">(Fallecido)</span>
                      )}
                    </MovementRow>
                  ))}
                </Section>

                <ClinicalCribDischargeRepairReview repairs={diff.clinicalCribDischargeRepairs} />
                <RayenPreviousDayReview
                  edits={previousDayEdits}
                  hasActionablePreviousDayEdit={hasActionablePreviousDayEdit}
                  accepted={acceptedPreviousDays}
                  onChange={setAcceptedPreviousDays}
                />
              </div>
            )}
          </>
        )}

        {error && (
          <details
            className={`mt-4 rounded-lg border p-3 text-sm ${SYNC_TONE.review.surface}`}
            open
          >
            <summary className="cursor-pointer font-semibold">
              La sincronización quedó pendiente
            </summary>
            <p className="mt-2 leading-relaxed">{error}</p>
          </details>
        )}
        <NeonatalSourceChanges
          changes={diff?.neonatalSourceChanges}
          acceptedEpisodes={neonatalSourceAcknowledgements}
          onChange={setNeonatalSourceAcknowledgements}
        />
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 px-4 py-2.5">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
        >
          {!hasChanges || isApplied ? 'Listo' : 'Cancelar'}
        </button>
        {showReview && hasChanges && (
          <RayenImportConfirmButton
            onConfirm={onConfirm}
            previousDays={acceptedPreviousDays}
            collisions={collisionResolutions}
            hasCollisions={bedCollisions.length > 0}
            cma={cmaAdmissionResolutions}
            needsCma={needsCmaAdmissionAck}
            neonatal={neonatalResolutions}
            neonatalReviews={diff.neonatalPlacementReviews ?? []}
            neonatalSourceChanges={diff.neonatalSourceChanges ?? []}
            neonatalSourceAcknowledgements={neonatalSourceAcknowledgements}
            disabled={
              !hasChanges ||
              !allBedCollisionsResolved ||
              (needsCmaAdmissionAck && !areCmaAdmissionsResolved(diff, cmaAdmissionResolutions))
            }
            label={confirmLabel}
          />
        )}
      </div>
    </BaseModal>
  );
};
