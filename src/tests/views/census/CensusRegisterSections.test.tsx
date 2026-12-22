// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CensusRegisterSections } from '@/features/census/components/CensusRegisterSections';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';

vi.mock('@/features/census/components/DischargesSection', () => ({
  DischargesSection: () => <section data-testid="movement-section">Altas</section>,
}));

vi.mock('@/features/census/components/TransfersSection', () => ({
  TransfersSection: () => <section data-testid="movement-section">Traslados</section>,
}));

vi.mock('@/features/census/components/CMASection', () => ({
  CMASection: () => <section data-testid="movement-section">Hospitalización Diurna</section>,
}));

const renderSections = ({
  discharges = [],
  transfers = [],
  cma = [],
  accessProfile = 'default',
}: {
  discharges?: DailyRecord['discharges'];
  transfers?: DailyRecord['transfers'];
  cma?: DailyRecord['cma'];
  accessProfile?: CensusAccessProfile;
} = {}) =>
  render(
    <CensusTestHarness
      dailyRecord={createCensusTestDailyRecordValue({
        discharges,
        transfers,
        cma,
      })}
    >
      <CensusRegisterSections
        readOnly
        showBedManagerModal={false}
        onCloseBedManagerModal={vi.fn()}
        accessProfile={accessProfile}
      />
    </CensusTestHarness>
  );

const movementSectionTexts = (): string[] =>
  screen.getAllByTestId('movement-section').map(section => section.textContent || '');

describe('CensusRegisterSections', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('moves empty transfers after CMA when CMA has records and transfers does not', () => {
    renderSections({
      discharges: [DataFactory.createMockDischarge({ id: 'd1' })],
      transfers: [],
      cma: [DataFactory.createMockCMA({ id: 'c1' })],
    });

    expect(movementSectionTexts()).toEqual(['Altas', 'Hospitalización Diurna', 'Traslados']);
  });

  it('moves any empty section after sections with records', () => {
    renderSections({
      discharges: [],
      transfers: [DataFactory.createMockTransfer({ id: 't1' })],
      cma: [DataFactory.createMockCMA({ id: 'c1' })],
    });

    expect(movementSectionTexts()).toEqual(['Traslados', 'Hospitalización Diurna', 'Altas']);
  });

  it('keeps the default section order when every movement section is empty', () => {
    renderSections();

    expect(movementSectionTexts()).toEqual(['Altas', 'Traslados', 'Hospitalización Diurna']);
  });

  it('does not render movement sections for specialist access', () => {
    renderSections({ accessProfile: 'specialist' });

    expect(screen.queryByTestId('movement-section')).not.toBeInTheDocument();
  });
});
