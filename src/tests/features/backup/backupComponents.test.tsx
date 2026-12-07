// @vitest-environment jsdom
/**
 * Backup Components Tests
 *
 * Tests for the backup feature UI components: BackupFilesToolbar,
 * BackupFilesContent and the BackupDriveItems primitives.
 * Also tests the backupPresentation utility functions and the
 * formatFileSize utility from backupArtifacts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';

import { BackupFilesToolbar } from '@/features/backup/components/internal/BackupFilesToolbar';
import { BackupFilesContent } from '@/features/backup/components/internal/BackupFilesContent';
import { BackupFilesPreview } from '@/features/backup/components/internal/BackupFilesPreview';
import { FolderCard, Breadcrumbs } from '@/features/backup/components/internal/BackupDriveItems';
import { formatFileSize, type BaseStoredFile, type StoredPdfFile } from '@/types/backupArtifacts';
import type { BackupItem } from '@/shared/contracts/backupFileBrowser';
import { formatBackupShiftLabel } from '@/shared/backup/backupPresentation';
import { SHIFT_TYPE_CONFIG } from '@/types/backup';
import { readBackupDownloadUrl } from '@/services/backup/backupStorageRuntimeSupport';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';

vi.mock('@/services/backup/backupStorageRuntimeSupport', () => ({
  readBackupDownloadUrl: vi.fn(),
}));

// ─── Utility: formatFileSize ────────────────────────────────────────

describe('formatFileSize', () => {
  it('returns "0 B" for 0 bytes', () => {
    expect(formatFileSize(0)).toBe('0 B');
  });

  it('formats bytes correctly', () => {
    expect(formatFileSize(500)).toBe('500 B');
  });

  it('formats kilobytes correctly', () => {
    expect(formatFileSize(1024)).toBe('1 KB');
    expect(formatFileSize(2048)).toBe('2 KB');
  });

  it('formats megabytes correctly', () => {
    expect(formatFileSize(1048576)).toBe('1 MB');
  });
});

// ─── Utility: backupPresentation ────────────────────────────────────

describe('backupPresentation utilities', () => {
  describe('formatBackupShiftLabel', () => {
    it('returns "Turno Largo" for day shift', () => {
      expect(formatBackupShiftLabel('day')).toBe('Turno Largo');
    });

    it('returns "Turno Noche" for night shift', () => {
      expect(formatBackupShiftLabel('night')).toBe('Turno Noche');
    });
  });
});

// ─── Constants ──────────────────────────────────────────────────────

describe('backup shift constants', () => {
  it('SHIFT_TYPE_CONFIG has entries for day and night', () => {
    expect(SHIFT_TYPE_CONFIG.day.label).toBe('Turno Largo');
    expect(SHIFT_TYPE_CONFIG.night.label).toBe('Turno Noche');
    expect(SHIFT_TYPE_CONFIG.day.shortLabel).toBe('Día');
    expect(SHIFT_TYPE_CONFIG.night.shortLabel).toBe('Noche');
  });
});

// ─── FolderCard ─────────────────────────────────────────────────────

describe('FolderCard', () => {
  it('renders the folder name', () => {
    render(<FolderCard name="2026" onClick={vi.fn()} />);
    expect(screen.getByText('2026')).toBeInTheDocument();
  });

  it('calls onClick when clicked', () => {
    const onClick = vi.fn();
    render(<FolderCard name="Enero" onClick={onClick} />);
    fireEvent.click(screen.getByText('Enero'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('displays item count when provided', () => {
    render(<FolderCard name="Marzo" onClick={vi.fn()} itemCount={12} />);
    expect(screen.getByText('12 elementos')).toBeInTheDocument();
  });

  it('does not display item count when not provided', () => {
    render(<FolderCard name="Abril" onClick={vi.fn()} />);
    expect(screen.queryByText(/elementos/)).not.toBeInTheDocument();
  });
});

// ─── Breadcrumbs ────────────────────────────────────────────────────

describe('Breadcrumbs', () => {
  it('renders "Inicio" (root) link', () => {
    render(<Breadcrumbs path={[]} onNavigate={vi.fn()} />);
    expect(screen.getByText('Inicio')).toBeInTheDocument();
  });

  it('renders each path segment', () => {
    render(<Breadcrumbs path={['2026', 'Marzo']} onNavigate={vi.fn()} />);
    expect(screen.getByText('Inicio')).toBeInTheDocument();
    expect(screen.getByText('2026')).toBeInTheDocument();
    expect(screen.getByText('Marzo')).toBeInTheDocument();
  });

  it('calls onNavigate(-1) when Inicio is clicked', () => {
    const onNavigate = vi.fn();
    render(<Breadcrumbs path={['2026']} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText('Inicio'));
    expect(onNavigate).toHaveBeenCalledWith(-1);
  });

  it('calls onNavigate with the correct index for path segments', () => {
    const onNavigate = vi.fn();
    render(<Breadcrumbs path={['2026', 'Marzo']} onNavigate={onNavigate} />);
    fireEvent.click(screen.getByText('2026'));
    expect(onNavigate).toHaveBeenCalledWith(0);
    fireEvent.click(screen.getByText('Marzo'));
    expect(onNavigate).toHaveBeenCalledWith(1);
  });
});

// ─── BackupFilesToolbar ─────────────────────────────────────────────

describe('BackupFilesToolbar', () => {
  const defaultToolbarProps = {
    selectedBackupType: 'handoff' as const,
    path: [] as string[],
    viewMode: 'grid' as const,
    setViewMode: vi.fn(),
    searchQuery: '',
    setSearchQuery: vi.fn(),
    isLoading: false,
    isRefetching: false,
    canRunMagicBackfill: true,
    isMagicBackfilling: false,
    magicLabel: 'Respaldar faltantes (dia+noche)',
    onChangeBackupType: vi.fn(),
    onBreadcrumbNavigate: vi.fn(),
    onMagicBackfill: vi.fn(),
    onRefresh: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders all three backup type tabs', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    expect(screen.getByText('Entregas')).toBeInTheDocument();
    expect(screen.getByText('Censo')).toBeInTheDocument();
    expect(screen.getByText('CUDYR')).toBeInTheDocument();
  });

  it('calls onChangeBackupType when a tab is clicked', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    fireEvent.click(screen.getByText('Censo'));
    expect(defaultToolbarProps.onChangeBackupType).toHaveBeenCalledWith('census');
  });

  it('renders the search input', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    expect(screen.getByPlaceholderText('Buscar en esta carpeta...')).toBeInTheDocument();
  });

  it('calls setSearchQuery when typing in the search input', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    const input = screen.getByPlaceholderText('Buscar en esta carpeta...');
    fireEvent.change(input, { target: { value: 'test' } });
    expect(defaultToolbarProps.setSearchQuery).toHaveBeenCalledWith('test');
  });

  it('renders grid and list view mode toggle buttons', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    expect(screen.getByLabelText('Vista cuadrícula')).toBeInTheDocument();
    expect(screen.getByLabelText('Vista lista')).toBeInTheDocument();
  });

  it('calls setViewMode when toggling view mode', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    fireEvent.click(screen.getByLabelText('Vista lista'));
    expect(defaultToolbarProps.setViewMode).toHaveBeenCalledWith('list');
  });

  it('renders the refresh button', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    expect(screen.getByTitle('Refrescar')).toBeInTheDocument();
  });

  it('calls onRefresh when refresh button is clicked', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    fireEvent.click(screen.getByTitle('Refrescar'));
    expect(defaultToolbarProps.onRefresh).toHaveBeenCalledTimes(1);
  });

  it('calls onMagicBackfill when magic button is clicked', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} />);
    // The magic button has the label text (visible on lg screens)
    const magicButton = screen.getByTitle('Respaldo masivo de fechas faltantes del mes');
    fireEvent.click(magicButton);
    expect(defaultToolbarProps.onMagicBackfill).toHaveBeenCalledTimes(1);
  });

  it('disables magic backfill button when canRunMagicBackfill is false', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} canRunMagicBackfill={false} />);
    const magicButton = screen.getByTitle('Respaldo masivo de fechas faltantes del mes');
    expect(magicButton).toBeDisabled();
  });

  it('disables refresh button when isLoading is true', () => {
    render(<BackupFilesToolbar {...defaultToolbarProps} isLoading />);
    expect(screen.getByTitle('Refrescar')).toBeDisabled();
  });
});

// ─── BackupFilesContent ─────────────────────────────────────────────

describe('BackupFilesContent', () => {
  const yearFolder = (name: string): BackupItem => ({
    type: 'folder',
    data: { name, type: 'year' },
  });

  const handoffFile = (date: string, shiftType: 'day' | 'night'): StoredPdfFile => ({
    name: `Entrega sintética ${date} ${shiftType}.pdf`,
    fullPath: `entregas-enfermeria/2026/03/${date}-${shiftType}.pdf`,
    date,
    createdAt: `${date}T12:00:00.000Z`,
    size: 2048,
    shiftType,
  });

  const renderContent = (
    overrides: Partial<React.ComponentProps<typeof BackupFilesContent>> = {}
  ) => {
    const handlers = {
      onPreviewFile: vi.fn(),
      onOpenFolder: vi.fn(),
      onDownloadFile: vi.fn(),
      onDeleteFile: vi.fn(),
    };
    const items = overrides.items ?? [yearFolder('2026')];
    render(
      <BackupFilesContent
        items={items}
        filteredItems={items}
        path={[]}
        selectedBackupType="handoff"
        viewMode="grid"
        isLoading={false}
        isRefetching={false}
        canDelete={false}
        {...handlers}
        {...overrides}
      />
    );
    return handlers;
  };

  it('shows the search message instead of the listing while the first load runs', () => {
    renderContent({ isLoading: true });

    expect(screen.getByText('Buscando archivos...')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /2026/ })).not.toBeInTheDocument();
  });

  it('keeps the current listing visible while it is being refreshed', () => {
    renderContent({ isLoading: true, isRefetching: true });

    expect(screen.queryByText('Buscando archivos...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2026/ })).toBeInTheDocument();
  });

  it('tells the person that the location has no backups when the listing is empty', () => {
    renderContent({ items: [], filteredItems: [] });

    expect(screen.getByText('No se encontraron respaldos en esta ubicación')).toBeInTheDocument();
  });

  it('distinguishes an unread folder from one with a confirmed empty listing and offers retry', () => {
    const onRetry = vi.fn();
    renderContent({ items: [], filteredItems: [], listingIncomplete: true, onRetry });
    expect(screen.getByRole('alert')).toHaveTextContent(
      /No se pudo comprobar el contenido de esta carpeta/
    );
    expect(
      screen.queryByText('No se encontraron respaldos en esta ubicación')
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows a handoff month as a day and night calendar that opens the chosen shift', () => {
    const nightFile = handoffFile('2026-03-15', 'night');
    const { onPreviewFile } = renderContent({
      path: ['2026', 'Marzo'],
      selectedBackupType: 'handoff',
      items: [{ type: 'file', data: nightFile }],
    });

    expect(screen.getByRole('columnheader', { name: /T\. Largo/ })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /T\. Noche/ })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /Respaldo del día/ })).toBeNull();

    const row = screen.getByRole('row', { name: /15-03-2026/ });
    fireEvent.click(within(row).getByRole('button', { name: 'Ver' }));
    expect(onPreviewFile).toHaveBeenCalledWith(nightFile);
  });

  it('shows a census month as a one-backup-per-day calendar that downloads the chosen day', () => {
    const censusFile: BaseStoredFile = {
      name: 'Censo sintético 2026-03-15.xlsx',
      fullPath: 'censo-diario/2026/03/2026-03-15.xlsx',
      date: '2026-03-15',
      createdAt: '2026-03-15T12:00:00.000Z',
      size: 2048,
    };
    const { onDownloadFile } = renderContent({
      path: ['2026', 'Marzo'],
      selectedBackupType: 'census',
      items: [{ type: 'file', data: censusFile }],
    });

    expect(screen.getByRole('columnheader', { name: /Respaldo del día/ })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: /T\. Noche/ })).toBeNull();

    const row = screen.getByRole('row', { name: /15-03-2026/ });
    expect(within(row).getByText('2 KB')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Descargar' }));
    expect(onDownloadFile).toHaveBeenCalledWith(censusFile);
  });

  it('lists only the folders that match the search and opens the one clicked', () => {
    const matching = yearFolder('2026');
    const { onOpenFolder } = renderContent({
      items: [yearFolder('2025'), matching],
      filteredItems: [matching],
    });

    expect(screen.queryByRole('button', { name: /2025/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /2026/ }));
    expect(onOpenFolder).toHaveBeenCalledWith(matching.data);
  });
});

describe('BackupFilesPreview', () => {
  const file: StoredPdfFile = {
    name: 'Entrega de prueba.pdf',
    fullPath: 'entregas-enfermeria/2026/03/15-03-2026 - Turno Largo.pdf',
    date: '2026-03-15',
    createdAt: '2026-03-15T12:00:00.000Z',
    size: 2048,
    shiftType: 'day',
  };

  it('opens only the selected PDF and reuses its link for the preview download', async () => {
    const url = 'https://example.test/backup.pdf';
    let resolveLink!: (value: string) => void;
    vi.mocked(readBackupDownloadUrl).mockReturnValueOnce(
      new Promise(resolve => (resolveLink = resolve))
    );
    const { wrapper } = createQueryClientTestWrapper();
    const open = vi.spyOn(defaultBrowserWindowRuntime, 'open').mockReturnValue(null);
    try {
      render(
        <BackupFilesPreview previewFile={file} selectedBackupType="handoff" onClose={vi.fn()} />,
        { wrapper }
      );
      expect(screen.getByRole('status')).toHaveTextContent('Abriendo respaldo');
      expect(screen.queryByTitle(file.name)).toBeNull();
      expect(readBackupDownloadUrl).toHaveBeenCalledExactlyOnceWith(
        file.fullPath,
        expect.any(Function)
      );

      await act(async () => resolveLink(url));
      expect(await screen.findByTitle(file.name)).toHaveAttribute('src', `${url}#toolbar=0`);
      fireEvent.click(screen.getByRole('button', { name: 'Descargar' }));
      expect(open).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer');
      expect(readBackupDownloadUrl).toHaveBeenCalledTimes(1);
    } finally {
      open.mockRestore();
      vi.mocked(readBackupDownloadUrl).mockClear();
    }
  });

  it('shows the file access error without attempting to display a preview', async () => {
    vi.mocked(readBackupDownloadUrl).mockRejectedValueOnce(
      new Error('No tienes acceso al archivo de respaldo.')
    );
    const { wrapper } = createQueryClientTestWrapper();
    render(
      <BackupFilesPreview previewFile={file} selectedBackupType="handoff" onClose={vi.fn()} />,
      { wrapper }
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('No tienes acceso al archivo');
    expect(screen.queryByTitle(file.name)).toBeNull();
  });

  it('replaces raw browser/network errors with a clinician-friendly Spanish fallback', async () => {
    vi.mocked(readBackupDownloadUrl).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { wrapper } = createQueryClientTestWrapper();
    render(
      <BackupFilesPreview previewFile={file} selectedBackupType="handoff" onClose={vi.fn()} />,
      { wrapper }
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo abrir el respaldo. Intenta nuevamente.'
    );
  });
});
