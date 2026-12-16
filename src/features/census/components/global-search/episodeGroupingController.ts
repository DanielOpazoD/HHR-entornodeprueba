import type { MasterPatient, HospitalizationEvent } from '@/types/domain/patientMaster';
import type { GroupedEpisode } from './globalSearchContracts';
import type {
  PatientHistoryResult,
  PatientMovement,
} from '@/features/census/services/patientHistoryService';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { diffCalendarDays } from '@/utils/clinicalDateUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';

const days = (start: string, end: string) => Math.max(diffCalendarDays(start, end) ?? 0, 0);

const eventFromMovement = (m: PatientMovement, index: number): HospitalizationEvent => ({
  id: `${m.date}-history-${m.type}-${m.bedId}-${index}`,
  date: m.date,
  bedName: m.bedName,
  type:
    m.type === 'admission'
      ? 'Ingreso'
      : m.type === 'transfer'
        ? 'Traslado'
        : m.details === 'Fallecimiento'
          ? 'Fallecimiento'
          : 'Egreso',
  diagnosis: m.type === 'discharge' && m.details ? m.details : 'S/D',
  ...(m.type === 'transfer' ? { receivingCenter: m.details } : {}),
});

// A date-only index may list a closing event before its own admission.
function indexedEvents(events: HospitalizationEvent[]) {
  const deaths = new Set(events.filter(e => e.type === 'Fallecimiento').map(e => e.date));
  const sorted = events
    .filter(e => e.type !== 'Egreso' || !deaths.has(e.date))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || Number(b.type === 'Ingreso') - Number(a.type === 'Ingreso')
    );
  // When a stay is already open, its exit precedes the next admission on the same day.
  let open = false;
  for (let i = 0; i < sorted.length; i++) {
    const event = sorted[i],
      next = sorted[i + 1];
    if (!event) continue;
    if (
      open &&
      event.type === 'Ingreso' &&
      next?.date === event.date &&
      (next.type === 'Traslado' || next.type === 'Egreso')
    ) {
      sorted[i] = next;
      sorted[i + 1] = event;
      open = false;
    } else open = event.type === 'Ingreso';
  }
  return sorted;
}

export const groupEpisodesAsBlocks = (
  index: HospitalizationEvent[],
  history?: PatientHistoryResult | null
): GroupedEpisode[] => {
  const blocks: GroupedEpisode[] = [];
  const byId = new Map<string, GroupedEpisode>();
  const byDate = new Map<string, GroupedEpisode>();
  let current: GroupedEpisode | undefined;

  function append(event: HospitalizationEvent, movement?: PatientMovement) {
    const id = resolveAccreditedClinicalEpisodeId(movement);
    if (event.type !== 'Ingreso') {
      const target =
        (id && byId.get(id)) ||
        (movement?.admissionDate ? byDate.get(movement.admissionDate) : current);
      if (
        target &&
        !target.discharge &&
        (!id || !target.clinicalEpisodeId || id === target.clinicalEpisodeId)
      ) {
        target.discharge = event;
        target.clinicalEpisodeId ||= id;
        target.daysOfStay = days(target.admission.date, event.date);
        target.diagnosis ||= event.diagnosis;
        target.bedName ||= event.bedName || '';
        if (target === current) current = undefined;
        return;
      }
      // A distinct orphan exit can share the date key of the visible bed.
      const sameDay = byDate.get(movement?.admissionDate || event.date);
      if (sameDay) sameDay.sharedAdmissionDate = true;
    }
    const block: GroupedEpisode = {
      id: event.id,
      admission: event,
      discharge: null,
      diagnosis: event.diagnosis || '',
      bedName: event.bedName || '',
      daysOfStay: null,
      clinicalEpisodeId: id,
      lastSeenDate: movement?.lastSeenDate,
    };
    blocks.push(block);
    if (event.type !== 'Ingreso') return;
    if (current) current.lastSeenDate ||= current.admission.date;
    current = block;
    if (id) byId.set(id, block);
    const previous = byDate.get(event.date);
    if (previous) previous.sharedAdmissionDate = block.sharedAdmissionDate = true;
    byDate.set(event.date, block);
    if (movement?.admissionDate) byDate.set(movement.admissionDate, block);
  }

  // History is already chronological. Use the index only when no daily events were available.
  for (const m of history?.movements ?? []) {
    if (m.type === 'internal_move' || m.type === 'stay') {
      if (current && m.date > (current.lastSeenDate || '')) current.lastSeenDate = m.date;
    } else append(eventFromMovement(m, blocks.length), m);
  }
  if (!blocks.length) for (const event of indexedEvents(index)) append(event);
  if (current && current === blocks.at(-1))
    current.daysOfStay = days(current.admission.date, getTodayISO());
  else if (current) current.lastSeenDate ||= current.admission.date;
  return blocks.reverse();
};

export const resolveEpisodeCensusTargetDate = (
  episode: GroupedEpisode,
  openEpisodeLastSeenDate?: string | null
): string =>
  episode.discharge?.date ||
  episode.lastSeenDate ||
  (episode.admission.type === 'Ingreso' && openEpisodeLastSeenDate) ||
  episode.admission.date;

export const buildPatientEpisodes = (
  patient: MasterPatient,
  history: PatientHistoryResult | null
): GroupedEpisode[] => {
  const groupedEpisodes = groupEpisodesAsBlocks(patient.hospitalizations ?? [], history);
  const latest = groupedEpisodes[0];
  if (
    latest?.admission.type === 'Ingreso' &&
    !latest.clinicalEpisodeId &&
    !latest.sharedAdmissionDate &&
    (patient.lastAdmission ? latest.admission.date === patient.lastAdmission : !latest.discharge)
  ) {
    const id = resolveAccreditedClinicalEpisodeId({
      clinicalEpisodeId: patient.lastClinicalEpisodeId,
    });
    if (id && !groupedEpisodes.some(episode => episode.clinicalEpisodeId === id))
      latest.clinicalEpisodeId = id;
  }
  return groupedEpisodes;
};
