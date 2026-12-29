import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import {
  pendingClinicalCribDischargeIdentities,
  withClinicalCribDefaults,
} from '@/features/rayen-import/domain/clinicalCribPlacementPolicy';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { reconcileClinicalCribs } from '@/features/rayen-import/domain/reconcileClinicalCribs';
import { dropRedundantUnverifiedReportConflicts } from '@/features/rayen-import/domain/redundantReportRowConflicts';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it } from 'vitest';

describe('reconcileClinicalCribs.documentIdentity', () => {
  const reference = new Date('2026-07-08T20:00:00-06:00');
  const encounter: RayenEncounter = {
    encounterId: 'NEW',
    run: 'AB123456',
    firstGivenName: 'RN sintético',
    firstFamilyName: '',
    birthDate: '2026-07-08',
    service: 'Pediatría',
    room: 'Cunas',
    bed: 'CH5C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control',
    clinicalCribParentBedId: 'H5C1',
  };
  const patient = (
    rut: string,
    documentType: PatientData['documentType'] = 'Pasaporte',
    episode = 'OLD-A'
  ): PatientData => ({
    ...rayenToPatientData(encounter, reference).patient,
    bedId: 'H5C1',
    rut,
    documentType,
    clinicalEpisodeId: episode,
    patientName: 'RN sintético',
    handoffNote: `Nota ${episode}`,
    pathology: 'Anterior',
  });
  const record = (a: PatientData, b?: PatientData, targetOccupied = true): DailyRecord => {
    const mother = rayenToPatientData(
      {
        ...encounter,
        encounterId: 'MOTHER',
        run: '100001314',
        birthDate: '1980-01-01',
        firstGivenName: 'Madre sintética',
        room: 'H5',
        bed: 'C1',
      },
      reference
    ).patient;
    return {
      date: '2026-07-08',
      beds: {
        H5C1: { ...mother, ...(targetOccupied ? { clinicalCrib: a } : {}) },
        ...(b ? { H5C2: { ...mother, bedId: 'H5C2', clinicalCrib: b } } : {}),
        ...(!targetOccupied ? { H5C3: { ...mother, bedId: 'H5C3', clinicalCrib: a } } : {}),
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      activeExtraBeds: [],
    };
  };
  const candidate = (incoming: PatientData, source: RayenEncounter = encounter) => ({
    encounter: source,
    mapped: { ...rayenToPatientData(source, reference), bedId: 'H5C1', patient: incoming },
  });
  const reconcile = (
    current: DailyRecord,
    incoming: PatientData,
    source = encounter,
    usesMaternalRun = false,
    pending: ReadonlySet<string> = new Set()
  ) => {
    const diff = createEmptyCensusImportDiff(false);
    reconcileClinicalCribs(
      current,
      [{ ...candidate(incoming, source), usesMaternalRun }],
      diff,
      new Set(['H5C1']),
      pending
    );
    return diff;
  };

  describe('clinical crib document fallback', () => {
    it('updates A, retaining its local note, when two passports share digits and A has a new episode', () => {
      const a = patient('AB123456');
      const b = patient('CD123456', 'Pasaporte', 'OLD-B');
      const diff = reconcile(record(a, b), { ...a, clinicalEpisodeId: 'NEW', pathology: 'Nuevo' });
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates).toHaveLength(1);
      expect(diff.updates[0]).toMatchObject({
        bedId: 'H5C1',
        changes: [
          {
            field: 'clinicalCrib',
            from: a,
            to: {
              rut: 'AB123456',
              clinicalEpisodeId: 'NEW',
              handoffNote: 'Nota OLD-A',
              pathology: 'Nuevo',
            },
          },
        ],
      });
    });

    it.each(['123456-K', '12.345.6-K', '123456'])(
      'does not match passport AB123456 to RUN %s',
      run => {
        const diff = reconcile(
          record(patient(run, 'RUT')),
          patient('AB123456', 'Pasaporte', 'NEW')
        );
        expect(diff.updates).toEqual([]);
        expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
      }
    );

    it('still recognises a numeric passport when Eloísa, which sends no type, has it read as a RUN', () => {
      const diff = reconcile(
        record(patient('222222222', 'Pasaporte')),
        patient('222222222', 'RUT', 'NEW'),
        { ...encounter, run: '222222222' }
      );
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates[0]?.changes[0]?.to).toMatchObject({ clinicalEpisodeId: 'NEW' });
    });

    it.each([
      ['Pasaporte', 'RUT'],
      ['RUT', 'Pasaporte'],
    ] as const)(
      'keeps the note of a crib with a %s when the source explicitly reports a different %s',
      (stored, incoming) => {
        const run = '123456785';
        const diff = reconcile(record(patient(run, stored, '')), patient(run, incoming, 'NEW'), {
          ...encounter,
          run,
          documentType: incoming,
        });
        expect(diff.updates).toEqual([]);
        expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
      }
    );

    it.each(['ab123456', 'AB-123456', 'ab 123456'])(
      'still recognises passport AB123456 stored by hand as %s',
      stored => {
        const diff = reconcile(record(patient(stored)), patient('AB123456', 'Pasaporte', 'NEW'));
        expect(diff.conflicts).toEqual([]);
        expect(diff.updates[0]?.changes[0]?.to).toMatchObject({ clinicalEpisodeId: 'NEW' });
      }
    );

    it('matches a formatted RUN in a new episode', () => {
      const a = patient('22.222.222-2', 'RUT');
      const source = { ...encounter, run: '222222222' };
      const diff = reconcile(record(a), patient(source.run, 'RUT', 'NEW'), source);
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates[0]?.changes[0]?.to).toMatchObject({ clinicalEpisodeId: 'NEW' });
    });

    it('keeps episode priority even when the document fallback would point to B', () => {
      const a = patient('AB123456', 'Pasaporte', 'NEW');
      const b = patient('CD123456', 'Pasaporte', 'OTHER');
      const diff = reconcile(record(a, b), { ...a, rut: b.rut, pathology: 'Nuevo' });
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates[0]?.changes[0]?.from).toEqual(a);
    });

    it('keeps a documentless RN matched by episode and preserves its local identity', () => {
      const a = patient('', 'RUT', 'NEW');
      const diff = reconcile(record(a), { ...a, pathology: 'Nuevo' }, { ...encounter, run: '' });
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates[0]?.changes[0]?.to).toMatchObject({ rut: '', handoffNote: 'Nota NEW' });
    });

    it('does not use a maternal RUN as document fallback', () => {
      const a = patient('22.222.222-2', 'RUT');
      const diff = reconcile(
        record(a),
        patient(a.rut, 'RUT', 'NEW'),
        { ...encounter, run: a.rut },
        true
      );
      expect(diff.updates).toEqual([]);
      expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
    });

    it('does not clear a stored passport when the source maternal RUN shares its digits', () => {
      const a = patient('AB123456', 'Pasaporte', 'NEW');
      const diff = reconcile(
        record(a),
        { ...a, rut: '', pathology: 'Nuevo' },
        { ...encounter, run: '123456' },
        true
      );
      expect(diff.conflicts).toEqual([]);
      expect(diff.updates[0]?.changes[0]?.to).toMatchObject({
        rut: 'AB123456',
        documentType: 'Pasaporte',
      });
    });

    it.each(['Pasaporte', 'RUT'] as const)(
      'still recognises a %s document repeated in two cribs as the crib already associated',
      type => {
        const run = type === 'Pasaporte' ? 'AB123456' : '222222222';
        const a = patient(run, type);
        const b = patient(run, type, 'OLD-B');
        const diff = reconcile(record(a, b), patient(run, type, 'NEW'), { ...encounter, run });
        expect(diff.conflicts[0]?.reason).toContain('ya está asociada a H5C2');
      }
    );

    it('does not suppress an unchanged episode-less passport crib for another pending passport', () => {
      const source = { ...encounter, encounterId: '' };
      const a = withClinicalCribDefaults(rayenToPatientData(source, reference).patient);
      const pending = pendingClinicalCribDischargeIdentities([
        candidate(patient('CD123456', 'Pasaporte', ''), source),
      ]);
      const diff = reconcile(record(a), a, source, false, pending);
      expect(diff.updates).toEqual([]);
      expect(diff.unchangedCount).toBe(1);
      const samePending = pendingClinicalCribDischargeIdentities([candidate(a, source)]);
      expect(reconcile(record(a), a, source, false, samePending).unchangedCount).toBe(0);
    });

    it('never inherits prior clinical data when a readmitted newborn has a distinct numeric Eloísa episode', () => {
      const prior = patient('22.222.222-2', 'RUT', '141001');
      const readmittedSource: RayenEncounter = {
        ...encounter,
        encounterId: '149999',
        run: '222222222',
      };
      const diff = reconcile(
        record(prior),
        patient('222222222', 'RUT', '149999'),
        readmittedSource
      );
      expect(diff.updates).toEqual([]);
      expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
    });

    it('never inherits prior clinical data when a readmitted newborn has a different admission date', () => {
      const prior = { ...patient('22.222.222-2', 'RUT', 'RN-EP-1'), admissionDate: '2026-07-01' };
      const readmittedSource: RayenEncounter = {
        ...encounter,
        encounterId: 'RN-EP-2',
        run: '222222222',
        admissionDatetime: '2026-07-10T14:00:00-06:00',
      };
      const readmitted = {
        ...patient('222222222', 'RUT', 'RN-EP-2'),
        admissionDate: '2026-07-10',
        admissionTime: '14:00',
      };
      const diff = reconcile(record(prior), readmitted, readmittedSource);
      expect(diff.updates).toEqual([]);
      expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
    });

    it('never inherits prior clinical data when a stored episode-less crib has a different admission date', () => {
      const prior = { ...patient('22.222.222-2', 'RUT', ''), admissionDate: '2026-07-01' };
      const readmittedSource: RayenEncounter = {
        ...encounter,
        encounterId: 'RN-EP-NEW',
        run: '222222222',
        admissionDatetime: '2026-07-10T14:00:00-06:00',
      };
      const readmitted = {
        ...patient('222222222', 'RUT', 'RN-EP-NEW'),
        admissionDate: '2026-07-10',
        admissionTime: '14:00',
      };
      const diff = reconcile(record(prior), readmitted, readmittedSource);
      expect(diff.updates).toEqual([]);
      expect(diff.conflicts[0]?.reason).toContain('ya está ocupada');
    });
  });
});

