import { describe, expect, it } from 'vitest';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { PatientData } from '@/types/domain/patient';
import {
  buildClinicalCribPatch,
  resolveMotherLabel,
} from '@/hooks/controllers/clinicalCribController';

describe('clinicalCribController', () => {
  const mother = {
    bedId: 'R1',
    patientName: 'Madre Base',
    firstName: 'Ana',
    lastName: 'Perez',
    secondLastName: 'Diaz',
    rut: '1-9',
    age: '30',
    pathology: 'Dx',
    specialty: Specialty.GINECOBSTETRICIA,
    status: PatientStatus.ESTABLE,
    admissionDate: '2026-03-17',
    hasWristband: true,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
    isBlocked: false,
    bedMode: 'Cama',
    hasCompanionCrib: false,
  } as PatientData;

  it('resolves mother label from name parts and builds crib patch', () => {
    expect(resolveMotherLabel(mother)).toBe('Ana Perez Diaz');
    expect(buildClinicalCribPatch('R1', mother)).toEqual(
      expect.objectContaining({
        'beds.R1.clinicalCrib': expect.objectContaining({
          bedMode: 'Cuna',
          identityStatus: 'provisional',
          patientName: 'RN de Ana Perez Diaz',
          clinicalEpisodeId: expect.stringMatching(/^ep_/),
        }),
        'beds.R1.hasCompanionCrib': false,
      })
    );
  });
});
