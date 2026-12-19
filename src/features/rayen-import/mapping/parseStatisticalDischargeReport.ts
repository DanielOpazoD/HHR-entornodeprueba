import { isValidRut, normalizeForeignDocument, normalizeRut } from '@/utils/rutUtils';
import { buildSortableLocalTimestamp } from '@/utils/strictIsoInstant';

export interface StatisticalUnitTransfer {
  changedAt: string;
  unit: string;
}

export interface StatisticalDischargeEvidence {
  run: string;
  /**
   * Present when an episode uses an alternate DEIS Field 5 identifier instead of 1.RUN:
   * - 'maternal': Field 5 code 2 (RUN Materno/progenitor(a))
   * - 'foreign-document': Field 5 codes 4 (Pasaporte), 5 (Documento país de origen) or 6 (FONASA)
   */
  identifierKind?: 'maternal' | 'foreign-document';
  admissionAt: string;
  admissionUnit: string;
  dischargeAt: string;
  transfers: StatisticalUnitTransfer[];
  isDead?: boolean;
}

const compactBoxedDigits = (value: string): string =>
  value.replace(/\b\d(?:\s+\d)+\b/g, digits => digits.replace(/\s+/g, ''));

const toTimestamp = (day: string, month: string, year: string, hour: string, minute: string) => {
  const shortYear = Number(year);
  const fullYear =
    year.length === 4 ? shortYear : shortYear >= 70 ? 1900 + shortYear : 2000 + shortYear;
  return (
    buildSortableLocalTimestamp(
      fullYear,
      Number(month),
      Number(day),
      Number(hour),
      Number(minute),
      0
    ) ?? ''
  );
};

const movementFromLine = (
  line: string,
  marker: RegExp,
  requireUnit = true
): { changedAt: string; unit: string } | null => {
  const normalized = line.replace(/\s+/g, ' ').trim();
  const header = marker.exec(normalized);
  if (!header) return null;
  const payload = normalized.slice(header[0].length).trim();
  const stamp =
    /^(\d\s*\d)\s*-\s*(\d\s*\d)\s+(\d\s*\d)\s*-\s*(\d\s*\d)\s*-\s*((?:\d\s*){2,4})(?:\s+(.+))?$/.exec(
      payload
    );
  if (!stamp) return null;
  const [h = '', mi = '', d = '', mo = '', y = ''] = stamp
    .slice(1, 6)
    .map(value => (value ?? '').replace(/\s+/g, ''));
  const changedAt = toTimestamp(d, mo, y, h, mi);
  const unit = (stamp[6] || '').replace(/\s+(?:\d\s*){3}$/, '').trim();
  return changedAt && (!requireUnit || unit) ? { changedAt, unit } : null;
};

const reportRun = (text: string): string => {
  const lines = String(text || '').split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const marker = /\b1\.RUN:\s*(.*)$/i.exec(line);
    if (!marker) continue;
    const candidates = [marker[1] ?? '', lines[index + 1] ?? '', lines[index + 2] ?? ''];
    for (const candidate of candidates) {
      const normalized = compactBoxedDigits(candidate);
      const match = /(?:^|\s)(\d{1,8})\s*-\s*([0-9K])\b/i.exec(normalized);
      if (!match) continue;
      const run = normalizeRut(`${match[1]}${match[2]}`);
      if (isValidRut(run)) return run;
    }
  }
  return '';
};

const maternalReportRun = (text: string): string => {
  const lines = text.split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim());
  // Field 5 selects identifier type 2. The printed legend alone proves nothing.
  if (!lines.some(line => /^5\s+2(?:\s|$)/.test(line))) return '';
  const at = lines.findIndex(line => /N[°oº]\s+de Pasaporte u otro documento/i.test(line));
  if (at < 0) return '';
  const values = lines.slice(at + 1, at + 5).flatMap(line => {
    const candidate = line.replace(/\s+54\s+IDENTIDAD.*$/i, '').replace(/[\s-]/g, '');
    return /^\d{6,8}[0-9K]$/i.test(candidate) && isValidRut(candidate)
      ? [normalizeRut(candidate)]
      : [];
  });
  return values.length === 1 ? (values[0] ?? '') : '';
};

const DEIS_NEXT_SECTION_LINE =
  /^(?:8\s+EDAD|9\s+UNIDAD|10\s+FECHA|11\s+PA[IÍ]S|12\s+NACIONALIDAD|13\s+PUEBLO|14\s+DOMICILIO|24\s+INGRESO|25\s+1er|26\s+2[°oº]|27\s+3er|28\s+4[°oº]|29\s+EGRESO|30\s+D[IÍ]AS)\b/i;

const DEIS_FORM_LEGEND_LINE =
  /^\d+[.)]\s|\b(?:EDAD|UNIDAD|MEDIDA|IDENTIDAD|MASCULINO|FEMENINA|TRANSG[EÉ]NERO|BINARIE|REVELADO|OTRA|A[ÑN]OS|MESES|D[IÍ]AS|HORAS|PA[IÍ]S|ORIGEN|INGRESO|TRASLADO|EGRESO|ESTAD[IÍ]A|VIVO|FALLECIDO|SEXO|PASAPORTE|DOCUMENTO|DOMICILIO|COMUNA|PREVISI[OÓ]N|FECHA)\b/i;

