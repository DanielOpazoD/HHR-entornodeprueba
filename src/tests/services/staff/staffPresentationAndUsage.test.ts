import { describe, expect, it } from 'vitest';
import { formatStaffDisplayName } from '@/features/census/services/staffDisplayName';
import { mergeStaffCatalog, type EloisaStaffIdentity } from '@/services/staff/eloisaStaffIdentity';
import {
  nurseIdentityKey,
  reconcileNurseCatalogNames,
  reconcileSelectedNurseName,
} from '@/services/staff/nurseIdentity';
import { planSharedStaffCatalog } from '@/services/staff/sharedEloisaStaffCatalog';
import {
  VACANCY_LABEL,
  buildResolvedStaffSelectionOptions,
  isVacancySelection,
  normalizeStaffSelectionValue,
  resolveStaffSelectionValue,
  shouldOmitExtraStaffSelection,
} from '@/services/staff/staffSelectionPresentation';
import { countStaffUsage, partitionStaffOptions } from '@/services/staff/staffUsage';

const nurse: EloisaStaffIdentity = {
  key: 'nurse:id:a',
  role: 'nurse',
  practitionerId: 'a',
  name: 'Ana Maria Soto Rojas',
  aliases: ['Ana Maria Soto Rojas', 'Ana Soto'],
};

describe('staff display names', () => {
  it('uses the evidenced first name and surname without mutating canonical identity', () => {
    const original = structuredClone(nurse);
    expect(formatStaffDisplayName(nurse.name, [nurse], 'nurse')).toBe('Ana Soto');
    expect(formatStaffDisplayName('Ana Soto', [nurse], 'nurse')).toBe('Ana Soto');
    expect(nurse).toEqual(original);
  });

  it('does not guess a surname from an unstructured full name', () => {
    expect(formatStaffDisplayName('Ana Maria Roman', [], 'tens')).toBe('Ana Maria Roman');
    expect(formatStaffDisplayName('Vacante', [nurse], 'nurse')).toBe('Vacante');
  });

  it('keeps homonyms distinguishable and roles independent', () => {
    const other: EloisaStaffIdentity = {
      ...nurse,
      key: 'nurse:id:b',
      practitionerId: 'b',
      name: 'Ana Sofia Soto Diaz',
      aliases: ['Ana Sofia Soto Diaz', 'Ana Soto'],
    };
    expect(formatStaffDisplayName(nurse.name, [nurse, other], 'nurse')).toBe(nurse.name);
    expect(formatStaffDisplayName('Ana Soto', [nurse, other], 'nurse')).toBe('Ana Soto');
    expect(
      formatStaffDisplayName(
        nurse.name,
        [nurse, { ...other, key: 'tens:id:b', role: 'tens' }],
        'nurse'
      )
    ).toBe('Ana Soto');
  });
});

