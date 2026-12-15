import { DocRow } from '@/features/census/components/global-search/DocRow';
// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EpisodeBlockCard } from '@/features/census/components/global-search/EpisodeBlockCard';
import type { GroupedEpisode } from '@/features/census/components/global-search/globalSearchContracts';

const closedEpisode: GroupedEpisode = {
  id: 'episode-1',
  admission: {
    id: 'ing-1',
    type: 'Ingreso',
    date: '2026-04-12',
    diagnosis: 'S/D',
    bedName: 'H2C2',
  },
  discharge: {
    id: 'eg-1',
    type: 'Egreso',
    date: '2026-04-24',
    diagnosis: 'S/D',
    bedName: 'H2C2',
  },
  diagnosis: 'S/D',
  bedName: 'H2C2',
  daysOfStay: 12,
};

describe('EpisodeBlockCard', () => {
  it('keeps placeholder-only episodes compact without rendering S/D noise', () => {
    render(
      <EpisodeBlockCard
        episode={closedEpisode}
        rut="10.000.109-8"
        episodeDocuments={{}}
        onLoadDocuments={vi.fn()}
        onDownloadPdf={vi.fn()}
        onNavigateToDate={vi.fn()}
      />
    );

    expect(screen.getByText('12-04-2026')).toBeInTheDocument();
    expect(screen.getByText('24-04-2026')).toBeInTheDocument();
    expect(screen.getByText('H2C2')).toBeInTheDocument();
    expect(screen.queryByText('S/D')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Documentos clinicos/i })).toBeInTheDocument();
  });

  it('says the documents could not be loaded and lets the person retry', () => {
    const onLoadDocuments = vi.fn();
    const episodeKey = '10.000.109-8__2026-04-12';
    render(
      <EpisodeBlockCard
        episode={closedEpisode}
        rut="10.000.109-8"
        episodeDocuments={{
          [episodeKey]: { episodeKey, docs: [], isLoading: false, loadFailed: true },
        }}
        onLoadDocuments={onLoadDocuments}
        onDownloadPdf={vi.fn()}
        onNavigateToDate={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Documentos clinicos/i }));
    expect(screen.getByText(/No se pudieron cargar los documentos/i)).toBeInTheDocument();
    expect(screen.queryByText(/Sin documentos clinicos/i)).not.toBeInTheDocument();

    onLoadDocuments.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onLoadDocuments).toHaveBeenCalledWith(episodeKey);

    onLoadDocuments.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Documentos clinicos/i }));
    expect(onLoadDocuments).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Documentos clinicos/i }));
    expect(onLoadDocuments).toHaveBeenCalledWith(episodeKey);
  });

  it('opens the clinical document viewer from a listed document row', () => {
    const onOpenClinicalDocument = vi.fn();
    const doc = {
      id: 'doc-1',
      episodeKey: '10.000.109-8__2026-04-12',
      documentType: 'epicrisis_traslado',
      status: 'draft',
      createdAt: '2026-04-22T10:00:00.000Z',
      createdBy: 'Degaro',
      updatedAt: '2026-04-22T10:30:00.000Z',
    };

    render(
      <EpisodeBlockCard
        episode={closedEpisode}
        rut="10.000.109-8"
        episodeDocuments={{
          '10.000.109-8__2026-04-12': {
            episodeKey: '10.000.109-8__2026-04-12',
            docs: [doc],
            isLoading: false,
          },
        }}
        onLoadDocuments={vi.fn()}
        onDownloadPdf={vi.fn()}
        onOpenClinicalDocument={onOpenClinicalDocument}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Documentos clinicos/i }));
    fireEvent.click(screen.getByRole('button', { name: /Epicrisis de traslado/i }));

    expect(onOpenClinicalDocument).toHaveBeenCalledWith(doc);
  });

  it('re-fetches documents when canonical clinicalEpisodeId arrives after an empty legacy read', () => {
    const onLoadDocuments = vi.fn();
    const episodeKey = 'C6XXXVHG5__2026-12-06';
    const passportEpisode: GroupedEpisode = {
      ...closedEpisode,
      id: 'ep-passport',
      admission: { ...closedEpisode.admission, date: '2026-12-06' },
      discharge: null,
    };

    const { rerender } = render(
      <EpisodeBlockCard
        episode={passportEpisode}
        rut="C6XXXVHG5"
        episodeDocuments={{
          [episodeKey]: {
            episodeKey,
            docs: [],
            isLoading: false,
          },
        }}
        onLoadDocuments={onLoadDocuments}
        onDownloadPdf={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Documentos clinicos/i }));
    expect(onLoadDocuments).not.toHaveBeenCalled();

    rerender(
      <EpisodeBlockCard
        episode={{ ...passportEpisode, clinicalEpisodeId: 'ep-rayen-991' }}
        rut="C6XXXVHG5"
        episodeDocuments={{
          [episodeKey]: {
            episodeKey,
            docs: [],
            isLoading: false,
          },
        }}
        onLoadDocuments={onLoadDocuments}
        onDownloadPdf={vi.fn()}
      />
    );

    expect(onLoadDocuments).toHaveBeenCalledWith(episodeKey, 'ep-rayen-991');
  });

  it('offers direct census navigation and no active status or ambiguous document action for an older stay', () => {
    const navigate = vi.fn();
    render(
      <EpisodeBlockCard
        episode={{
          ...closedEpisode,
          sharedAdmissionDate: true,
          lastSeenDate: '2026-04-13',
          discharge: null,
          daysOfStay: null,
        }}
        rut="1-9"
        lastSeenDate="2026-04-22"
        episodeDocuments={{}}
        onLoadDocuments={vi.fn()}
        onDownloadPdf={vi.fn()}
        onNavigateToDate={navigate}
      />
    );
    expect(screen.queryByText('Hospitalizado')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(/Último registro 13-04-2026/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Documentos/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ir al censo/i }));
    expect(navigate).toHaveBeenCalledWith('2026-04-13');
  });

  it('keeps a direct retry next to a document when its PDF fails', async () => {
    const download = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined);
    render(
      <DocRow
        doc={{
          id: 'doc',
          episodeKey: 'ep_A',
          documentType: 'epicrisis',
          status: 'draft',
          createdAt: '',
          createdBy: '',
          updatedAt: '',
        }}
        onDownloadPdf={download}
      />
    );
    fireEvent.click(screen.getByTitle('Ver PDF'));
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar PDF' }));
    await waitFor(() => expect(screen.getByTitle('Ver PDF')).toBeEnabled());
    expect(download).toHaveBeenCalledTimes(2);
  });
});
