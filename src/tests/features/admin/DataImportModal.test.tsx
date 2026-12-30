// @vitest-environment jsdom
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const importRecordsFromBackup = vi.hoisted(() => vi.fn());

vi.mock('@/components/shared/BaseModal', () => ({
  BaseModal: ({
    isOpen,
    title,
    children,
  }: {
    isOpen: boolean;
    title: string;
    children: React.ReactNode;
  }) =>
    isOpen ? (
      <section role="dialog" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </section>
    ) : null,
}));

vi.mock('@/features/admin/services/dataMaintenanceService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/admin/services/dataMaintenanceService')>();
  return {
    ...actual,
    importRecordsFromBackup,
  };
});

import { DataImportModal } from '@/features/admin/components/internal/DataImportModal';

const validBackupJson = JSON.stringify({
  version: '1.0',
  exportDate: '2026-12-30T10:00:00.000Z',
  year: 2026,
  month: 12,
  recordCount: 2,
  records: [{ date: '2026-12-29' }, { date: '2026-12-30' }],
});

const uploadValidBackup = async (container: HTMLElement) => {
  const input = container.querySelector('#backup-upload') as HTMLInputElement;
  const file = new File([validBackupJson], 'respaldo-dic.json', { type: 'application/json' });
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole('button', { name: 'Iniciar importación' });
};

describe('DataImportModal outcome presentation', () => {
  beforeEach(() => {
    importRecordsFromBackup.mockReset();
  });

  it('shows success state and invokes onSuccess on a clean import', async () => {
    const onSuccess = vi.fn();
    importRecordsFromBackup.mockResolvedValueOnce({
      success: 2,
      failed: 0,
      repaired: 0,
      outcome: 'clean',
    });

    const { container } = render(
      <DataImportModal isOpen onClose={vi.fn()} onSuccess={onSuccess} />
    );
    await uploadValidBackup(container);
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar importación' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Importación completada');
    expect(status).toHaveTextContent('Se han restaurado 2 registros correctamente.');
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('shows partial warning state when some records failed or clinical derived data is incomplete', async () => {
    const onSuccess = vi.fn();
    importRecordsFromBackup.mockResolvedValueOnce({
      success: 1,
      failed: 1,
      repaired: 0,
      outcome: 'partial',
      clinicalDerivedIncompleteDates: ['2026-12-29'],
    });

    const { container } = render(
      <DataImportModal isOpen onClose={vi.fn()} onSuccess={onSuccess} />
    );
    await uploadValidBackup(container);
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar importación' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Importación parcial');
    expect(status).toHaveTextContent('1 fallaron');
    expect(status).not.toHaveTextContent('Importación completada');
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('shows blocked alert state and does NOT invoke onSuccess when zero records are restored', async () => {
    const onSuccess = vi.fn();
    importRecordsFromBackup.mockResolvedValueOnce({
      success: 0,
      failed: 2,
      repaired: 0,
      outcome: 'blocked',
    });

    const { container } = render(
      <DataImportModal isOpen onClose={vi.fn()} onSuccess={onSuccess} />
    );
    await uploadValidBackup(container);
    fireEvent.click(screen.getByRole('button', { name: 'Iniciar importación' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Importación bloqueada');
    expect(alert).toHaveTextContent('No fue posible restaurar registros desde el respaldo.');
    expect(screen.getByRole('button', { name: 'Intentar de nuevo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeInTheDocument();
    await waitFor(() => expect(onSuccess).not.toHaveBeenCalled());
  });
});
