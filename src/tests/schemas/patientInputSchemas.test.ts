import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isValidPatientAgeInput,
  isValidPatientNameInput,
  PatientInputSchema,
} from '@/features/census/domain/inputSchemas';

const patient = (age: string) => ({
  patientName: 'Paciente prueba',
  rut: '',
  age,
  birthDate: '',
});

const ZONES = [
  'UTC',
  'America/Santiago',
  'Pacific/Easter',
  'Pacific/Auckland',
  'Pacific/Pago_Pago',
];

const acceptsBirthDate = (birthDate: string) =>
  PatientInputSchema.shape.birthDate.safeParse(birthDate).success;

describe('PatientInputSchema pediatric age', () => {
  it.each(['0d', '20d', '2m 5d', '6m', '23m', '24m', '1560m', '2a 3m', '3a 11m', '4', '130a'])(
    'accepts the clinical age format %s',
    age => {
      expect(PatientInputSchema.safeParse(patient(age)).success).toBe(true);
      expect(isValidPatientAgeInput(age)).toBe(true);
    }
  );

  it.each([
    '2 meses',
    '2m + 5d',
    '2a 3m 1d',
    '0m',
    '1561m',
    '0m 5d',
    '6m 2d',
    '3m 32d',
    '1a 2m',
    '2a 12m',
    '2a 99m',
    '4a 2m',
    '131',
    '131a',
    '99999999',
  ])('rejects unsupported or out-of-range age %s', age => {
    expect(PatientInputSchema.safeParse(patient(age)).success).toBe(false);
    expect(isValidPatientAgeInput(age)).toBe(false);
  });

  it('keeps fast name predicate aligned with PatientInputSchema', () => {
    for (const candidate of ['', '   ', 'Juan Pérez', 'A'.repeat(100), 'A'.repeat(101)]) {
      expect(isValidPatientNameInput(candidate)).toBe(
        PatientInputSchema.shape.patientName.safeParse(candidate).success
      );
    }
  });
});

describe.each(ZONES)('birth date on a %s computer', zone => {
  const deviceZone = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  });

  // Rapa Nui is UTC-5 in November and UTC-6 in July.
  it.each([
    ['2026-11-15T05:30:00Z', '00:30 on 15 Nov'],
    ['2026-11-15T17:00:00Z', '12:00 on 15 Nov'],
    ['2026-11-15T23:30:00Z', '18:30 on 15 Nov'],
    ['2026-11-16T00:30:00Z', '19:30 on 15 Nov'],
    ['2026-11-16T04:30:00Z', '23:30 on 15 Nov'],
  ])('accepts today and rejects tomorrow at %s (%s in Rapa Nui)', instant => {
    process.env.TZ = zone;
    vi.useFakeTimers({ now: new Date(instant) });
    expect(acceptsBirthDate('2026-11-14')).toBe(true);
    expect(acceptsBirthDate('2026-11-15')).toBe(true);
    expect(acceptsBirthDate('2026-11-16')).toBe(false);
  });

  it('uses the winter offset too', () => {
    process.env.TZ = zone;
    // 23:30 on 15 Jul in Rapa Nui.
    vi.useFakeTimers({ now: new Date('2026-07-16T05:30:00Z') });
    expect(acceptsBirthDate('2026-07-15')).toBe(true);
    expect(acceptsBirthDate('2026-07-16')).toBe(false);
  });

  it('keeps accepting an empty value and rejecting another format', () => {
    process.env.TZ = zone;
    expect(acceptsBirthDate('')).toBe(true);
    expect(acceptsBirthDate('15-11-2026')).toBe(false);
  });
});
