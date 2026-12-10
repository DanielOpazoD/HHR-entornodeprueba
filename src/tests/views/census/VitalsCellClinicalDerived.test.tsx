// @vitest-environment jsdom
import { memo } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ClinicalDerivedEpisodeDoc } from '@/types/domain/clinicalDerived';
import type { PatientData } from '@/types/domain/patient';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';

const mocks = vi.hoisted(() => ({
  isFirestoreEnabled: vi.fn(() => true),
  readDoc: vi.fn(),
  readDocs: vi.fn(),
}));

vi.mock('@/services/repositories/repositoryConfig', () => ({
  isFirestoreEnabled: mocks.isFirestoreEnabled,
}));
vi.mock('@/services/storage/firestore/clinicalDerivedEpisodeReader', () => ({
  readClinicalDerivedEpisodeDoc: mocks.readDoc,
  readClinicalDerivedEpisodeDocs: mocks.readDocs,
}));

import { ClinicalExplorerVitals } from '@/features/census/components/clinical-explorer/ClinicalExplorerVitals';
import { VitalsCell } from '@/features/census/components/patient-row/VitalsCell';
import { PatientInputFlowSection } from '@/features/census/components/patient-row/PatientInputCellSections';
import {
  ClinicalDerivedDayProvider,
  resolveClinicalDerivedDayGeneration,
  useClinicalDerivedDayRevision,
  useClinicalDerivedEpisodeGeneration,
} from '@/features/census/components/patient-row/clinicalDerivedDayContext';
import type { PatientInputFlowSectionBindings } from '@/features/census/components/patient-row/patientInputSectionContracts';
import { DataFactory } from '@/tests/factories/DataFactory';
import { splitEpisode } from '@/tests/factories/splitEpisode';
// Warm the lazy modal and the read path so a loaded machine does not time the window out.
import '@/features/census/components/patient-row/VitalsDetailModal';
import '@/services/repositories/dailyRecordClinicalDerivedReadService';

const DATE = '2026-11-02';
const GENERATION = 'gen_synthetic_a';

const vital = (hour: number): PatientVitalSigns => ({
  recordedDate: DATE,
  recordedAt: `02-11-2026 ${String(hour).padStart(2, '0')}:00`,
  systolic: 120,
  diastolic: 80,
  heartRate: 70 + hour,
  spo2: 97,
  temperature: 36.6,
  respiratoryRate: 16,
  painEva: null,
  hgt: null,
  insulinUnits: null,
  insulinQuadrant: null,
  observations: null,
  author: '',
  authorRole: '',
});
const latest = vital(9);
const embedded = [latest, vital(8), vital(7)];

const patient = (extra: Partial<PatientData> = {}) =>
  DataFactory.createMockPatient('R1', {
    patientName: 'Paciente Sintético',
    age: '40',
    clinicalEpisodeId: 'ep_synthetic',
    vitalSigns: latest,
    vitalSignsHistory: embedded,
    ...extra,
  });

const episodeDoc = (extra: Partial<ClinicalDerivedEpisodeDoc>) => ({
  schemaVersion: 1,
  date: DATE,
  clinicalEpisodeId: 'ep_synthetic',
  layoutGeneration: GENERATION,
  dayRevision: 4,
  ...extra,
});

const openWindow = (layoutGeneration?: string) => {
  render(
    <table>
      <tbody>
        <tr>
          <VitalsCell
            data={layoutGeneration ? splitEpisode(patient()) : patient()}
            date={DATE}
            clinicalEpisodeId="ep_synthetic"
            layoutGeneration={layoutGeneration}
          />
        </tr>
      </tbody>
    </table>
  );
  fireEvent.click(screen.getByRole('button', { name: /^Signos vitales:/ }));
};

const resolvedWith = (doc: unknown) => ({ status: 'resolved', doc, fromCache: false });

