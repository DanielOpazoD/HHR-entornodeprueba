// @vitest-environment jsdom
import { getDoc } from 'firebase/firestore';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalPatientSearchModal } from '@/features/census/components/global-search/GlobalPatientSearchModal';
import { PatientDatabaseManager } from '@/features/admin/components/internal/PatientDatabaseManager';

const { getDocs, startAfter } = vi.hoisted(() => ({ getDocs: vi.fn(), startAfter: vi.fn() }));
vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { getDb: () => ({}), ready: Promise.resolve() },
}));
vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  getDoc: vi.fn(async () => ({ exists: () => false })),
  collection: vi.fn(),
  query: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter,
  where: vi.fn(),
  getDocs,
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  writeBatch: vi.fn(),
  arrayUnion: vi.fn(),
}));
vi.mock('@/features/census/components/global-search/usePatientSelection', () => ({
  usePatientSelection: () => ({
    selectedPatient: null,
    episodeDocuments: {},
  }),
}));
const analysisMock = vi.hoisted(() => vi.fn(() => ({})));
vi.mock('@/features/admin/hooks/usePatientAnalysis', () => ({ usePatientAnalysis: analysisMock }));

vi.mock('@/features/admin/components/internal/ConflictPanel', () => ({
  ConflictPanel: () => null,
}));
vi.mock('@/features/admin/components/internal/PatientDetailModal', () => ({
  PatientDetailModal: () => null,
}));

const patient = { rut: '11.111.111-1', fullName: 'ALFA SINTETICA', createdAt: 1, updatedAt: 1 };
const page = { docs: [{ data: () => patient }] };
const failureMessage = 'No se pudo consultar el índice de pacientes.';
const failure = new Error('synthetic unavailable');

beforeEach(() => {
  analysisMock.mockReturnValue({});
  getDocs.mockReset();
  startAfter.mockClear();
});
afterEach(cleanup);

