import type { UpcChecklistRecord } from '@/domain/upc/upcContracts';
import {
  resolveUpcEmailBlockReason,
  resolveUpcReviewReason,
} from '@/features/census/domain/upcEvaluationPolicy';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import { parsePatientDataWithDefaults } from '@/schemas/zodSchemas';
import { preparePatientForCarryover } from '@/services/repositories/dailyRecordClinicalDomainService';
import {
  formatCensusIsoDate,
  formatCensusMonthName,
  formatCensusRouteDateLabel,
  formatCensusShortDayMonth,
} from '@/shared/census/censusPresentation';
import {
  isUciEligibleBedId,
  isUpcEligibleBedId,
  normalizePatientUpcForBed,
  resolveEffectiveUpcState,
  resolveNormalizedUpcFlag,
  resolveUpcClassificationFromChecklist,
} from '@/shared/census/upcBedPolicy';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it } from 'vitest';

describe('censusPresentation', () => {
  describe('censusPresentation', () => {
    it('formats census ISO dates consistently', () => {
      expect(formatCensusIsoDate('2025-01-02')).toBe('02-01-2025');
      expect(formatCensusShortDayMonth('2025-01-02')).toBe('02-01');
      expect(formatCensusRouteDateLabel('2025-01-02')).toBe('02-01-2025');
    });

    it('builds a capitalized month label and tolerates invalid dates', () => {
      expect(formatCensusMonthName('2025-03-15')).toBe('Marzo');
      expect(formatCensusIsoDate('invalid-date')).toBe('invalid-date');
    });
  });
});

describe('upcBedPolicy', () => {
  describe('isUpcEligibleBedId', () => {
    it('accepts R1-R4', () => {
      expect(isUpcEligibleBedId('R1')).toBe(true);
      expect(isUpcEligibleBedId('R2')).toBe(true);
      expect(isUpcEligibleBedId('R3')).toBe(true);
      expect(isUpcEligibleBedId('R4')).toBe(true);
    });

    it('accepts NEO1 and NEO2', () => {
      expect(isUpcEligibleBedId('NEO1')).toBe(true);
      expect(isUpcEligibleBedId('NEO2')).toBe(true);
    });

    it('rejects H beds', () => {
      expect(isUpcEligibleBedId('H1C1')).toBe(false);
      expect(isUpcEligibleBedId('H6C2')).toBe(false);
    });

    it('rejects null/undefined/empty', () => {
      expect(isUpcEligibleBedId(null)).toBe(false);
      expect(isUpcEligibleBedId(undefined)).toBe(false);
      expect(isUpcEligibleBedId('')).toBe(false);
    });
  });

  describe('isUciEligibleBedId', () => {
    it('accepts R1-R4', () => {
      expect(isUciEligibleBedId('R1')).toBe(true);
      expect(isUciEligibleBedId('R4')).toBe(true);
    });

    it('rejects NEO beds (protocol §3: Neo can only be UTI, never UCI)', () => {
      expect(isUciEligibleBedId('NEO1')).toBe(false);
      expect(isUciEligibleBedId('NEO2')).toBe(false);
    });

    it('rejects H beds', () => {
      expect(isUciEligibleBedId('H1C1')).toBe(false);
    });

    it('rejects null/undefined', () => {
      expect(isUciEligibleBedId(null)).toBe(false);
      expect(isUciEligibleBedId(undefined)).toBe(false);
    });
  });

  describe('resolveUpcClassificationFromChecklist', () => {
    it('returns null for undefined checklist', () => {
      expect(resolveUpcClassificationFromChecklist(undefined)).toBeNull();
      expect(resolveUpcClassificationFromChecklist(null)).toBeNull();
    });

    it('returns null for checklist with null classification', () => {
      expect(
        resolveUpcClassificationFromChecklist({
          uciCriteria: [],
          utiCriteria: [],
          classification: null,
          evaluatedAt: '',
        })
      ).toBeNull();
    });

    it('returns the stored classification', () => {
      expect(
        resolveUpcClassificationFromChecklist({
          uciCriteria: ['uci_vmi'],
          utiCriteria: [],
          classification: 'UPC_UCI',
          evaluatedAt: '2026-04-14T00:00:00Z',
        })
      ).toBe('UPC_UCI');
    });
  });

  describe('resolveNormalizedUpcFlag', () => {
    it('returns true only for eligible beds with isUPC=true', () => {
      expect(resolveNormalizedUpcFlag('R1', true)).toBe(true);
      expect(resolveNormalizedUpcFlag('NEO1', true)).toBe(true);
    });

    it('returns false for ineligible beds even if isUPC=true', () => {
      expect(resolveNormalizedUpcFlag('H1C1', true)).toBe(false);
    });

    it('returns false for eligible beds with isUPC=false', () => {
      expect(resolveNormalizedUpcFlag('R1', false)).toBe(false);
    });

    it('handles null/undefined', () => {
      expect(resolveNormalizedUpcFlag(null, true)).toBe(false);
      expect(resolveNormalizedUpcFlag('R1', null)).toBe(false);
      expect(resolveNormalizedUpcFlag(undefined, undefined)).toBe(false);
    });
  });

  describe('resolveEffectiveUpcState', () => {
    it('prefers structured checklist data over a stale legacy boolean on eligible beds', () => {
      expect(
        resolveEffectiveUpcState({
          bedId: 'R1',
          isUPC: false,
          checklist: {
            uciCriteria: ['uci_vmi'],
            utiCriteria: [],
            classification: 'UPC_UCI',
            evaluatedAt: '2026-04-18T10:00:00Z',
          },
        })
      ).toEqual({
        classification: 'UPC_UCI',
        isUpc: true,
      });
    });

    it('treats legacy isUPC as UTI when checklist is absent on eligible beds', () => {
      expect(
        resolveEffectiveUpcState({
          bedId: 'R2',
          isUPC: true,
          checklist: undefined,
        })
      ).toEqual({
        classification: 'UPC_UTI',
        isUpc: true,
      });
    });

    it('returns no-upc on ineligible beds even with stale sources', () => {
      expect(
        resolveEffectiveUpcState({
          bedId: 'H1C1',
          isUPC: true,
          checklist: {
            uciCriteria: ['uci_vmi'],
            utiCriteria: [],
            classification: 'UPC_UCI',
            evaluatedAt: '2026-04-18T10:00:00Z',
          },
        })
      ).toEqual({
        classification: null,
        isUpc: false,
      });
    });
  });
});

