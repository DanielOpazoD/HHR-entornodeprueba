// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  buildClinicalDocumentEpisodeContext,
  buildClinicalDocumentPatientFieldValues,
  getCurrentDateValue,
  getCurrentTimeValue,
} from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('clinicalDocumentEpisodeController', () => {
  it('builds a patient episode context using the canonical clinicalEpisodeId', () => {
    const patient = DataFactory.createMockPatient('R1', {
      clinicalEpisodeId: 'ep_canonical_1',
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    const context = buildClinicalDocumentEpisodeContext(patient, '2026-03-04', 'R1');

    expect(context.patientRut).toBe(patient.rut);
    expect(context.patientName).toBe(patient.patientName);
    expect(context.sourceDailyRecordDate).toBe('2026-03-04');
    expect(context.sourceBedId).toBe('R1');
    expect(context.episodeKey).toBe('ep_canonical_1');
    expect(context.admissionDate).toBe('2026-03-04');
  });

  it('falls back deterministically when an isolated patient fixture omits clinicalEpisodeId', () => {
    const patient = DataFactory.createMockPatient('R1', {
      clinicalEpisodeId: undefined,
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    const context = buildClinicalDocumentEpisodeContext(patient, '2026-03-04', 'R1');

    expect(context.episodeKey).toContain(patient.rut);
    expect(context.admissionDate).toBe('2026-03-04');
  });

  it('prefills clinical document patient fields from the patient record', () => {
    const patient = DataFactory.createMockPatient('R1', {
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-04T13:45:00.000Z'));

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.nombre).toBe(patient.patientName);
    expect(values.rut).toBe(patient.rut);
    expect(values.fing).toBe('2026-03-04');
    expect(values.finf).toBe(getCurrentDateValue());
    expect(values.hinf).toBe(getCurrentTimeValue());
    vi.useRealTimers();
  });

  it('prefers the configured discharge date as Fecha de alta when the episode is closed', () => {
    const patient = {
      ...DataFactory.createMockPatient('R1', {
        admissionDate: '2026-04-01',
      }),
      dischargeDate: '2026-04-11',
    };

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.finf).toBe('2026-04-11');
  });

  it('uses episodeClosureDate as Fecha de alta before falling back to today', () => {
    const patient = {
      ...DataFactory.createMockPatient('R1', {
        admissionDate: '2026-04-01',
      }),
      episodeClosureDate: '2026-04-12',
      dischargeDate: '2026-04-11',
    };

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.finf).toBe('2026-04-12');
  });
});
