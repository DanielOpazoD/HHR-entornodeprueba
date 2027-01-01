import { describe, it, expect, vi } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { DataFactory } from '@/tests/factories/DataFactory';
import { seedClinicalCarryover } from '@/services/repositories/clinicalCarryoverSeed';
import { preparePatientForCarryover } from '@/services/repositories/dailyRecordClinicalDomainService';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import {
  recoveryCases,
  occupancyKey,
  deviceEvidence,
  type RecoveryCase,
} from '@/features/rayen-import/domain/rayenRecoveryCases';
import { signReview, ownerKey, reviewApplies } from '@/features/rayen-import/domain/reviewReceipt';
import {
  movementPatch,
  movementOptions,
  reversibleMove,
} from '@/features/rayen-import/workflow/movementReview';
import { reviewHistory } from '@/features/rayen-import/domain/reviewHistory';
import { identityPatch, canConfirmIdentity } from '@/features/rayen-import/domain/identityReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  describeStructuralConflicts,
  collectSafeClinicalEpisodeIds,
} from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import { recurringIssues } from '@/features/rayen-import/domain/recurringIssues';
import { reviewDevices } from '@/features/rayen-import/domain/deviceReview';
import { applyPatches } from '@/utils/patchUtils';
import type { PatientData } from '@/types/domain/patient';

const day = '2026-12-14',
  next = '2026-12-15',
  at = day + 'T16:00:00Z';