describe('recordedMotherMissingNewbornDischarge', () => {
  const newborn = {
    ...EMPTY_PATIENT,
    bedId: 'R4',
    patientName: 'RN sintético',
    clinicalEpisodeId: 'synthetic-newborn',
    bedMode: 'Cuna' as const,
    admissionDate: '2026-07-07',
    admissionTime: '10:05',
    handoffNoteNightShift: 'Nota propia del RN',
  };
  const mother = {
    ...EMPTY_PATIENT,
    bedId: 'R4',
    patientName: 'Madre sintética',
    rut: '10.000.131-4',
    clinicalEpisodeId: 'synthetic-mother',
    admissionDate: '2026-07-07',
    admissionTime: '10:00',
    clinicalCrib: newborn,
  };
  const row: EgresoReportRow = {
    encounterId: mother.clinicalEpisodeId,
    run: mother.rut,
    patientName: mother.patientName,
    bedLabel: 'R4',
    servicio: 'AMQI',
    edad: '30',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '08-07-2026 14:00',
    correctedDay: '2026-07-08',
    correctedTime: '12:00',
  };
  const record = (): DailyRecord => ({
    date: '2026-07-08',
    lastUpdated: '',
    activeExtraBeds: [],
    beds: { R4: mother },
    transfers: [],
    cma: [],
    discharges: [
      {
        id: 'kept-maternal-discharge',
        clinicalEpisodeId: mother.clinicalEpisodeId,
        bedId: 'R4',
        bedName: 'R4',
        bedType: 'UTI',
        patientName: mother.patientName,
        rut: mother.rut,
        diagnosis: 'Diagnóstico materno conservado',
        specialty: mother.specialty,
        status: 'Vivo',
        movementDate: '2026-07-08',
        time: '11:47',
        originalData: { ...mother, clinicalCrib: undefined },
      },
    ],
  });
  const now = new Date('2026-07-08T22:00:00Z');

  describe('previously recorded maternal discharge with missing associated RN', () => {
    it('does not infer the RN departure from an incomplete snapshot', () => {
      const current = record();
      const diff = applyEgresoReport(
        reconcileCensus(
          current,
          {
            capturedAt: now.toISOString(),
            facilityId: 1342,
            isComplete: false,
            encounters: [],
          },
          { reference: now }
        ),
        [row],
        current
      );
      const result = applyCensusImportDiff(current, diff, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'synthetic',
      });
      expect(result.record.discharges).toEqual(current.discharges);
      expect(result.record.beds.R4.clinicalCrib?.clinicalEpisodeId).toBe(newborn.clinicalEpisodeId);
    });

    it('does not discharge a newborn still present in the complete source', () => {
      const current = record();
      const diff = applyEgresoReport(
        reconcileCensus(
          current,
          {
            capturedAt: now.toISOString(),
            facilityId: 1342,
            isComplete: true,
            encounters: [
              {
                encounterId: newborn.clinicalEpisodeId,
                run: '',
                firstGivenName: 'RN de Madre',
                firstFamilyName: 'Sintética',
                birthDate: '2026-07-07',
                service: 'AMQI',
                room: 'Cunas',
                bed: 'CR4',
                clinicalCribParentBedId: 'R4',
                admissionDatetime: '2026-07-07T10:05:00-06:00',
              },
            ],
          },
          { reference: now }
        ),
        [row],
        current
      );
      expect(diff.discharges.every(entry => !entry.associatedClinicalCrib)).toBe(true);
      const result = applyCensusImportDiff(current, diff, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'synthetic',
      });
      expect(result.record.discharges).toEqual(current.discharges);
    });

    it('does not attach the historical RN to a later occupant of the same bed', () => {
      const current = record();
      current.beds.R4 = {
        ...EMPTY_PATIENT,
        bedId: 'R4',
        patientName: 'Otra paciente',
        rut: '12.345.678-5',
        clinicalEpisodeId: 'later-episode',
        admissionDate: '2026-07-08',
      };
      const diff = applyEgresoReport(
        reconcileCensus(
          current,
          {
            capturedAt: now.toISOString(),
            facilityId: 1342,
            isComplete: true,
            encounters: [],
          },
          { reference: now }
        ),
        [row],
        current
      );
      const result = applyCensusImportDiff(current, diff, {
        now,
        idFactory: () => 'unused',
        syncRunId: 'synthetic',
      });
      expect(result.record.beds.R4).toEqual(current.beds.R4);
      expect(result.record.discharges).toEqual(current.discharges);
    });

    it.each([false, true])(
      'adds the exact RN once with a maternal crib undo snapshot = %s',
      hasCribSnapshot => {
        const current = record();
        const keptMaternalMovement = record().discharges[0];
        if (hasCribSnapshot) current.discharges[0].originalData = { ...mother };
        const diff = applyEgresoReport(
          reconcileCensus(
            current,
            {
              capturedAt: now.toISOString(),
              facilityId: 1342,
              isComplete: true,
              encounters: [],
            },
            { reference: now }
          ),
          [row],
          current
        );
        const result = applyCensusImportDiff(current, diff, {
          now,
          idFactory: () => 'newborn-movement',
          syncRunId: 'synthetic',
        });
        expect(result.record.discharges).toHaveLength(2);
        expect(result.record.discharges[0]).toEqual(keptMaternalMovement);
        expect(result.record.discharges[1]).toMatchObject({
          clinicalEpisodeId: newborn.clinicalEpisodeId,
          isNested: true,
          time: '11:47',
          originalData: expect.objectContaining({ handoffNoteNightShift: 'Nota propia del RN' }),
        });
        expect(result.record.beds.R4?.patientName).toBeFalsy();
        const again = applyCensusImportDiff(result.record, diff, {
          now,
          idFactory: () => 'must-not-create',
          syncRunId: 'synthetic-repeat',
        });
        expect(again.record.discharges).toEqual(result.record.discharges);
      }
    );
  });
});

