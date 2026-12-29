import { describe, expect, it } from 'vitest';
import {
  isCmaConvertedBedReminderActive,
  resolveCensusEmailAdvisories,
  resolveCensusEmailBlockReason,
  resolveCensusEmailPreflight,
} from '@/shared/census/censusEmailPreflightPolicy';
import { DataFactory } from '@/tests/factories/DataFactory';
import { Specialty } from '@/types/domain/patientClassification';

const DATE = '2026-12-28';

const reviewedUpc = (bedId: string) => ({
  uciCriteria: [],
  utiCriteria: [],
  classification: null,
  evaluatedAt: '2026-12-28T10:00:00Z',
  evaluatedForDate: DATE,
  evaluatedBedId: bedId,
  evaluatedBy: { uid: 'u1', displayName: 'Profesional Prueba' },
  responsibleNurse: { name: 'Enfermera Prueba', source: 'assigned' as const },
});

describe('censusEmailPreflightPolicy', () => {
  it('blocks occupied non-crib beds with unassigned specialty, but exempts cribs (always Pediatría)', () => {
    const record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Paciente Sin Especialidad',
          specialty: Specialty.EMPTY,
        }),
        NEO1: DataFactory.createMockPatient('NEO1', {
          patientName: 'Recién Nacido Cuna',
          bedMode: 'Cuna',
          specialty: Specialty.EMPTY,
          upcChecklist: reviewedUpc('NEO1'),
        }),
        H2C1: DataFactory.createMockPatient('H2C1', {
          patientName: 'Madre Con Especialidad',
          specialty: Specialty.GINECOBSTETRICIA,
          clinicalCrib: DataFactory.createMockPatient('H2C1', {
            patientName: 'RN Cuna Clínica',
            bedMode: 'Cuna',
            specialty: Specialty.EMPTY,
          }),
        }),
      },
    });

    const reason = resolveCensusEmailBlockReason(record, DATE);
    expect(reason).toBe('Envío bloqueado: asigna especialidad médica en H1C1.');
  });

  it('blocks incomplete active transfers (time, evacuationMethod, receivingCenter, escort unless Aerocardal) and ignores tombstoned transfers', () => {
    const record = DataFactory.createMockDailyRecord(DATE, {
      beds: {},
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-incomplete',
          bedId: 'H3C1',
          bedName: 'H3C1',
          time: '',
          evacuationMethod: '',
          receivingCenter: '',
          transferEscort: undefined,
        }),
        DataFactory.createMockTransfer({
          id: 't-aerocardal-ok',
          bedId: 'H4C1',
          bedName: 'H4C1',
          time: '14:30',
          evacuationMethod: 'Aerocardal',
          receivingCenter: 'Hospital Salvador',
          transferEscort: '',
        }),
        DataFactory.createMockTransfer({
          id: 't-fach-no-escort',
          bedId: 'H4C2',
          bedName: 'H4C2',
          time: '15:00',
          evacuationMethod: 'Avión FACH',
          receivingCenter: 'Otro',
          receivingCenterOther: '',
          transferEscort: '',
        }),
        DataFactory.createMockTransfer({
          id: 't-deleted',
          bedId: 'H5C1',
          bedName: 'H5C1',
          time: '',
          evacuationMethod: '',
          receivingCenter: '',
          deletedAt: '2026-12-28T12:00:00Z',
        }),
      ],
    });

    const reason = resolveCensusEmailBlockReason(record, DATE);
    expect(reason).toContain('H3C1 (hora, vía de evacuación, centro receptor)');
    expect(reason).toContain('H4C2 (detalle de centro, acompañante)');
    expect(reason).not.toContain('H4C1');
    expect(reason).not.toContain('H5C1');
  });

  it('combines multiple blocking causes (UPC + specialty + transfers) cleanly', () => {
    const record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente R1',
          specialty: Specialty.EMPTY,
          upcChecklist: undefined,
        }),
      },
      transfers: [
        DataFactory.createMockTransfer({
          bedId: 'H1C1',
          bedName: 'H1C1',
          time: '11:00',
          evacuationMethod: 'Avión Comercial',
          receivingCenter: 'Hospital Salvador',
          transferEscort: '',
        }),
      ],
    });

    const report = resolveCensusEmailPreflight(record, DATE);
    expect(report.blockingIssues.map(i => i.kind)).toEqual(['upc', 'specialty', 'transfers']);
    expect(report.blockReason).toContain('evaluación UPC');
    expect(report.blockReason).toContain('asigna especialidad médica en R1');
    expect(report.blockReason).toContain('H1C1 (acompañante)');
  });

  it('detects non-blocking Eloísa medical+nursing completed discharges, hospitalized CMA patients with suggested physical bed, and converted CMA reminders', () => {
    const record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Paciente Doble Alta',
          clinicalEpisodeId: 'ep-1',
          dischargeVerification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'confirmed',
            encounterId: 'ep-1',
            registeredAt: '2026-12-28T13:15:00Z',
          },
        }),
        H1C2: DataFactory.createMockPatient('H1C2', {
          patientName: 'Paciente Solo Alta Médica',
          dischargeVerification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'not-detected',
          },
        }),
        CMA_H2C1: DataFactory.createMockPatient('CMA_H2C1', {
          patientName: 'Paciente CMA Activo',
          pathology: 'Hernioplastia inguinal',
        }),
        H3C1: DataFactory.createMockPatient('H3C1', {
          patientName: 'Paciente CMA Pernocta',
          location: 'Área quirúrgica indiferenciada / CMA H3C1',
          bedReview: {
            day: DATE,
            validThrough: DATE,
            at: '2026-12-28T19:00:00Z',
            by: 'Dr. Prueba',
            actorId: 'u1',
            episode: 'ep-3',
            evidence: 'cma-overnight-stay',
            runId: 'run-test',
            confirmedBedId: 'H3C1',
            fromBedId: 'CMA_H3C1',
          },
        }),
      },
    });

    const advisories = resolveCensusEmailAdvisories(record);
    expect(advisories.hasAdvisories).toBe(true);
    expect(advisories.completedEloisaDischarges).toHaveLength(1);
    expect(advisories.completedEloisaDischarges[0]?.bedId).toBe('H1C1');
    expect(advisories.hospitalizedCmaPatients).toHaveLength(1);
    expect(advisories.hospitalizedCmaPatients[0]).toMatchObject({
      bedId: 'CMA_H2C1',
      bedName: 'CMA H2C1',
      suggestedPhysicalBedId: 'H2C1',
    });
    expect(advisories.convertedCmaReminders).toHaveLength(1);
    expect(advisories.convertedCmaReminders[0]).toMatchObject({
      bedId: 'H3C1',
      fromBedId: 'CMA_H3C1',
    });
    expect(isCmaConvertedBedReminderActive('H3C1', record.beds.H3C1)).toBe(true);
    expect(isCmaConvertedBedReminderActive('H1C1', record.beds.H1C1)).toBe(false);
  });
});