describe('upcEmailPolicy', () => {
  const date = '2026-09-04';
  const evaluation = (bedId = 'R1'): UpcChecklistRecord => ({
    uciCriteria: [],
    utiCriteria: [],
    classification: null,
    evaluatedAt: '2026-09-04T09:00:00Z',
    evaluatedForDate: date,
    evaluatedBedId: bedId,
    evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
    responsibleNurse: { name: 'Enfermera de prueba', source: 'assigned' },
  });
  const patient = (bedId: string, completed = false) =>
    DataFactory.createMockPatient(bedId, {
      patientName: 'Paciente sintético',
      upcChecklist: completed ? evaluation(bedId) : undefined,
    });

  describe('UPC email gate', () => {
    it.each(['R1', 'R2', 'R3', 'R4', 'NEO1', 'NEO2'])(
      'blocks an occupied %s with no daily review',
      bedId => {
        expect(
          resolveUpcEmailBlockReason({ date, beds: { [bedId]: patient(bedId) } }, date)
        ).toContain(bedId);
      }
    );
    it('ignores empty beds and occupied beds outside the UPC scope', () => {
      expect(
        resolveUpcEmailBlockReason(
          {
            date,
            beds: {
              R1: DataFactory.createMockPatient('R1', { patientName: '', isBlocked: true }),
              H1C1: patient('H1C1'),
            },
          },
          date
        )
      ).toBeNull();
    });
    it('accepts No UPC without a shift and preserves it through storage parsing', () => {
      const reloaded = parsePatientDataWithDefaults(patient('R1', true), 'R1');
      expect(reloaded.upcChecklist).toEqual(evaluation());
      expect(resolveUpcEmailBlockReason({ date, beds: { R1: reloaded } }, date)).toBeNull();
      expect(resolveUpcReviewReason(reloaded.upcChecklist, 'R1', date)).toBeNull();
      expect(resolveUpcReviewReason(reloaded.upcChecklist, 'R1', '2026-09-05')).toContain('diaria');
    });
    it.each([
      { evaluatedForDate: '2026-09-03' },
      { reviewRequired: true },
      { evaluatedBedId: 'R2' },
      { responsibleNurse: undefined },
    ])('blocks stale, moved or incomplete evaluations: %j', patch => {
      const current = { ...patient('R1', true), upcChecklist: { ...evaluation(), ...patch } };
      expect(resolveUpcEmailBlockReason({ date, beds: { R1: current } }, date)).toContain('R1');
    });
    it('requires the clinical crib independently without exposing patient identifiers', () => {
      const mother = { ...patient('R1', true), clinicalCrib: patient('R1') };
      const reason = resolveUpcEmailBlockReason({ date, beds: { R1: mother } }, date);
      expect(reason).toContain('R1 (cuna clínica)');
      expect(reason).not.toContain('Paciente sintético');
      mother.clinicalCrib = patient('R1', true);
      expect(resolveUpcEmailBlockReason({ date, beds: { R1: mother } }, date)).toBeNull();
    });
    it('rejects a different selected day', () => {
      expect(resolveUpcEmailBlockReason({ date, beds: {} }, '2026-09-05')).toContain('fecha');
    });
  });
});