const patient = (bed = 'R1', rut = '12345678-5'): PatientData => ({
  ...createEmptyPatient(bed),
  patientName: 'Demo ' + bed,
  clinicalEpisodeId: 'episode-' + bed,
  rut,
  admissionDate: day,
  age: '25',
  devices: ['CUP'],
});
const sign = (item: RecoveryCase) => ({
  at,
  day,
  episode: item.episode,
  by: 'Turno uno',
  actorId: 'A',
  evidence: item.evidence,
  runId: item.runId,
});
function make(p = patient(), date = day) {
  const coverage = {
    total: 1,
    completed: 0,
    errors: 1,
    sourceErrors: 1,
    completedAt: at,
    issues: [
      {
        source: 'devices' as const,
        reason: 'source_timeout' as const,
        bedId: 'R1',
        diagnostic: { clinicalEpisodeId: p.clinicalEpisodeId, censusDate: date },
      },
    ],
  };
  return DataFactory.createMockDailyRecord(date, {
    beds: { R1: p, R2: patient('R2', '22222222-2') },
    rayenSync: { at, by: 'Demo', runId: date, status: 'partial', coverage },
    rayenSyncHistory: [
      {
        id: date,
        by: 'Demo',
        sourceDate: date,
        startedAt: at,
        status: 'partial',
        coverage,
        structuralReview: {
          historicalCorrectionsPending: false,
          historicalCorrectionsRequireFreshCapture: false,
          isolatedConflicts: 0,
          movementChecks: [
            { bedId: 'R1', occupancyKey: occupancyKey(p), reportedBedId: 'R3' },
            { bedId: 'R1', occupancyKey: occupancyKey(p) },
          ],
        },
      },
    ],
  });
}
function confirmed() {
  let r = make();
  for (const item of recoveryCases(r)) {
    const p = r.beds.R1!;
    if (item.kind === 'devices') {
      const { next: updated, active } = reviewDevices(
        p,
        { withdrawals: [{ index: -1, date: 'unknown' }], additions: [] },
        day,
        at,
        'A'
      );
      r.beds.R1 = {
        ...updated,
        deviceReview: {
          ...signReview(
            updated,
            { ...sign(item), evidence: deviceEvidence(updated) },
            undefined,
            'Sin dispositivos',
            ''
          ),
          active,
        },
      };
    } else r = applyPatches(r, movementPatch(r, item, 'R1', sign(item)));
  }
  return r;
}
describe('Decisiones por episodio', () => {
  it('bloquea episodios repetidos entre camas y cuna hasta que la asignación vuelve a ser única', () => {
    const r = make();
    const signed = confirmed();
    for (const record of [r, signed]) {
      const duplicate = { ...patient('R3'), clinicalEpisodeId: record.beds.R1!.clinicalEpisodeId };
      record.beds.R2!.clinicalCrib = { ...duplicate };
      record.beds.R3 = duplicate;
    }
    for (const record of [r, signed]) {
      expect(recoveryCases(record)).toEqual([]);
      expect(reviewHistory(record).some(row => row.correction)).toBe(false);
      record.beds.R3 = createEmptyPatient('R3');
      expect(recoveryCases(record)).toEqual([]);
      expect(reviewHistory(record).some(row => row.correction)).toBe(false);
      delete record.beds.R2!.clinicalCrib;
    }
    expect(recoveryCases(r)).toHaveLength(3);
    expect(reviewHistory(signed).filter(row => row.correction)).toHaveLength(3);
  });

  it('conserva tres respuestas después de dos copias consecutivas y reabre solo la evidencia diferente', () => {
    const first = confirmed();
    expect(recoveryCases(first)).toEqual([]);
    const a = first.beds.R1!;
    const b = seedClinicalCarryover(a, preparePatientForCarryover(a), day, next);
    const c = seedClinicalCarryover(b, preparePatientForCarryover(b), next, '2026-12-16');
    for (const [p, date] of [
      [b, next],
      [c, '2026-12-16'],
    ] as const) {
      const record = DailyRecordSchema.parse(JSON.parse(JSON.stringify(make(p, date))));
      expect(recoveryCases(record)).toEqual([]);
      expect(reviewHistory(record)).toHaveLength(3);
      expect(p.bedReview).toMatchObject({ actorId: 'A', at, day, validThrough: date });
      record.rayenSyncHistory![0]!.structuralReview!.movementChecks![0]!.reportedBedId = 'R4';
      expect(recoveryCases(record).map(i => i.kind)).toEqual(['bed']);
      record.beds.R1!.devices = ['VVP'];
      expect(recoveryCases(record).map(i => i.kind)).toEqual(['devices', 'bed']);
    }
    expect(a.bedReview?.validThrough).toBe(day);
  });
  it('solicita confirmación al servidor aunque la única evidencia sea la cama', () => {
    const a = confirmed().beds.R1!;
    a.devices = [];
    delete a.deviceInstanceHistory;
    delete a.deviceReview;
    delete a.dischargeReview;
    const b = seedClinicalCarryover(a, preparePatientForCarryover(a), day, next);
    expect(b.clinicalCarryover).toMatchObject({
      sourceDate: day,
      vitalsPending: false,
      devicesPending: false,
    });
    expect(b.bedReview?.validThrough).toBe(next);
  });
  it('no reutiliza una respuesta con un salto, otro documento u otro ingreso', () => {
    const a = confirmed().beds.R1!;
    for (const changes of [
      { rut: '22222222-2' },
      { clinicalEpisodeId: 'otro' },
      { admissionTime: '13:00' },
      { documentType: 'Pasaporte' as const },
    ]) {
      const b = seedClinicalCarryover(a, { ...a, ...changes }, day, next);
      expect(reviewApplies(b, b.bedReview!, next)).toBe(false);
    }
    const b = seedClinicalCarryover(a, a, day, '2026-12-16');
    expect(reviewApplies(b, b.bedReview!, '2026-12-16')).toBe(false);
  });
  it('rectifica el retiro de la instalación específica y conserva la autoría anterior', () => {
    const r = confirmed(),
      a = r.beds.R1!;
    const updated = reviewDevices(
      a,
      { withdrawals: [], additions: [], correctedWithdrawals: [{ index: 0, date: day }] },
      day,
      at,
      'B'
    );
    expect(updated.next.deviceInstanceHistory![0]).toMatchObject({
      removalDate: day,
      removedBy: 'B',
    });
    expect(a.deviceInstanceHistory![0]?.removalDate).toBeUndefined();
    expect(() =>
      reviewDevices(
        a,
        { withdrawals: [], additions: [], correctedWithdrawals: [{ index: 0, date: next }] },
        day,
        at,
        'B'
      )
    ).toThrow();
    const item = reviewHistory(r).find(row => row.correction?.kind === 'bed')!.correction!;
    const corrected = applyPatches(
      r,
      movementPatch(r, item, 'R1', {
        ...sign(item),
        at: day + 'T20:00:00Z',
        actorId: 'B',
        by: 'Turno dos',
      })
    );
    expect(() => movementPatch(corrected, item, 'R1', sign(item))).toThrow();
    const answers = reviewHistory(corrected).filter(row => row.title.startsWith('Cama'));
    expect(answers.map(row => [row.actorId, !!row.correction])).toEqual([
      ['B', true],
      ['A', false],
    ]);
  });
  it('rechaza una firma de otro día, evidencia o sincronización', () => {
    const r = make();
    const item = recoveryCases(r).find(i => i.kind === 'bed')!;
    for (const mismatch of [{ day: next }, { evidence: 'otra' }, { runId: 'otro' }]) {
      expect(() => movementPatch(r, item, 'R1', { ...sign(item), ...mismatch })).toThrow();
    }
    r.rayenSync!.runId = 'posterior';
    expect(() => movementPatch(r, item, 'R1', sign(item))).toThrow();
  });
  it('evita volver a instalar un dispositivo vigente con otro uso de mayúsculas', () => {
    const p = patient();
    expect(() =>
      reviewDevices(
        p,
        { withdrawals: [], additions: [{ type: 'cup', installationDate: day }] },
        day,
        at,
        'A'
      )
    ).toThrow();
    expect(p.devices).toEqual(['CUP']);
  });
  it('impide usar una revisión de dispositivos para mover al paciente', () => {
    const r = make();
    const item = recoveryCases(r).find(i => i.kind === 'devices')!;
    expect(movementOptions(r, item)).toBeNull();
    expect(() => movementPatch(r, item, 'R2', sign(item), ownerKey(r.beds.R2!))).toThrow();
  });
  it('exige intercambio explícito, protege a ambos y descarta una segunda ocupación distinta', () => {
    const r = make(),
      item = recoveryCases(r).find(row => row.kind === 'bed')!,
      peer = r.beds.R2!;
    const key = ownerKey(peer);
    expect(() => movementPatch(r, item, 'R2', sign(item))).toThrow();
    const patch = movementPatch(r, item, 'R2', sign(item), key);
    expect(patch['beds.R1']).toMatchObject({
      bedId: 'R1',
      clinicalEpisodeId: 'episode-R2',
      bedReview: { fromBedId: 'R2', confirmedBedId: 'R1', actorId: 'A' },
    });
    expect(patch['beds.R2']).toMatchObject({
      bedId: 'R2',
      clinicalEpisodeId: 'episode-R1',
      bedReview: { fromBedId: 'R1', confirmedBedId: 'R2' },
    });
    for (const changes of [
      { isBlocked: true },
      { clinicalCrib: patient('R3') },
      { rut: r.beds.R1!.rut },
      { clinicalEpisodeId: 'otro' },
      { clinicalEpisodeId: undefined },
    ]) {
      r.beds.R2 = { ...peer, ...changes };
      expect(() => movementPatch(r, item, 'R2', sign(item), key)).toThrow();
    }
    expect(movementOptions(r, item)?.swaps).toEqual([]);
  });
  it('bloquea un RUT duplicado y adopta nuevas correcciones del episodio sin volver a preguntar', () => {
    const r = make(),
      p = r.beds.R1!;
    const encounter = {
      encounterId: p.clinicalEpisodeId!,
      run: '100001314',
      firstGivenName: 'Demo',
      firstFamilyName: 'R1',
      bed: 'R1',
      room: 'R1',
    };
    const plan = () =>
      reconcileCensus(
        r,
        { capturedAt: at, facilityId: 1342, encounters: [encounter] },
        { reference: new Date(at) }
      );
    r.beds.R2!.rut = encounter.run;
    const diff = plan();
    expect(diff.updates).toEqual([]);
    const conflicts = describeStructuralConflicts(diff.conflicts);
    expect(collectSafeClinicalEpisodeIds(r, conflicts)).toEqual(['episode-R2']);
    const issue = conflicts[0]!;
    expect(issue.diagnostic?.source).toBe('identity');
    r.rayenSyncHistory![0]!.structuralReview!.issues = [
      { bedId: 'R1', reason: 'unconfirmed-principal-bed', diagnostic: issue.diagnostic },
    ];
    const items = recoveryCases(r),
      item = items[0]!;
    expect(items.map(i => i.kind)).toEqual(['identity']);
    expect(() => identityPatch(r, item, '111111111', sign(item))).toThrow();
    expect(canConfirmIdentity(r, item)).toBe(false);
    r.beds.R2!.rut = '22222222-2';
    for (const doc of [p.rut, encounter.run]) {
      const saved = applyPatches(r, identityPatch(r, item, doc, sign(item)));
      expect(saved.beds.R1?.identityReview?.actorId).toBe('A');
      expect(recoveryCases(saved).some(i => i.kind === 'identity')).toBe(false);
    }
    Object.assign(r, applyPatches(r, identityPatch(r, item, p.rut, sign(item))));
    expect(plan().conflicts).toEqual([]);
    encounter.run = '111111111';
    expect(plan().conflicts).toEqual([]);
    expect(plan().updates[0]?.changes).toContainEqual(
      expect.objectContaining({ field: 'rut', to: '11.111.111-1' })
    );
  });
  it('solo permite devolver a ambos ocupantes originales con la misma sesión de revisión', () => {
    const r = make();
    const item = recoveryCases(r).find(i => i.kind === 'bed')!;
    const peerKey = ownerKey(r.beds.R2!);
    const saved = applyPatches(r, movementPatch(r, item, 'R2', sign(item), peerKey));
    const correction = reviewHistory(saved).find(
      row => row.correction?.kind === 'bed' && row.correction.episode === item.episode
    )!.correction!;
    const undo = { at, from: 'R1', to: 'R2', episode: item.episode, runId: item.runId, peerKey };
    expect(reversibleMove(saved, undo, correction, 'A')).toBe(true);
    expect(reversibleMove(saved, undo, correction, 'B')).toBe(false);
    const restored = applyPatches(
      saved,
      movementPatch(
        saved,
        correction,
        'R1',
        { ...sign(correction), at: day + 'T17:00:00Z' },
        peerKey
      )
    );
    for (const bed of ['R1', 'R2']) {
      expect(restored.beds[bed]?.clinicalEpisodeId).toBe(r.beds[bed]?.clinicalEpisodeId);
      expect(restored.beds[bed]?.bedReview).toMatchObject({
        fromBedId: bed,
        confirmedBedId: bed,
        previous: [{ at, actorId: 'A' }],
      });
    }
    const peer = saved.beds.R1!;
    for (const change of [
      { isBlocked: true },
      { clinicalEpisodeId: 'another' },
      { bedReview: undefined },
      { bedReview: { ...peer.bedReview!, runId: 'otra' } },
      { clinicalCrib: patient('R3') },
    ]) {
      saved.beds.R1 = { ...peer, ...change };
      expect(reversibleMove(saved, undo, correction, 'A')).toBe(false);
    }
    saved.beds.R1 = peer;
    saved.rayenSync!.runId = 'new';
    expect(reversibleMove(saved, undo, correction, 'A')).toBe(false);
  });
  it('mide los intentos conservados, omite tiempos inválidos y cuenta una sola vez un intercambio', async () => {
    const r = make();
    const item = recoveryCases(r).find(i => i.kind === 'bed')!;
    const patch = movementPatch(r, item, 'R2', sign(item), ownerKey(r.beds.R2!));
    const saved = applyPatches(r, patch);
    const complete = {
      id: 'auto',
      startedAt: at,
      completedAt: day + 'T16:00:04Z',
      by: 'Demo',
      status: 'complete' as const,
      policy: { mode: 'auto' as const, revision: 1 },
    };
    saved.rayenSyncHistory = [
      complete,
      { ...complete, id: day, completedAt: day + 'T16:00:06Z' },
      {
        ...complete,
        id: 'bootstrap',
        reviewRequirement: 'day_bootstrap',
        completedAt: day + 'T15:59:00Z',
      },
    ];
    const report = await recurringIssues(
      day,
      async date => (date === day ? saved : undefined),
      () => {}
    );
    expect(report).toMatchObject({
      attempts: 3,
      decisions: 1,
      automatic: 1,
      timed: 2,
      averageSeconds: 5,
    });
    expect(JSON.stringify(report)).not.toContain('Demo');
  });
  it('cuenta una vez por intento y día con cobertura incompleta y corta al cambiar sesión', async () => {
    const r = make(),
      event = r.rayenSyncHistory![0]!;
    const read = vi.fn(async (date: string) => {
      if (date === '2026-12-12') throw new Error();
      if (date === day) return { ...r, rayenSyncHistory: [event, event] };
      return date === '2026-12-13'
        ? { ...r, date, rayenSyncHistory: [{ ...event, id: 'prior' }] }
        : undefined;
    });
    const report = await recurringIssues(day, read, () => {});
    expect(report).toMatchObject({ days: 2, attempts: 2, unavailable: 1 });
    expect(report.rows.find(row => row.cause === 'census / bed-difference')).toMatchObject({
      count: 2,
      days: 2,
    });
    expect(JSON.stringify(report)).not.toContain('episode-R1');
    expect(read).toHaveBeenCalledTimes(7);
    await expect(
      recurringIssues(day, read, () => {
        throw new Error('Otra sesión');
      })
    ).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(7);
  });
});
