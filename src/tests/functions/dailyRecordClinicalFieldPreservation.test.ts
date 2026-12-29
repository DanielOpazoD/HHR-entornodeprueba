import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';

const require = createRequire(import.meta.url);
const {
  RAYEN_CLINICAL_FIELDS,
  preserveRayenClinicalFields,
} = require('../../../functions/lib/daily-record/dailyRecordClinicalFieldPreservation.js');

describe('daily-record clinical field preservation', () => {
  it('keeps the client ownership contract aligned with the server fence', () => {
    expect([...RAYEN_OWNED_CLINICAL_FIELDS]).toEqual([...RAYEN_CLINICAL_FIELDS]);
  });

  it('matches authoritative clinical fields by episode when the patient changes bed', () => {
    const remote = {
      beds: {
        R1: {
          clinicalEpisodeId: 'episode-1',
          vitalSigns: { systolic: 121 },
        },
      },
    };
    const incoming = {
      beds: {
        R2: {
          clinicalEpisodeId: 'episode-1',
          patientName: 'Paciente trasladado',
          vitalSigns: { systolic: 80 },
        },
      },
    };

    expect(preserveRayenClinicalFields({ remoteRecord: remote, incomingRecord: incoming })).toEqual(
      {
        beds: {
          R2: {
            clinicalEpisodeId: 'episode-1',
            patientName: 'Paciente trasladado',
            vitalSigns: { systolic: 121 },
          },
        },
      }
    );
  });

  it('keeps the devices a save names as its own edit, and the stored ones everywhere else', () => {
    const remote = {
      beds: {
        R1: {
          clinicalEpisodeId: 'episode-1',
          devices: [],
          deviceInstanceHistory: [],
          vitalSigns: { systolic: 121 },
          clinicalCrib: { clinicalEpisodeId: 'episode-rn', devices: ['SNG'] },
        },
        R2: { clinicalEpisodeId: 'episode-2', devices: ['VVP'] },
      },
    };
    const incoming = {
      beds: {
        R1: {
          clinicalEpisodeId: 'episode-1',
          devices: ['CVC'],
          deviceInstanceHistory: [{ id: 'cvc-1', type: 'CVC' }],
          vitalSigns: { systolic: 80 },
          clinicalCrib: { clinicalEpisodeId: 'episode-rn', devices: [] },
        },
        R2: { clinicalEpisodeId: 'episode-2', devices: [] },
      },
    };

    const result = preserveRayenClinicalFields({
      remoteRecord: remote,
      incomingRecord: incoming,
      editedPaths: [
        'beds.R1.devices',
        'beds.R1.deviceInstanceHistory',
        'beds.R1.clinicalCrib.devices',
        // Named, but only the Rayen batch writes it.
        'beds.R1.vitalSigns',
      ],
    });

    expect(result.beds.R1.devices).toEqual(['CVC']);
    expect(result.beds.R1.deviceInstanceHistory).toEqual([{ id: 'cvc-1', type: 'CVC' }]);
    expect(result.beds.R1.clinicalCrib.devices).toEqual([]);
    expect(result.beds.R1.vitalSigns).toEqual({ systolic: 121 });
    // Not named by this save: the stored devices stay.
    expect(result.beds.R2.devices).toEqual(['VVP']);
    expect(
      preserveRayenClinicalFields({ remoteRecord: remote, incomingRecord: incoming }).beds.R1
        .devices
    ).toEqual([]);
  });

  it('writes a named device sub-path exactly there, keeping the stored siblings', () => {
    const remote = {
      beds: {
        R4: {
          clinicalEpisodeId: 'episode-4',
          deviceDetails: { CVC: { note: 'base' }, SNG: { note: 'observación confirmada' } },
        },
      },
    };
    // A partial local copy: it never had the SNG detail.
    const incoming = {
      beds: { R4: { clinicalEpisodeId: 'episode-4', deviceDetails: { CVC: { note: 'nueva' } } } },
    };

    const result = preserveRayenClinicalFields({
      remoteRecord: remote,
      incomingRecord: incoming,
      editedPaths: ['beds.R4.deviceDetails.CVC', 'beds.R9.devices'],
    });

    expect(result.beds.R4.deviceDetails).toEqual({
      CVC: { note: 'nueva' },
      SNG: { note: 'observación confirmada' },
    });
    // A named path never creates a bed.
    expect(Object.hasOwn(result.beds, 'R9')).toBe(false);
  });

  it('never follows a named device path into an object prototype', () => {
    preserveRayenClinicalFields({
      remoteRecord: { beds: {} },
      incomingRecord: { beds: {} },
      editedPaths: ['beds.__proto__.devices', 'beds.constructor.devices'],
    });
    expect(Object.prototype).not.toHaveProperty('devices');
  });

  it('removes client-supplied batch fields from episodes not present in the remote record', () => {
    const result = preserveRayenClinicalFields({
      remoteRecord: { beds: {} },
      incomingRecord: {
        beds: {
          R1: {
            clinicalEpisodeId: 'new-episode',
            patientName: 'Paciente nuevo',
            vitalSigns: { systolic: 70 },
            clinicalSyncCheckpoint: { version: 2 },
          },
        },
      },
    });

    expect(result.beds.R1).toEqual({
      clinicalEpisodeId: 'new-episode',
      patientName: 'Paciente nuevo',
    });
  });

  it('preserves devices, vitals and evaluationScores when a clinical crib promotes to a principal bed', () => {
    const remote = {
      beds: {
        H5C1: {
          clinicalEpisodeId: 'ep-mother',
          patientName: 'Madre',
          clinicalCrib: {
            clinicalEpisodeId: 'ep-rn',
            patientName: 'RN Promovido',
            devices: ['VVP'],
            deviceInstanceHistory: [{ id: 'vvp-1', type: 'VVP' }],
            vitalSigns: { heartRate: 142 },
            vitalSignsHistory: [{ timestamp: '2026-07-08T10:00:00Z', heartRate: 142 }],
            evaluationScores: { cudyr: { category: 'B2' } },
          },
        },
      },
    };
    const incoming = {
      beds: {
        H5C1: {
          clinicalEpisodeId: 'ep-rn',
          patientName: 'RN Promovido',
          bedMode: 'Cuna',
          devices: [],
        },
      },
    };

    const result = preserveRayenClinicalFields({ remoteRecord: remote, incomingRecord: incoming });
    expect(result.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'ep-rn',
      patientName: 'RN Promovido',
      devices: ['VVP'],
      deviceInstanceHistory: [{ id: 'vvp-1', type: 'VVP' }],
      vitalSigns: { heartRate: 142 },
      vitalSignsHistory: [{ timestamp: '2026-07-08T10:00:00Z', heartRate: 142 }],
      evaluationScores: { cudyr: { category: 'B2' } },
    });
  });

  it('preserves clinical fields on server when a manual ep_ crib without document is explicitly adopted', () => {
    const {
      settleClinicalDerivedFullSave,
    } = require('../../../functions/lib/daily-record/clinicalDerivedStore.js');
    const remote = {
      _clinicalDerivedLayout: { schemaVersion: 1, splitAt: '2026-07-08T00:00:00Z' },
      beds: {
        H5C1: {
          clinicalEpisodeId: '5001',
          patientName: 'Madre Uno',
          clinicalCrib: {
            clinicalEpisodeId: 'ep_manual_rn_1',
            patientName: 'RN de Madre Uno',
            rut: '',
            devices: ['VVP'],
            vitalSigns: { heartRate: 146 },
            evaluationScores: { cudyr: { category: 'B1' } },
          },
        },
      },
    };
    const incoming = {
      beds: {
        R3: {
          clinicalEpisodeId: '5001',
          patientName: 'Madre Uno',
          clinicalCrib: {
            clinicalEpisodeId: '987654',
            patientName: 'Rn De Madre Uno',
            rut: '',
            devices: [],
            neonatalPlacementDecision: {
              clinicalEpisodeId: '987654',
              kind: 'mother',
              bedId: 'R3',
              parentEpisodeId: '5001',
              adoptedManualEpisodeId: 'ep_manual_rn_1',
              effectiveAt: '2026-07-08T12:00:00-06:00',
              reviewedAt: '2026-07-08T12:00:00-06:00',
              reviewedBy: 'Nurse',
            },
          },
        },
      },
    };

    const preserved = preserveRayenClinicalFields({
      remoteRecord: remote,
      incomingRecord: incoming,
    });
    expect(preserved.beds.R3.clinicalCrib).toMatchObject({
      clinicalEpisodeId: '987654',
      devices: ['VVP'],
      vitalSigns: { heartRate: 146 },
      evaluationScores: { cudyr: { category: 'B1' } },
    });

    const settled = settleClinicalDerivedFullSave({
      snapshotExists: true,
      remoteData: remote,
      incoming,
      record: preserved,
      date: '2026-07-08',
      data: {},
      keepsClientMovedFields: false,
    });
    expect(settled.record.beds.R3.clinicalCrib).toMatchObject({
      clinicalEpisodeId: '987654',
      vitalSigns: { heartRate: 146 },
    });
  });
});
