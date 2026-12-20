import {
  currentDay,
  historicalDay,
  now,
  parsedSource,
  patient,
} from './dailyCudyrRecovery.fixtures';
import { createDailyCudyrRecoveryReader } from '@/features/rayen-import/workflow/dailyCudyrRecoveryReader';
import { recoverDailyCudyrGap } from '@/features/rayen-import/services/dailyCudyrRecoveryPlan';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('dailyCudyrRecoveryMaternalNewborn', () => {
  const mother = () => ({
    ...patient(),
    bedId: 'H5C2',
    patientName: 'Camila Andrea Morales Paredes',
    rut: '11.111.111-1',
    clinicalEpisodeId: 'synthetic-mother-ep',
    admissionDate: '2026-10-25',
    admissionTime: '05:27',
  });

  const newbornCrib = () => ({
    ...patient(),
    bedId: 'C-H5C2',
    bedMode: 'Cuna' as const,
    patientName: 'RN Ca. Andrea Morales Paredes',
    rut: '',
    neonatalMaternalRut: '11.111.111-1',
    clinicalEpisodeId: 'synthetic-newborn-ep',
    admissionDate: '2026-10-26',
    admissionTime: '09:38',
  });

  const dayWithMotherAndCrib = (date: string): DailyRecord => ({
    ...(date === '2026-10-26' ? historicalDay() : currentDay()),
    date,
    beds: {
      H5C2: {
        ...mother(),
        clinicalCrib: newbornCrib(),
      },
    },
    discharges: [],
  });

  const gapForMother = () => ({
    clinicalEpisodeId: mother().clinicalEpisodeId,
    date: '2026-10-26',
    sourceDate: '2026-10-27',
    patient: mother(),
  });

  const reportWithMotherAndNewborn = ({
    motherDay27,
    newbornDay27,
    newbornName = 'RN Ca. Andrea Morales Paredes',
    includeMotherRow = true,
  }: {
    motherDay27: string | null;
    newbornDay27: string | null;
    newbornName?: string;
    includeMotherRow?: boolean;
  }) => {
    const source = parsedSource();
    const template = structuredClone(source.report.patients[0]);
    const withDay27 = (category: string | null) =>
      template.days.map(day =>
        day.sourceDate === '2026-10-27'
          ? {
              ...day,
              category,
              state: category ? ('category' as const) : ('blank' as const),
            }
          : day
      );
    source.report.patients = [
      // Another patient answered that morning so CUD-07 «not_recorded» is provable.
      {
        ...template,
        sourceRow: 5,
        document: '22.222.222-2',
        patientName: 'Otra Paciente Sintética',
        days: withDay27('C1'),
      },
      ...(includeMotherRow
        ? [
            {
              ...template,
              sourceRow: 43,
              document: mother().rut,
              patientName: mother().patientName,
              days: withDay27(motherDay27),
            },
          ]
        : []),
      {
        ...template,
        sourceRow: 58,
        document: mother().rut,
        patientName: newbornName,
        days: withDay27(newbornDay27),
      },
    ];
    return source;
  };

  describe('daily documentary CUDYR recovery for postpartum mothers sharing RUN with newborn', () => {
    it('recovers the mother CUDYR from her own row when her newborn shares her RUN in the monthly XLS', () => {
      const source = reportWithMotherAndNewborn({ motherDay27: 'D3', newbornDay27: 'D2' });
      const resolution = recoverDailyCudyrGap(
        gapForMother(),
        [dayWithMotherAndCrib('2026-10-26'), dayWithMotherAndCrib('2026-10-27')],
        source
      );
      expect(resolution).toMatchObject({
        kind: 'recovered',
        cudyr: {
          category: 'D3',
          recordedDate: '2026-10-26',
          documentaryEvidence: {
            sourceRow: 43,
            clinicalEpisodeId: 'synthetic-mother-ep',
          },
        },
      });
    });

    it('answers «not_recorded» instead of «attribution_unreliable» when mother has no category that morning', async () => {
      const source = reportWithMotherAndNewborn({ motherDay27: null, newbornDay27: 'D2' });
      const previous = dayWithMotherAndCrib('2026-10-26');
      const current = dayWithMotherAndCrib('2026-10-27');
      expect(recoverDailyCudyrGap(gapForMother(), [previous, current], source)).toEqual({
        kind: 'not_recorded',
      });

      const reader = createDailyCudyrRecoveryReader({
        signal: new AbortController().signal,
        now,
        loadDay: async date => (date === previous.date ? previous : null),
        capture: vi.fn(async () => source),
      });
      const result = await reader(current, [mother().clinicalEpisodeId], {
        map: new Map(),
        historyAvailable: true,
      });
      expect(result.errors).toEqual([]);
      expect(result.previous).toEqual([]);
    });

    it('handles twin RN rows and a report where only the newborn row was categorized during the month', () => {
      const onlyNewborn = reportWithMotherAndNewborn({
        motherDay27: null,
        newbornDay27: 'D2',
        includeMotherRow: false,
      });
      expect(
        recoverDailyCudyrGap(gapForMother(), [dayWithMotherAndCrib('2026-10-26')], onlyNewborn)
      ).toEqual({ kind: 'not_recorded' });

      const withTwins = reportWithMotherAndNewborn({
        motherDay27: 'C2',
        newbornDay27: 'D2',
        newbornName: 'RN 1 Morales Paredes',
      });
      withTwins.report.patients.push({
        ...withTwins.report.patients[2],
        sourceRow: 59,
        patientName: 'RN 2 Morales Paredes',
      });
      expect(
        recoverDailyCudyrGap(gapForMother(), [dayWithMotherAndCrib('2026-10-26')], withTwins)
      ).toMatchObject({
        kind: 'recovered',
        cudyr: { category: 'C2', documentaryEvidence: { sourceRow: 43 } },
      });
    });

    it.each([
      ['unrelated adult under same RUN', 'Elena Beatriz Soto Figueroa'],
      ['unrelated RN with no shared maternal name tokens', 'RN Pedro Soto Figueroa'],
      ['plain RN prefix without name tokens', 'RN'],
    ])('still rejects %s as attribution_unreliable', (_label, competingName) => {
      const source = reportWithMotherAndNewborn({
        motherDay27: 'D3',
        newbornDay27: null,
        newbornName: competingName,
      });
      expect(
        recoverDailyCudyrGap(gapForMother(), [dayWithMotherAndCrib('2026-10-26')], source)
      ).toEqual({ kind: 'attribution_unreliable' });
    });

    it('never excludes sibling RN rows when the target patient is herself a newborn', () => {
      const independentNewborn = {
        ...mother(),
        patientName: 'RN Camila Morales',
        clinicalEpisodeId: 'synthetic-rn-own-run',
      };
      const record: DailyRecord = {
        ...historicalDay(),
        beds: { NEO1: independentNewborn },
      };
      const source = reportWithMotherAndNewborn({
        motherDay27: 'D2',
        newbornDay27: 'C2',
        newbornName: 'RN Gemelo Camila Morales',
      });
      source.report.patients[1].patientName = independentNewborn.patientName;
      expect(
        recoverDailyCudyrGap(
          {
            clinicalEpisodeId: independentNewborn.clinicalEpisodeId,
            date: '2026-10-26',
            sourceDate: '2026-10-27',
            patient: independentNewborn,
          },
          [record],
          source
        )
      ).toEqual({ kind: 'attribution_unreliable' });
    });
  });
});