describe('vitals window on a split day (D10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isFirestoreEnabled.mockReturnValue(true);
  });

  it('opens the same split-episode history from the explorer only on demand', async () => {
    mocks.readDoc.mockResolvedValue(
      resolvedWith(episodeDoc({ vitalSignsHistory: [latest, vital(5), vital(4), vital(3)] }))
    );
    render(
      <ClinicalDerivedDayProvider
        value={{ generation: GENERATION, dayRevision: 4, duplicateEpisodeIds: new Set() }}
      >
        <ClinicalExplorerVitals
          patient={{ bedId: 'R1', episodeId: 'ep_synthetic', data: splitEpisode(patient()) }}
          censusDate={DATE}
        />
      </ClinicalDerivedDayProvider>
    );
    expect(mocks.readDoc).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(await screen.findByText('Historial · 4 tomas')).toBeInTheDocument();
    expect(mocks.readDoc).toHaveBeenCalledWith(DATE, GENERATION, 'ep_synthetic', {
      source: 'default',
    });
  });

  it("shows the episode document's history, read once from the SDK default source", async () => {
    mocks.readDoc.mockResolvedValue(
      resolvedWith(episodeDoc({ vitalSignsHistory: [latest, vital(5), vital(4), vital(3)] }))
    );
    openWindow(GENERATION);

    expect(await screen.findByText('Historial · 4 tomas')).toBeInTheDocument();
    expect(mocks.readDoc).toHaveBeenCalledTimes(1);
    expect(mocks.readDoc).toHaveBeenCalledWith(DATE, GENERATION, 'ep_synthetic', {
      source: 'default',
    });
  });

  it('a document that clears the history leaves only the latest reading', async () => {
    mocks.readDoc.mockResolvedValue(resolvedWith(episodeDoc({ vitalSignsHistory: null })));
    openWindow(GENERATION);

    await screen.findByText('Última toma');
    await waitFor(() => expect(screen.queryByText(/Historial/)).not.toBeInTheDocument());
  });

  it.each([
    ['a document without the field', resolvedWith(episodeDoc({}))],
    ['no document', resolvedWith(null)],
  ])('shows only the latest reading with %s', async (_label, result) => {
    mocks.readDoc.mockResolvedValue(result);
    openWindow(GENERATION);

    await screen.findByText('Última toma');
    await waitFor(() => expect(mocks.readDoc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByText(/Historial/)).not.toBeInTheDocument();
  });

  it('shows unavailable history when the read throws', async () => {
    mocks.readDoc.mockRejectedValue(new Error('synthetic failure'));
    openWindow(GENERATION);

    expect(await screen.findByRole('alert')).toHaveTextContent('Historial no disponible');
  });

  it('reads nothing on an unmarked day', async () => {
    openWindow();

    expect(await screen.findByText('Historial · 3 tomas')).toBeInTheDocument();
    expect(mocks.readDoc).not.toHaveBeenCalled();
  });

  const openRowWindow = (duplicateEpisodeIds: string[] = []) => {
    const bindings = {
      shared: {
        data: patient(),
        currentDateString: DATE,
        isSubRow: false,
        isEmpty: false,
        isLocked: false,
      },
      handleDebouncedText: () => () => undefined,
      onChange: {},
    } as unknown as PatientInputFlowSectionBindings;
    render(
      <ClinicalDerivedDayProvider
        value={{ generation: GENERATION, duplicateEpisodeIds: new Set(duplicateEpisodeIds) }}
      >
        <table>
          <tbody>
            <tr>
              <PatientInputFlowSection {...bindings} accessProfile="specialist" />
            </tr>
          </tbody>
        </table>
      </ClinicalDerivedDayProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: /^Signos vitales:/ }));
  };

  it('gets the date, the episode and the marker from the census row', async () => {
    mocks.readDoc.mockResolvedValue(resolvedWith(episodeDoc({ vitalSignsHistory: [latest] })));
    openRowWindow();

    await screen.findByText('Última toma');
    await waitFor(() =>
      expect(mocks.readDoc).toHaveBeenCalledWith(DATE, GENERATION, 'ep_synthetic', {
        source: 'default',
      })
    );
    await waitFor(() => expect(screen.queryByText(/Historial/)).not.toBeInTheDocument());
  });

  it('reads nothing for an episode active twice on the day (D4)', async () => {
    openRowWindow(['ep_synthetic']);

    expect(await screen.findByText('Historial · 3 tomas')).toBeInTheDocument();
    expect(mocks.readDoc).not.toHaveBeenCalled();
  });

  it('passes only the generation of a marker this client understands', () => {
    expect(resolveClinicalDerivedDayGeneration({ version: 1, generation: GENERATION })).toBe(
      GENERATION
    );
    expect(resolveClinicalDerivedDayGeneration({ version: 2, generation: GENERATION })).toBe(
      undefined
    );
    expect(resolveClinicalDerivedDayGeneration(undefined)).toBe(undefined);
    expect(resolveClinicalDerivedDayGeneration({ version: 1 })).toBe(undefined);
  });

  it('does not re-render layout consumers when only dayRevision increments', () => {
    const duplicateEpisodeIds = new Set<string>();
    const layoutRenders = vi.fn();
    const revisionRenders = vi.fn();

    const LayoutConsumer = memo(function LayoutConsumer() {
      const generation = useClinicalDerivedEpisodeGeneration('ep_synthetic');
      layoutRenders(generation);
      return <span data-testid="layout-gen">{generation}</span>;
    });
    const RevisionConsumer = memo(function RevisionConsumer() {
      const revision = useClinicalDerivedDayRevision();
      revisionRenders(revision);
      return <span data-testid="day-rev">{revision}</span>;
    });

    const { rerender } = render(
      <ClinicalDerivedDayProvider
        value={{ generation: GENERATION, dayRevision: 1, duplicateEpisodeIds }}
      >
        <LayoutConsumer />
        <RevisionConsumer />
      </ClinicalDerivedDayProvider>
    );

    expect(layoutRenders).toHaveBeenCalledTimes(1);
    expect(revisionRenders).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('day-rev').textContent).toBe('1');

    rerender(
      <ClinicalDerivedDayProvider
        value={{ generation: GENERATION, dayRevision: 2, duplicateEpisodeIds }}
      >
        <LayoutConsumer />
        <RevisionConsumer />
      </ClinicalDerivedDayProvider>
    );

    expect(layoutRenders).toHaveBeenCalledTimes(1);
    expect(revisionRenders).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('day-rev').textContent).toBe('2');
  });
});
