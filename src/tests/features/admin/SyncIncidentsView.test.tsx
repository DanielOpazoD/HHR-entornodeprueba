// @vitest-environment jsdom
import * as downloadBlobModule from '@/utils/downloadBlob';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import type { SyncIncidentRecord } from '@/types/domain/syncIncident';

const serviceMocks = vi.hoisted(() => ({
  listSyncIncidentsPage: vi.fn(),
  generateSyncIncidentsWorkbook: vi.fn(),
  downloadBlob: vi.fn(),
}));

vi.mock('@/services/admin/syncIncidentService', () => ({
  listSyncIncidentsPage: serviceMocks.listSyncIncidentsPage,
}));

vi.mock('@/features/admin/services/syncIncidentsWorkbook', () => ({
  generateSyncIncidentsWorkbook: serviceMocks.generateSyncIncidentsWorkbook,
}));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(serviceMocks.downloadBlob as typeof downloadBlobModule.downloadBlob);
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

vi.mock('@/features/admin/components/InvalidClinicalEpisodesPanel', () => ({
  InvalidClinicalEpisodesPanel: () => (
    <div data-testid="invalid-clinical-episodes-panel">Pacientes marcados</div>
  ),
}));

import { SyncIncidentsView } from '@/features/admin/components/SyncIncidentsView';

const sampleIncidents: SyncIncidentRecord[] = [
  {
    id: 'si_aaaaaaaaaaaaaaaa',
    runId: 'run-alpha-1234',
    censusDate: '2026-12-28',
    occurredAt: '2026-12-28T15:00:00.000Z',
    actorUid: 'nurse_1',
    code: 'principal-bed-collision',
    outcome: 'blocked',
    bedId: 'H5C1',
    bedType: 'Media',
    patients: [
      {
        role: 'current',
        clinicalEpisodeId: 'ep_1',
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        diagnosis: 'Neumonía comunitaria',
        admissionDate: '2026-12-20',
      },
      {
        role: 'incoming',
        clinicalEpisodeId: 'ep_2',
        patientName: 'Paciente Dos',
        rut: '22.222.222-2',
        diagnosis: 'Apendicitis aguda',
        admissionDate: '2026-12-28',
      },
    ],
    resolvesId: null,
  },
  {
    id: 'si_bbbbbbbbbbbbbbbb',
    runId: 'run-alpha-1234',
    censusDate: '2026-12-28',
    occurredAt: '2026-12-28T15:05:00.000Z',
    actorUid: 'nurse_1',
    code: 'sync-conflict-resolved',
    outcome: 'resolved',
    bedId: 'H5C1',
    bedType: 'Media',
    patients: [
      {
        role: 'current',
        clinicalEpisodeId: 'ep_1',
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        diagnosis: 'Neumonía comunitaria',
        admissionDate: '2026-12-20',
      },
    ],
    resolvesId: 'si_aaaaaaaaaaaaaaaa',
  },
];

describe('SyncIncidentsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceMocks.generateSyncIncidentsWorkbook.mockResolvedValue({
      xlsx: { writeBuffer: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])) },
    });
  });

  it('renders incidents, filters by category/outcome/search, and shows resolvesId linkage', async () => {
    serviceMocks.listSyncIncidentsPage.mockResolvedValueOnce({
      items: sampleIncidents,
      truncated: false,
    });
    const user = userEvent.setup();

    render(<SyncIncidentsView />);

    await waitFor(() => expect(screen.getByText('Paciente Dos')).toBeInTheDocument());
    expect(screen.getByText('Total: 2')).toBeInTheDocument();
    expect(screen.getByText('↳ si_aaaaaaaaaaaaaaaa')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Resultado'), 'resolved');
    expect(screen.getByText('Total: 1')).toBeInTheDocument();
    expect(screen.queryByText('Paciente Dos')).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Resultado'), '');
    await user.type(screen.getByLabelText(/Buscar cama/i), 'Apendicitis');
    expect(screen.getByText('Total: 1')).toBeInTheDocument();
    expect(screen.getByText('Paciente Dos')).toBeInTheDocument();
  });

  it('displays an explicit alert and disables export when loading a new range fails', async () => {
    serviceMocks.listSyncIncidentsPage
      .mockResolvedValueOnce({ items: sampleIncidents, truncated: true })
      .mockRejectedValueOnce(new Error('network-error'));
    const user = userEvent.setup();

    render(<SyncIncidentsView />);

    await waitFor(() => expect(screen.getByText('Paciente Dos')).toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent(/tope de lectura/i);

    await user.click(screen.getByRole('button', { name: /Actualizar/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        /No se pudo cargar el registro documental/i
      )
    );
    expect(screen.getByRole('button', { name: /Exportar Excel/i })).toBeDisabled();
  });

  it('exports Excel masked by default and respects the identifying-data checkbox', async () => {
    serviceMocks.listSyncIncidentsPage.mockResolvedValueOnce({
      items: sampleIncidents,
      truncated: false,
    });
    const user = userEvent.setup();

    render(<SyncIncidentsView />);
    await waitFor(() => expect(screen.getByText('Paciente Dos')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /Exportar Excel/i }));
    await waitFor(() =>
      expect(serviceMocks.generateSyncIncidentsWorkbook).toHaveBeenCalledWith(sampleIncidents, {
        includeIdentifyingData: false,
      })
    );
    expect(serviceMocks.downloadBlob).toHaveBeenCalledTimes(1);

    await user.click(screen.getByLabelText(/Incluir nombre y RUT al exportar/i));
    await user.click(screen.getByRole('button', { name: /Exportar Excel/i }));
    await waitFor(() =>
      expect(serviceMocks.generateSyncIncidentsWorkbook).toHaveBeenLastCalledWith(sampleIncidents, {
        includeIdentifyingData: true,
      })
    );
  });

  it('toggles the invalid clinical episodes panel right next to sync incidents', async () => {
    serviceMocks.listSyncIncidentsPage.mockResolvedValueOnce({
      items: sampleIncidents,
      truncated: false,
    });
    const user = userEvent.setup();

    render(<SyncIncidentsView />);
    await waitFor(() => expect(screen.getByText('Paciente Dos')).toBeInTheDocument());

    expect(screen.queryByTestId('invalid-clinical-episodes-panel')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pacientes no válidos' }));
    expect(await screen.findByTestId('invalid-clinical-episodes-panel')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Ocultar no válidos' }));
    expect(screen.queryByTestId('invalid-clinical-episodes-panel')).not.toBeInTheDocument();
  });
});