describe('patient index reads at the SDK boundary', () => {
  it('starts with a clean query and no prior results when reopened', async () => {
    getDocs.mockResolvedValue(page);
    const modal = (isOpen: boolean) => (
      <GlobalPatientSearchModal isOpen={isOpen} onClose={vi.fn()} />
    );
    const view = render(modal(true));
    const input = () => screen.getByPlaceholderText('Buscar por nombre, apellido o RUT…');
    fireEvent.change(input(), { target: { value: 'alfa' } });
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
    view.rerender(modal(false));
    view.rerender(modal(true));
    expect(input()).toHaveValue('');
    expect(screen.queryByText(patient.fullName)).not.toBeInTheDocument();
  });

  it('global search shows a failure instead of absence and retries', async () => {
    getDocs.mockRejectedValue(failure);
    render(<GlobalPatientSearchModal isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText('Buscar por nombre, apellido o RUT…'), {
      target: { value: 'alfa' },
    });
    await screen.findByText(failureMessage);
    expect(screen.queryByText(/No se encontraron pacientes/)).not.toBeInTheDocument();
    getDocs.mockResolvedValue(page);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
    expect(screen.queryByText(failureMessage)).not.toBeInTheDocument();
  });

  it('global search retains the displayed patients when the next query fails', async () => {
    getDocs.mockResolvedValue(page);
    render(<GlobalPatientSearchModal isOpen onClose={() => undefined} />);
    const input = screen.getByPlaceholderText('Buscar por nombre, apellido o RUT…');
    fireEvent.change(input, { target: { value: 'alfa' } });
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
    getDocs.mockRejectedValue(failure);
    fireEvent.change(input, { target: { value: 'beta' } });
    await screen.findByText(failureMessage);
    expect(screen.getByText(patient.fullName)).toBeInTheDocument();
  });

  it('global search keeps the confirmed no-matches text', async () => {
    getDocs.mockResolvedValue({ docs: [] });
    render(<GlobalPatientSearchModal isOpen onClose={() => undefined} />);
    fireEvent.change(screen.getByPlaceholderText('Buscar por nombre, apellido o RUT…'), {
      target: { value: 'alfa' },
    });
    await screen.findByText(/No se encontraron pacientes/);
    expect(screen.queryByText(failureMessage)).not.toBeInTheDocument();
  });

  it.each([1, 2])('offers only patients without identity conflicts out of %i', uniquePatients => {
    analysisMock.mockReturnValue({
      analysis: { uniquePatients, totalRecords: 2, conflicts: [{}] },
    });
    getDocs.mockResolvedValue(page);
    render(<PatientDatabaseManager />);
    fireEvent.click(screen.getByRole('button', { name: 'Sincronización' }));
    const button = screen.getByRole('button', {
      name: 'Sincronizar Maestro (' + (uniquePatients - 1) + ')',
    });
    expect(button.hasAttribute('disabled')).toBe(uniquePatients === 1);
    expect(screen.getByText(/Revisa la pestaña Conflictos/)).toBeVisible();
  });

  it('offers another analysis while a stale result cannot be synchronized', async () => {
    const runAnalysis = vi.fn();
    analysisMock.mockReturnValue({
      analysis: { uniquePatients: 1, totalRecords: 2, conflicts: [] },
      isStale: true,
      runAnalysis,
    });
    getDocs.mockResolvedValue(page);
    render(<PatientDatabaseManager />);
    fireEvent.click(screen.getByRole('button', { name: 'Sincronización' }));
    expect(screen.getByRole('alert')).toHaveTextContent('El censo cambió');
    expect(screen.getByRole('button', { name: /Sincronizar Maestro/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Repetir Análisis' }));
    expect(runAnalysis).toHaveBeenCalledOnce();
  });

  it('explorer shows an initial failure instead of suggesting synchronization and retries', async () => {
    getDocs.mockRejectedValue(failure);
    render(<PatientDatabaseManager />);
    await screen.findByText(failureMessage);
    expect(screen.queryByText(/No hay pacientes sincronizados/)).not.toBeInTheDocument();
    getDocs.mockResolvedValue(page);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
  });

  it('explorer preserves patients and pagination cursor on a failed next page', async () => {
    getDocs.mockResolvedValueOnce(page).mockRejectedValue(failure);
    render(<PatientDatabaseManager />);
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cargar más registros' }));
    await screen.findByText(failureMessage);
    expect(screen.getByText(patient.fullName)).toBeInTheDocument();
    getDocs.mockResolvedValue({ docs: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByText(failureMessage)).not.toBeInTheDocument());
    expect(screen.getByText(patient.fullName)).toBeInTheDocument();
    expect(startAfter).toHaveBeenNthCalledWith(1, page.docs[0]);
    expect(startAfter).toHaveBeenNthCalledWith(2, page.docs[0]);
  });

  it('explorer preserves displayed patients on a failed search and retries the query', async () => {
    getDocs.mockResolvedValueOnce(page).mockRejectedValue(failure);
    render(<PatientDatabaseManager />);
    await screen.findByText(
      (_, element) => element?.textContent === patient.fullName && element.children.length <= 1
    );
    fireEvent.change(screen.getByPlaceholderText('Buscar por Nombre o RUT...'), {
      target: { value: 'beta' },
    });
    await screen.findByText(failureMessage);
    expect(screen.getByText(patient.fullName)).toBeInTheDocument();
    getDocs.mockResolvedValue({ docs: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByText(/No se encontraron pacientes/);
    expect(screen.queryByText(/No hay pacientes sincronizados/)).not.toBeInTheDocument();
  });

  it.each(['111111111', 'maria prueba'])('keeps index matches for %s', async value => {
    const entry = { ...patient, fullName: 'María Ejemplo Prueba' };
    getDocs
      .mockResolvedValueOnce({ docs: [] })
      .mockResolvedValue({ docs: [{ data: () => entry }] });
    if (value === '111111111')
      vi.mocked(getDoc).mockResolvedValueOnce({ exists: () => true, data: () => entry } as never);
    render(<PatientDatabaseManager />);
    await screen.findByText(/No hay pacientes sincronizados/);
    fireEvent.change(screen.getByPlaceholderText('Buscar por Nombre o RUT...'), {
      target: { value },
    });
    await screen.findByText(entry.fullName);
  });

  it.each([
    ['success', { successes: 2, errors: 0 }, 'Sincronización completa'],
    ['partial', { successes: 1, errors: 1 }, 'Sincronización parcial'],
    ['failed', { successes: 0, errors: 2 }, 'Sincronización fallida'],
    ['failed', null, 'No se pudo confirmar la sincronización'],
  ] as const)('shows the migration result for %s with %j', async (status, data, label) => {
    analysisMock.mockReturnValue({
      analysis: { uniquePatients: 2, totalRecords: 2, conflicts: [] },
      migrationResult: { status, data },
    });
    getDocs.mockResolvedValue(page);
    render(<PatientDatabaseManager />);
    fireEvent.click(screen.getByRole('button', { name: 'Sincronización' }));
    expect(screen.getByRole(status === 'success' ? 'status' : 'alert')).toHaveTextContent(label);
  });

  it('queries once for a burst and cancels the last search on unmount', async () => {
    getDocs.mockResolvedValueOnce({ docs: [] }).mockResolvedValue(page);
    const view = render(<PatientDatabaseManager />);
    await screen.findByText(/No hay pacientes sincronizados/);
    const input = screen.getByPlaceholderText('Buscar por Nombre o RUT...');
    for (const value of ['alf', 'alfa', 'alfa s', 'alfa si'])
      fireEvent.change(input, { target: { value } });
    await screen.findByText(patient.fullName);
    expect(getDocs).toHaveBeenCalledTimes(2);
    fireEvent.change(input, { target: { value: 'otro' } });
    view.unmount();
    expect(getDocs).toHaveBeenCalledTimes(2);
  });

  it('explorer keeps its confirmed empty text', async () => {
    getDocs.mockResolvedValue({ docs: [] });
    render(<PatientDatabaseManager />);
    expect(screen.getByRole('button', { name: 'Conflictos' })).toBeDisabled();
    await screen.findByText(/No hay pacientes sincronizados/);
    expect(screen.queryByText(failureMessage)).not.toBeInTheDocument();
  });
});
