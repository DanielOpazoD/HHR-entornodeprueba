// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ClinicalExplorerBar } from '@/features/census/components/clinical-explorer/ClinicalExplorerBar';
import {
  closeClinicalExplorer,
  openClinicalExplorer,
  useClinicalExplorerSelection,
} from '@/features/census/components/clinical-explorer/clinicalExplorerStore';

const DATE = '2026-11-04';
const Probe = () => {
  const selection = useClinicalExplorerSelection(DATE);
  return <output>{selection ? selection.bedId : 'censo'}</output>;
};

describe('clinical explorer entries', () => {
  afterEach(() => act(() => closeClinicalExplorer()));

  it('the bar outside the lazy body brings the census back with a click or Escape', () => {
    act(() => openClinicalExplorer({ censusDate: DATE, bedId: 'H3C1' }));
    render(
      <>
        <ClinicalExplorerBar bedId="H3C1" />
        <Probe />
      </>
    );
    expect(screen.queryByText('Censo del miércoles, 4 de noviembre de 2026')).toBeNull();
    expect(screen.getByRole('button', { name: 'Volver al censo' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByText('censo')).toBeVisible();

    act(() => openClinicalExplorer({ censusDate: DATE, bedId: 'H3C1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Volver al censo' }));
    expect(screen.getByText('censo')).toBeVisible();
  });
});
