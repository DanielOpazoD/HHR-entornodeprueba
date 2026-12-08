import { describe, expect, it } from 'vitest';
import {
  extractClinicalAuthorityPatch,
  shouldRouteClinicalAuthorityPatch,
} from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';

describe('shouldRouteClinicalAuthorityPatch · acompañantes derivados', () => {
  it('acepta un patch clínico con acompañantes derivados válidos (dateTimestamp, clinicalEpisodeId)', () => {
    const patch = {
      'beds.R3.status': 'De cuidado',
      dateTimestamp: 1_772_150_400_000,
      'beds.R3.clinicalEpisodeId': 'ep-r3',
    };

    expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(true);
    // El callable recibe sólo el sobre clínico; los derivados no viajan.
    expect(Object.keys(extractClinicalAuthorityPatch(patch))).toEqual(['beds.R3.status']);
  });

  it('sigue rechazando un patch clínico mezclado con un campo estructural real', () => {
    const patch = {
      'beds.R3.status': 'Grave',
      'beds.R3.patientName': 'Otro Nombre',
    };

    expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(false);
  });

  it('no clasifica sub-campos anidados de clinicalEpisodeId como derivados', () => {
    const patch = {
      'beds.R3.status': 'Grave',
      'beds.R3.clinicalEpisodeId.origin': 'manual',
    };

    expect(shouldRouteClinicalAuthorityPatch(patch)).toBe(false);
  });
});