/**
 * Extracts DEIS Field 5 alternate document identifiers (4 = Pasaporte, 5 = Documento país de
 * origen, 6 = FONASA) printed under «N° de Pasaporte u otro documento». Never matches Field 5
 * code 1 (RUN) or code 2 (RUN materno), preserving ID-01 separation.
 */
const foreignReportDocument = (text: string): string => {
  const lines = text.split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim());
  if (!lines.some(line => /^5\s+[456](?:\s|$)/.test(line))) return '';
  const at = lines.findIndex(line => /N[°oº]\s+de Pasaporte u otro documento/i.test(line));
  if (at < 0) return '';
  const values: string[] = [];
  for (const line of lines.slice(at + 1, at + 5)) {
    if (DEIS_NEXT_SECTION_LINE.test(line)) break;
    const stripped = line.replace(/\s*54\s+IDENTIDAD.*$/i, '').trim();
    if (!stripped || DEIS_FORM_LEGEND_LINE.test(stripped)) continue;
    const candidate = normalizeForeignDocument(stripped);
    if (/^[A-Z0-9]{4,24}$/.test(candidate) && /\d/.test(candidate)) {
      values.push(candidate);
    }
  }
  return values.length === 1 ? (values[0] ?? '') : '';
};

/** Parses only the temporal and unit evidence needed for historical census reconstruction. */
export const parseStatisticalDischargeEvidence = (
  text: string,
  options: { allowMaternalIdentifier?: boolean; allowForeignDocument?: boolean } = {}
): StatisticalDischargeEvidence | null => {
  const lines = String(text || '').split(/\r?\n/);
  const admission = lines
    .map(line => movementFromLine(line, /^24\s+INGRESO\b/i))
    .find((value): value is NonNullable<typeof value> => value !== null);
  const discharge = lines
    // The official form prints the discharge unit in a separate box, not on line 29.
    .map(line => movementFromLine(line, /^29\s+EGRESO\b/i, false))
    .find((value): value is NonNullable<typeof value> => value !== null);
  const personalRun = reportRun(text);
  const maternalRun =
    !personalRun && options.allowMaternalIdentifier ? maternalReportRun(text) : '';
  const foreignDocument =
    !personalRun && !maternalRun && options.allowForeignDocument ? foreignReportDocument(text) : '';
  const run = personalRun || maternalRun || foreignDocument;
  const identifierKind = personalRun
    ? undefined
    : maternalRun
      ? ('maternal' as const)
      : foreignDocument
        ? ('foreign-document' as const)
        : undefined;
  if (!run || !admission || !discharge || discharge.changedAt < admission.changedAt) return null;

  const transferMarker = /^(?:25\s+1er|26\s+2[°o]|27\s+3er|28\s+4[°o])\s+TRASLADO\s*\*?/i;
  const transfers: StatisticalUnitTransfer[] = [];
  let ordinal = 0;
  for (const line of lines) {
    const normalized = line.replace(/\s+/g, ' ').trim();
    const marker = transferMarker.exec(normalized);
    if (!marker) continue;
    const payload = normalized.slice(marker[0].length).trim();
    if (!payload.replace(/[-\s]/g, '')) continue;
    const nextOrdinal = Number(normalized.slice(0, 2)) - 24;
    if (nextOrdinal !== ordinal + 1) return null;
    ordinal = nextOrdinal;
    const transfer = movementFromLine(line, transferMarker);
    // An unreadable filled row is missing evidence, never proof of an unchanged unit.
    if (
      !transfer ||
      transfer.changedAt < admission.changedAt ||
      transfer.changedAt > discharge.changedAt
    )
      return null;
    const lastTransfer = transfers.at(-1);
    if (lastTransfer && transfer.changedAt < lastTransfer.changedAt) return null;
    const prior = transfers.find(item => item.changedAt === transfer.changedAt);
    if (prior && prior.unit !== transfer.unit) return null;
    if (!prior) transfers.push(transfer);
  }
  transfers.sort((a, b) => a.changedAt.localeCompare(b.changedAt));

  const condition = /(?:31\s+)?1\)\s*VIVO\s+2\)\s*FALLECIDO\s+([12])\b/i.exec(
    String(text || '').replace(/\s+/g, ' ')
  )?.[1];

  return {
    run,
    ...(identifierKind ? { identifierKind } : {}),
    admissionAt: admission.changedAt,
    admissionUnit: admission.unit,
    dischargeAt: discharge.changedAt,
    transfers,
    ...(condition ? { isDead: condition === '2' } : {}),
  };
};

export const confirmsHospitalizationAt = (
  evidence: StatisticalDischargeEvidence,
  cutoff: string
): boolean => evidence.admissionAt <= cutoff && cutoff < evidence.dischargeAt;

export const hasUnitTransferAtOrBefore = (
  evidence: StatisticalDischargeEvidence,
  cutoff: string
): boolean => evidence.transfers.some(transfer => transfer.changedAt <= cutoff);