describe('redundantReportRowConflicts', () => {
  type Conflict = CensusImportDiff['conflicts'][number];
  type Discharge = CensusImportDiff['discharges'][number];

  const RUN = '10.000.116-0';

  const makeRecord = (withCrib: boolean): DailyRecord => ({
    date: '2026-09-02',
    beds: {
      H5C1: {
        ...EMPTY_PATIENT,
        bedId: 'H5C1',
        patientName: 'Torol Vovipevi',
        rut: RUN,
        clinicalEpisodeId: '1001',
        admissionDate: '2026-08-31',
        admissionTime: '10:00',
        clinicalCrib: withCrib
          ? {
              ...EMPTY_PATIENT,
              bedId: 'H5C1',
              bedMode: 'Cuna',
              patientName: 'Rn De Torol Vovipevi',
              rut: RUN,
              clinicalEpisodeId: '1002',
              admissionDate: '2026-08-31',
            }
          : undefined,
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const unverifiedConflict = (overrides: Partial<Conflict> = {}): Conflict => ({
    bedId: 'H5C1',
    rut: RUN,
    patientName: 'Torol Vovipevi',
    code: 'unverified-report-row',
    reason:
      'El alta administrativa de Torol Vovipevi quedó sin vincular a un episodio clínico exacto; no se aplicó.',
    ...overrides,
  });

  const discharge = (overrides: Partial<Discharge> = {}): Discharge => ({
    bedId: 'H5C1',
    rut: RUN,
    patientName: 'Torol Vovipevi',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    encounterId: '1001',
    ...overrides,
  });

  const attachedCrib = {
    clinicalEpisodeId: '1002',
    patientName: 'Rn De Torol Vovipevi',
    rut: RUN,
  };

  describe('dropRedundantUnverifiedReportConflicts', () => {
    it('descarta la revisión cuando el egreso de esa cama y RUN ya existe y la cuna sale adjunta', () => {
      const kept = dropRedundantUnverifiedReportConflicts(
        [unverifiedConflict()],
        [discharge({ associatedClinicalCrib: attachedCrib })],
        makeRecord(true)
      );
      expect(kept).toEqual([]);
    });

    it('sin cuna en la cama basta con que exista el egreso, sea alta o traslado', () => {
      expect(
        dropRedundantUnverifiedReportConflicts(
          [unverifiedConflict()],
          [discharge()],
          makeRecord(false)
        )
      ).toEqual([]);
      expect(
        dropRedundantUnverifiedReportConflicts(
          [unverifiedConflict()],
          [discharge({ kind: 'traslado', status: 'Vivo' })],
          makeRecord(false)
        )
      ).toEqual([]);
    });

    it('con cuna ocupada, un egreso que no la adjunta (traslado, fallecido, snapshot incompleto) conserva la revisión', () => {
      const record = makeRecord(true);
      const conflict = unverifiedConflict();
      expect(
        dropRedundantUnverifiedReportConflicts(
          [conflict],
          [discharge({ kind: 'traslado', status: 'Vivo' })],
          record
        )
      ).toEqual([conflict]);
      expect(dropRedundantUnverifiedReportConflicts([conflict], [discharge()], record)).toEqual([
        conflict,
      ]);
    });

    it('no toca conflictos sin etiqueta, sin cama, de otro RUN o de otra cama', () => {
      const record = makeRecord(false);
      const untagged = unverifiedConflict({ code: undefined });
      const bedless = unverifiedConflict({ bedId: null });
      const otherRun = unverifiedConflict({ rut: '11.111.111-1' });
      const otherBed = unverifiedConflict({ bedId: 'H5C2' });
      expect(
        dropRedundantUnverifiedReportConflicts(
          [untagged, bedless, otherRun, otherBed],
          [discharge()],
          record
        )
      ).toEqual([untagged, bedless, otherRun, otherBed]);
    });

    it('la fila del RN con RUN propio casa por el RUN de la cuna adjunta al egreso de la madre', () => {
      const record = makeRecord(true);
      record.beds.H5C1!.clinicalCrib!.rut = '27.999.999-9';
      const newbornConflict = unverifiedConflict({
        rut: '27.999.999-9',
        patientName: 'Rn De Torol Vovipevi',
      });
      const motherDischarge = discharge({
        associatedClinicalCrib: { ...attachedCrib, rut: '27.999.999-9' },
      });
      expect(
        dropRedundantUnverifiedReportConflicts(
          [unverifiedConflict(), newbornConflict],
          [motherDischarge],
          record
        )
      ).toEqual([]);
      // Sin cuna adjunta, el conflicto del RN se conserva aunque la madre egrese.
      expect(
        dropRedundantUnverifiedReportConflicts([newbornConflict], [discharge()], record)
      ).toEqual([newbornConflict]);
    });

    it('los conflictos de fila «sin episodio» y «anterior al ingreso» también son redundantes ante el egreso final', () => {
      const record = makeRecord(false);
      const episodeLess = unverifiedConflict({
        code: 'episode-less-report-row',
        reason:
          'El informe de Gestión de Camas no identifica el episodio activo de Torol Vovipevi; se requiere revisión antes de egresar.',
      });
      const predates = unverifiedConflict({
        code: 'report-predates-admission',
        reason:
          'El egreso informado para Torol Vovipevi es anterior a su ingreso activo; no se desocupó la cama.',
      });
      const bedConflict = unverifiedConflict({ code: 'occupied-local-bed', reason: 'ocupada' });
      expect(
        dropRedundantUnverifiedReportConflicts(
          [episodeLess, predates, bedConflict],
          [discharge()],
          record
        )
      ).toEqual([bedConflict]);
      // Sin egreso final para esa cama, se conservan.
      expect(dropRedundantUnverifiedReportConflicts([episodeLess, predates], [], record)).toEqual([
        episodeLess,
        predates,
      ]);
    });
  });
});