describe('staff preferred names', () => {
  it.each([
    ['Ana Pena', 'Ana Peña', 'Ana Peña'],
    ['Ana Peña', 'Ana Pena', 'Ana Peña'],
    ['Jose Nuñez', 'José Núñez', 'José Núñez'],
    ['Aina Vergues', 'Aïna Vergües', 'Aïna Vergües'],
    ['Begoña Muñoz', 'BEGONA MUNOZ', 'Begoña Muñoz'],
    ['Ana Peña', '  ANA   PEÑA ', 'Ana Peña'],
  ])('keeps the accented catalog spelling: %s / %s', (saved, incoming, preferred) => {
    const entries: EloisaStaffIdentity[] = [
      { key: 'nurse:synthetic', role: 'nurse', name: incoming, aliases: [incoming] },
    ];
    expect(mergeStaffCatalog([saved], entries, 'nurse')).toEqual([preferred]);
    expect(planSharedStaffCatalog([], entries, [saved], []).nurseNames).toEqual([preferred]);
    expect(reconcileNurseCatalogNames([saved, incoming])).toEqual([preferred]);
    expect(reconcileSelectedNurseName(saved, [incoming, preferred])).toBe(preferred);
  });

  // The contract folds only tildes, diaeresis, ñ, case and spacing; other marks are other names.
  it.each([
    ['Ana França', 'Ana Franca'],
    ['Ana Côte', 'Ana Cote'],
    ['Agnès Soto', 'Agnes Soto'],
    ['João Soto', 'Joao Soto'],
  ])('keeps %s and %s as two people', (marked, plain) => {
    expect(nurseIdentityKey(marked)).not.toBe(nurseIdentityKey(plain));
    expect(reconcileNurseCatalogNames([marked, plain])).toEqual([marked, plain]);
    expect(reconcileSelectedNurseName(plain, [marked])).toBe(plain);
  });

  it('keeps distinct full identities and leaves historical input unchanged', () => {
    const historical = ['Ana Pena Soto', 'Ana Peña Rojas'];
    expect(reconcileNurseCatalogNames(historical)).toEqual(historical);
    expect(historical).toEqual(['Ana Pena Soto', 'Ana Peña Rojas']);
  });

  it('groups historical shift spellings without changing stored selections', () => {
    const selected = ['Ana Pena'];
    const options = buildResolvedStaffSelectionOptions(['Ana Peña'], selected);
    expect(options).toEqual(['Vacante', 'Ana Peña']);
    expect(resolveStaffSelectionValue(selected[0], [], 'tens', options)).toBe('Ana Peña');
    expect(selected).toEqual(['Ana Pena']);
  });
});

describe('staffSelectionPresentation', () => {
  it('normalizes vacancy-like values and resolves unique options once', () => {
    expect(normalizeStaffSelectionValue('')).toBe(VACANCY_LABEL);
    expect(normalizeStaffSelectionValue('--')).toBe(VACANCY_LABEL);
    expect(isVacancySelection('')).toBe(true);
    expect(shouldOmitExtraStaffSelection('')).toBe(true);

    expect(
      buildResolvedStaffSelectionOptions(['Ana', ''], ['Ana', '--', 'Vacante', 'Carla'])
    ).toEqual(['Vacante', 'Ana', 'Carla']);
  });
});

describe('staff usage disclosure', () => {
  it('counts a professional once per census and role, resolving confirmed aliases', () => {
    expect(
      countStaffUsage(
        [
          {
            nursesDayShift: ['Ana Soto', 'Vacante'],
            nursesNightShift: ['Ana Soto Diaz'],
            tensDayShift: ['Ana Soto'],
          },
          { nurses: ['Ana Soto'] },
        ],
        [{ key: 'nurse:a', role: 'nurse', name: 'Ana Soto Diaz', aliases: ['Ana Soto'] }]
      )
    ).toEqual({
      // Counted per person: the Eloísa ID's key, or the folded name of someone without one.
      nurse: { 'nurse:a': 2 },
      tens: { 'text:ana soto': 1 },
    });
  });

  it('hides a quarter deterministically, but never vacancy or a current selection', () => {
    const options = [
      'Vacante',
      'Ana',
      'Berta',
      'Carla',
      'Dora',
      'Elena',
      'Fabiola',
      'Gloria',
      'Hilda',
    ];
    const groups = partitionStaffOptions(options, ['Berta'], { 'text:ana': 5 });
    expect(groups.hidden).toEqual(['Carla', 'Dora']);
    expect(groups.visible).toContain('Berta');
    expect(groups.visible).toContain('Vacante');
    expect(groups.visible).toContain('Ana');
  });

  it('does not invent a ranking without evidence or hide everyone in small lists', () => {
    expect(partitionStaffOptions(['Ana', 'Berta', 'Carla', 'Dora'], [], {}).hidden).toEqual([]);
    expect(partitionStaffOptions(['Ana', 'Berta', 'Carla'], [], { 'text:ana': 2 }).hidden).toEqual(
      []
    );
    expect(
      partitionStaffOptions(['Ana', 'Berta', 'Carla', 'Dora'], ['Ana', 'Berta', 'Carla', 'Dora'], {
        'text:ana': 2,
      }).hidden
    ).toEqual([]);
  });
});
