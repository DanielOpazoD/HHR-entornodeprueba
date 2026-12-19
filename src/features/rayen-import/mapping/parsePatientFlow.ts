import { mapRayenBed } from './bedMapping';
import { buildSortableLocalTimestamp } from '@/utils/strictIsoInstant';
import { normalizeRut } from '@/utils/rutUtils';

export interface PatientBedMovement {
  changedAt: string;
  bedId: string;
  sourceBedLabel: string;
}

export interface PatientFlowPlacement {
  changedAt: string;
  bedId: string | null;
  sourceBedLabel: string;
}

export interface PatientFlowTimeWindow {
  notBefore?: string;
  notAfter?: string;
}

export interface PatientFlowRow {
  changedAt: string;
  bedId: string | null;
  sourceBedLabel: string;
  sourceLocation: string;
}

const toSortableLocalTimestamp = (date: string, time: string): string => {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  const clock = /^(\d{2}):(\d{2}):(\d{2})$/.exec(time);
  if (!match || !clock) return '';
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const [hour, minute, second] = [Number(clock[1]), Number(clock[2]), Number(clock[3])];
  return buildSortableLocalTimestamp(year, month, day, hour, minute, second) ?? '';
};

const roomFromFlowLocation = (location: string): string | undefined =>
  /\bCMA\s*(?:R[1-4]|N(?:EO)?[12]|H[1-6]C[12])\b/i.exec(location)?.[0] ??
  /\bHabitaci[oó]n\s*0*[1-6]\b/i.exec(location)?.[0] ??
  /\bRecuperaci[oó]n\s*0*[1-4]\b/i.exec(location)?.[0] ??
  /\bNeo\s*0*[12]\b/i.exec(location)?.[0];

/** null means malformed evidence. Only a valid empty report can support admission fallback. */
export const parsePatientFlowTimeline = (text: string): PatientFlowRow[] | null => {
  const rows: PatientFlowRow[] = [];

  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    const row = /^(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{2}:\d{2}:\d{2})\s+(.+)$/.exec(line);
    const [, dateRaw, timeRaw, sourceLocation] = row ?? [];
    if (!dateRaw || !timeRaw || !sourceLocation) continue;

    // Jasper prints the entire bed name (e.g. "BOX 4 UEA") in its final column.
    // Match only that suffix: an earlier room label cannot replace an unknown final bed.
    const sourceBedLabel =
      /\b(?:Pabell[oó]n[-\s]*R[12]|P[-\s]*R[12])(?:\s+CMA)?$/i.exec(sourceLocation)?.[0] ??
      /\bBOX\s*\d+(?:\s*UEA)?$/i.exec(sourceLocation)?.[0] ??
      sourceLocation.split(' ').at(-1) ??
      '';
    const changedAt = toSortableLocalTimestamp(dateRaw, timeRaw);
    if (!changedAt) return null;

    rows.push({
      changedAt,
      bedId: mapRayenBed({
        room: roomFromFlowLocation(sourceLocation),
        bed: sourceBedLabel,
        service: sourceLocation,
      }).bedId,
      sourceBedLabel,
      sourceLocation,
    });
  }

  return rows.sort((a, b) => a.changedAt.localeCompare(b.changedAt));
};

export const latestPatientFlowPlacement = (
  timeline: readonly PatientFlowRow[] | null,
  window: PatientFlowTimeWindow = {}
): PatientFlowPlacement | null => {
  if (!timeline?.length) return null;
  const rows = timeline.filter(
    row =>
      (!window.notBefore || row.changedAt >= window.notBefore) &&
      (!window.notAfter || row.changedAt <= window.notAfter)
  );
  const latestTimestamp = rows.at(-1)?.changedAt;
  if (!latestTimestamp) return null;
  const latestRows = rows.filter(row => row.changedAt === latestTimestamp);
  const distinctPlacements = new Set(
    latestRows.map(row =>
      row.bedId ? `bed:${row.bedId}` : `external:${row.sourceBedLabel.trim().toUpperCase()}`
    )
  );
  const latestRow = latestRows[0];
  if (distinctPlacements.size !== 1 || !latestRow) return null;
  const { changedAt, bedId, sourceBedLabel } = latestRow;
  return { changedAt, bedId, sourceBedLabel };
};

export const latestPatientFlowMovement = (
  text: string,
  window: PatientFlowTimeWindow = {}
): PatientBedMovement | null => {
  const placement = latestPatientFlowPlacement(parsePatientFlowTimeline(text), window);
  return placement?.bedId ? { ...placement, bedId: placement.bedId } : null;
};

/** RUN printed in the report header; returned normalized and used only for identity validation. */
export const patientRunFromFlowReport = (text: string): string => {
  const runs = new Set(
    [...String(text || '').matchAll(/\bRUN\s*:\s*([0-9.kK-]+)/gi)]
      .map(match => normalizeRut(match[1]))
      .filter(Boolean)
  );
  return runs.size === 1 ? ([...runs][0] ?? '') : '';
};

/** Read the complete personal identifier, including numeric passports, from explicit headers. */
export const patientIdentifierFromFlowReport = (text: string): string => {
  const values = new Set(
    [
      ...String(text || '').matchAll(
        /\b(?:N[uú]mero de Identificaci[oó]n|Pasaporte|RUN)\s*:\s*([A-Za-z0-9.-]+)/gi
      ),
    ].map(match => (match[1] ?? '').replace(/[.-]/g, '').toUpperCase())
  );
  return values.size === 1 ? ([...values][0] ?? '') : '';
};

/**
 * A newborn admitted at birth has no RUN yet: Eloísa prints only its delivery-receipt folio. The
 * folio identifies no one outside that episode, so it is never compared as a RUN.
 */
export const hasBirthReceiptOnlyIdentity = (text: string): boolean =>
  // The folio value can wrap onto the next line of the PDF header: the label is the evidence.
  /\bN[uú]mero Folio Comprobante de Parto\s*:/i.test(text) &&
  !/\b(?:RUN|N[uú]mero de Identificaci[oó]n|Pasaporte)\s*:/i.test(text) &&
  !/\bRUN\s+Materno\/progenitor\(a\)\s*:/i.test(text);

/** Parental RUN is a separate identity, valid only for an explicitly known newborn episode. */
export const maternalRunFromFlowReport = (text: string): string => {
  const runs = new Set(
    [...String(text || '').matchAll(/\bRUN\s+Materno\/progenitor\(a\)\s*:\s*([0-9.kK-]+)/gi)]
      .map(match => normalizeRut(match[1]))
      .filter(Boolean)
  );
  return runs.size === 1 ? ([...runs][0] ?? '') : '';
};
