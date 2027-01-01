// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CensusActionHeaderCell } from '@/features/census/components/CensusActionHeaderCell';
import { ClinicalExplorerLaunchContext } from '@/features/census/components/clinical-explorer/clinicalExplorerLaunch';
import { DEFAULT_ACTIVE_FEATURES_POLICY } from '@/shared/access/activeFeaturesPolicy';
import { resetActiveFeaturesPolicyStoreForTests } from '@/services/storage/activeFeaturesStore';

vi.mock('@/features/census/components/ResizableHeader', () => ({
  ResizableHeader: ({ children, className }: { children: ReactNode; className?: string }) => (
    <th className={className}>{children}</th>
  ),
}));

const renderCorner = (launch: (() => void) | null, specialist = true) =>
  render(
    <ClinicalExplorerLaunchContext.Provider value={launch}>
      <table>
        <thead>
          <tr>
            <CensusActionHeaderCell
              specialist={specialist}
              width={50}
              isEditMode={false}
              onResize={vi.fn()}
              headerClassName="header"
            />
          </tr>
        </thead>
      </table>
    </ClinicalExplorerLaunchContext.Provider>
  );

describe('CensusActionHeaderCell', () => {
  beforeEach(() => {
    resetActiveFeaturesPolicyStoreForTests({
      ...DEFAULT_ACTIVE_FEATURES_POLICY,
      features: { ...DEFAULT_ACTIVE_FEATURES_POLICY.features, clinicalExplorer: 'active' },
    });
  });

  afterEach(() => {
    resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
  });

  it('hides the clinical explorer shortcut by default when the feature is hidden', () => {
    resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
    renderCorner(vi.fn());
    expect(screen.queryByRole('button', { name: 'Abrir explorador clínico' })).toBeNull();
  });

  it('offers the guide in the regular census even on an empty day', () => {
    renderCorner(null, false);
    expect(screen.getByRole('button', { name: /Guía de trabajo diario/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /explorador/ })).toBeNull();
  });

  it('opens the clinical explorer from the specialist table corner', () => {
    const launch = vi.fn();
    renderCorner(launch);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir explorador clínico' }));
    expect(launch).toHaveBeenCalledTimes(1);
    // Clearing the day moved to the «⋯» menu: the corner never offers it.
    expect(screen.queryByTitle(/Limpiar|Eliminar/)).toBeNull();
  });

  it('says why the explorer cannot open when no patient has RUT and episode', () => {
    renderCorner(null);
    const button = screen.getByRole('button', { name: 'Abrir explorador clínico' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Sin pacientes con RUT y episodio en este censo');
  });
});