describe('dailyCudyrRecoveryNotApplicable', () => {
  const otherPatient = (admission: { admissionDate: string; admissionTime?: string }) => ({
    ...patient(),
    patientName: 'Otra Paciente Sintética',
    rut: '22.222.222-2',
    clinicalEpisodeId: 'synthetic-episode-b',
    ...admission,
  });
  const dayWith = (bedPatient: ReturnType<typeof patient>): DailyRecord => ({
    ...historicalDay(),
    beds: { R1: bedPatient },
  });
  const gapFor = (bedPatient: ReturnType<typeof patient>) => ({
    clinicalEpisodeId: bedPatient.clinicalEpisodeId,
    date: '2026-10-26',
    sourceDate: '2026-10-27',
    patient: bedPatient,
  });
  const recover = (bedPatient: ReturnType<typeof patient>) =>
    recoverDailyCudyrGap(gapFor(bedPatient), [dayWith(bedPatient)], parsedSource());

  describe('CUDYR recovery for a patient under eight hours at the cutoff', () => {
    it.each([
      [
        'in the early hours of the next day',
        { admissionDate: '2026-10-27', admissionTime: '00:22' },
      ],
      ['late on the same day', { admissionDate: '2026-10-26', admissionTime: '18:30' }],
    ])('expects no record when admitted %s', (_case, admission) => {
      expect(recover(otherPatient(admission))).toEqual({ kind: 'not_applicable' });
    });

    it('answers «not recorded» for an eligible patient when the report covers that morning', () => {
      expect(recover(otherPatient({ admissionDate: '2026-10-20' }))).toEqual({
        kind: 'not_recorded',
      });
    });

    it('stays inconclusive when the report has no category at all for that morning', () => {
      const empty = parsedSource();
      empty.report.patients = [];
      const eligible = otherPatient({ admissionDate: '2026-10-20' });
      expect(recoverDailyCudyrGap(gapFor(eligible), [dayWith(eligible)], empty)).toEqual({
        kind: 'documentary_inconclusive',
      });
    });

    it('does not mark the sync as failed for a CUDYR nobody recorded', async () => {
      const eligible = otherPatient({ admissionDate: '2026-10-20' });
      const reader = createDailyCudyrRecoveryReader({
        signal: new AbortController().signal,
        now,
        loadDay: async () => dayWith(eligible),
        capture: async () => parsedSource(),
      });
      const result = await reader({ ...currentDay(), beds: {} }, [eligible.clinicalEpisodeId], {
        map: new Map(),
        historyAvailable: true,
      });
      expect(result.errors).toEqual([]);
      expect(result.previous).toEqual([]);
    });

    it('stays inconclusive when the admission date is missing, since nothing proves the short stay', () => {
      expect(recover(otherPatient({ admissionDate: '' }))).toEqual({
        kind: 'documentary_inconclusive',
      });
    });

    it('keeps a valid record found for a patient who was not eligible (CUD-02)', () => {
      const resolution = recover({
        ...patient(),
        admissionDate: '2026-10-27',
        admissionTime: '00:22',
      });

      expect(resolution).toMatchObject({ kind: 'recovered', cudyr: { category: 'C2' } });
    });

    it('does not turn the sync partial over it', async () => {
      const previous = dayWith(
        otherPatient({ admissionDate: '2026-10-27', admissionTime: '00:22' })
      );
      const current: DailyRecord = {
        ...currentDay(),
        discharges: [],
        beds: { R1: otherPatient({ admissionDate: '2026-10-27', admissionTime: '00:22' }) },
      };
      const reader = createDailyCudyrRecoveryReader({
        signal: new AbortController().signal,
        now,
        loadDay: async date =>
          date === previous.date ? previous : date === current.date ? current : null,
        capture: vi.fn(async () => parsedSource()),
      });

      const result = await reader(current, ['synthetic-episode-b'], {
        map: new Map(),
        historyAvailable: true,
      });

      expect(result.errors).toEqual([]);
      expect(result.previous).toEqual([]);
    });
  });

  describe('CUDYR recovery for a patient identified by passport (ID-01)', () => {
    const PASSPORT = 'N12345678';
    const passportPatient = (rut = PASSPORT) =>
      ({ ...patient(), rut, documentType: 'Pasaporte' }) as unknown as ReturnType<typeof patient>;
    const reportWithPassport = (night: 'category' | 'blank') => {
      const source = parsedSource();
      const answered = structuredClone(source.report.patients[0]);
      source.report.patients[0] = {
        ...source.report.patients[0],
        document: PASSPORT,
        days: source.report.patients[0].days.map(day =>
          day.sourceDate === '2026-10-27' && night === 'blank'
            ? { ...day, category: null, state: 'blank' as const }
            : day
        ),
      };
      // Another patient, with her own clinical record, was categorized that morning.
      source.report.patients.push({
        ...answered,
        document: '22.222.222-2',
        patientName: 'Otra Paciente Sintética',
        clinicalRecord: 'OTRA-FICHA',
      });
      return source;
    };
    const resolve = (bedPatient: ReturnType<typeof patient>, source = parsedSource()) =>
      recoverDailyCudyrGap(gapFor(bedPatient), [dayWith(bedPatient)], source);

    it('answers «not recorded» when the same passport and name left that night blank', () => {
      expect(resolve(passportPatient(), reportWithPassport('blank'))).toEqual({
        kind: 'not_recorded',
      });
    });

    it('never writes a documentary category for a passport; a person enters it', () => {
      expect(resolve(passportPatient(), reportWithPassport('category'))).toEqual({
        kind: 'attribution_unreliable',
      });
    });

    it('never compares a passport as a RUN, even when it reads as one', () => {
      expect(resolve(passportPatient(patient().rut))).toEqual({ kind: 'attribution_unreliable' });
    });

    it('does not keep the sync partial over a passport night nobody recorded', async () => {
      const admitted = passportPatient();
      const reader = createDailyCudyrRecoveryReader({
        signal: new AbortController().signal,
        now,
        loadDay: async () => dayWith(admitted),
        capture: async () => reportWithPassport('blank'),
      });

      const result = await reader({ ...currentDay(), beds: {} }, [admitted.clinicalEpisodeId], {
        map: new Map(),
        historyAvailable: true,
      });

      expect(result.errors).toEqual([]);
      expect(result.previous).toEqual([]);
    });

    it('stays unattributable when the same person is categorized under another identifier', () => {
      const sameName = reportWithPassport('blank');
      sameName.report.patients.push({
        ...sameName.report.patients[1],
        document: 'P87654321',
        patientName: patient().patientName,
      });
      expect(resolve(passportPatient(), sameName)).toEqual({ kind: 'attribution_unreliable' });

      const sameRecord = reportWithPassport('blank');
      sameRecord.report.patients.push({
        ...sameRecord.report.patients[1],
        document: 'P87654321',
        patientName: 'Nombre Registrado Distinto',
        clinicalRecord: sameRecord.report.patients[0].clinicalRecord,
      });
      expect(resolve(passportPatient(), sameRecord)).toEqual({ kind: 'attribution_unreliable' });
    });

    it('stays unattributable without its own row or with another name on it', () => {
      const missing = reportWithPassport('blank');
      missing.report.patients = missing.report.patients.slice(1);
      expect(resolve(passportPatient(), missing)).toEqual({ kind: 'attribution_unreliable' });

      const renamed = reportWithPassport('blank');
      renamed.report.patients[0] = {
        ...renamed.report.patients[0],
        patientName: 'Nombre Distinto',
      };
      expect(resolve(passportPatient(), renamed)).toEqual({ kind: 'attribution_unreliable' });
    });
  });
});