describe('upcEvaluationPolicy', () => {
  const checklist: UpcChecklistRecord = {
    uciCriteria: [],
    utiCriteria: [],
    classification: null,
    evaluatedAt: '2026-09-04T12:00:00Z',
    evaluatedForDate: '2026-09-04',
    evaluatedBedId: 'R1',
    evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
    responsibleNurse: { name: 'Enfermera A', shift: 'day', source: 'assigned' },
  };

  describe('UPC daily and movement review policy', () => {
    it.each(['R1', 'R2', 'R3', 'R4', 'NEO1', 'NEO2'])(
      'deactivates UPC from %s in medium beds without losing audit or blocking email',
      bedId => {
        const original = {
          ...checklist,
          evaluatedBedId: bedId,
          classification: 'UPC_UTI' as const,
          utiCriteria: ['uti_mon_cardiaca' as const],
        };
        const patient = {
          bedId,
          patientName: 'Paciente de prueba',
          isUPC: true,
          upcChecklist: original,
        };
        const moved = normalizePatientUpcForBed(patient, 'H6C2');
        expect(moved.isUPC).toBe(false);
        expect(resolveEffectiveUpcState({ ...moved, checklist: moved.upcChecklist })).toEqual({
          classification: null,
          isUpc: false,
        });
        expect(moved.upcChecklist).toEqual({ ...original, reviewRequired: true });
        expect(resolveUpcReviewReason(moved.upcChecklist, 'H6C2', '2026-09-04')).toBeNull();
        expect(
          resolveUpcEmailBlockReason({ date: '2026-09-04', beds: { H6C2: moved } }, '2026-09-04')
        ).toBeNull();
        const returned = normalizePatientUpcForBed(moved, bedId);
        expect(resolveUpcReviewReason(returned.upcChecklist, bedId, '2026-09-04')).toMatch(
          /cambio de cama/
        );
        expect(patient.upcChecklist).toBe(original);
        expect(original.reviewRequired).toBeUndefined();
      }
    );
    it.each(['R1', 'R2', 'R3', 'R4', 'NEO1', 'NEO2'])('requires a review in %s', bed => {
      expect(resolveUpcReviewReason(undefined, bed, '2026-09-04')).toMatch(/pendiente/);
    });
    it.each(['H1C1', 'H5C1', 'EXTRA1'])('does not extend the scope to %s', bed => {
      expect(resolveUpcReviewReason(undefined, bed, '2026-09-04')).toBeNull();
    });
    it('accepts a completed No UPC evaluation, but not one copied to the following day', () => {
      expect(resolveUpcReviewReason(checklist, 'R1', '2026-09-04')).toBeNull();
      expect(resolveUpcReviewReason(checklist, 'R1', '2026-09-05')).toMatch(/diaria/);
    });
    it.each([
      { evaluatedBy: undefined },
      { evaluatedAt: 'bad' },
      { evaluatedBedId: undefined },
      { responsibleNurse: undefined },
      { evaluatedForDate: undefined },
    ])('keeps legacy or incomplete reviews pending: %j', patch => {
      expect(resolveUpcReviewReason({ ...checklist, ...patch }, 'R1', '2026-09-04')).not.toBeNull();
    });
    it('retains criteria and audit, but invalidates a move out AND back', () => {
      const patient = { bedId: 'R1', isUPC: false, upcChecklist: checklist };
      expect(normalizePatientUpcForBed(patient, 'R1')).toBe(patient);
      const moved = normalizePatientUpcForBed(patient, 'R2');
      const returned = normalizePatientUpcForBed(moved, 'R1');
      expect(returned.upcChecklist).toEqual({ ...checklist, reviewRequired: true });
      expect(resolveUpcReviewReason(returned.upcChecklist, 'R1', '2026-09-04')).toMatch(
        /cambio de cama/
      );
    });
    it('preserves metadata through storage parsing and daily carryover', () => {
      const patient = DataFactory.createMockPatient('R1', { upcChecklist: checklist });
      const reloaded = parsePatientDataWithDefaults(JSON.parse(JSON.stringify(patient)), 'R1');
      expect(reloaded.upcChecklist).toEqual(checklist);
      const carried = preparePatientForCarryover(reloaded);
      expect(carried.upcChecklist).toEqual(checklist);
      expect(resolveUpcReviewReason(carried.upcChecklist, 'R1', '2026-09-05')).not.toBeNull();
    });
    it('preserves valid UPC audit if an unrelated invalid field triggers patient recovery', () => {
      const patient = DataFactory.createMockPatient('R1', { upcChecklist: checklist });
      const recovered = parsePatientDataWithDefaults({ ...patient, bedMode: 'Adulto' }, 'R1');
      expect(recovered.upcChecklist).toEqual(checklist);
      expect(resolveUpcReviewReason(recovered.upcChecklist, 'R1', '2026-09-04')).toBeNull();
    });
    it('invalidates the attached crib review without overwriting the parent evaluation', () => {
      const patient = {
        bedId: 'R1',
        isUPC: false,
        upcChecklist: checklist,
        clinicalCrib: {
          bedId: 'R1',
          isUPC: false,
          upcChecklist: {
            ...checklist,
            evaluatedBy: { uid: 'crib-account', displayName: 'Prueba' },
          },
        },
      };
      const moved = normalizePatientUpcForBed(patient, 'R2');
      expect(moved.clinicalCrib.bedId).toBe('R2');
      expect(moved.clinicalCrib.upcChecklist.reviewRequired).toBe(true);
      expect(moved.clinicalCrib.upcChecklist.evaluatedBy.uid).toBe('crib-account');
      expect(moved.upcChecklist.evaluatedBy?.uid).toBe('test');
    });
    it('invalidates the UPC review when a patient is moved manually', () => {
      const record = DataFactory.createMockDailyRecord('2026-09-04');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente de prueba',
        upcChecklist: checklist,
      });
      record.beds.R2 = DataFactory.createMockPatient('R2', { patientName: '' });
      const patch = buildMovePatientPatches(record, 'R1', 'R2');
      expect(patch?.['beds.R2']).toMatchObject({
        bedId: 'R2',
        upcChecklist: { reviewRequired: true },
      });
    });
    it('accepts the signed-in professional for a session-signed evaluation', () => {
      const signed = {
        ...checklist,
        signatureSource: 'session' as const,
        responsibleNurse: undefined,
      };
      expect(resolveUpcReviewReason(signed, 'R1', '2026-09-04')).toBeNull();
      expect(
        resolveUpcReviewReason({ ...signed, evaluatedBy: undefined }, 'R1', '2026-09-04')
      ).toMatch(/pendiente/);
    });
  });
});
