// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import type { AuthContextType } from '@/context/AuthContext';
import * as documentsService from '@/features/clinical-library/services/libraryDocumentsService';
import { PatientCnafDialog } from '@/features/clinical-library/PatientCnafDialog';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import {
  CLINICAL_LIBRARY_ENTRY_IDS,
  CLINICAL_SCORE_IDS,
  type ClinicalLibraryVisibilitySnapshot,
} from '@/features/clinical-library/domain/libraryVisibility';
import { resetLibraryFavoritesRegistryForTests } from '@/features/clinical-library/hooks/useLibraryFavorites';
import { ClinicalLibraryVisibilityConflictError } from '@/features/clinical-library/services/libraryVisibilityService';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
const createAuth = (role: AuthContextType['role'], uid = `uid-${role}`) =>
  createTestAuthValue({
    currentUser: { uid, email: `${role}@example.test`, displayName: String(role) },
    role,
    isAuthenticated: true,
  });
let auth = createAuth('admin');
const render = createAuthRender(() => auth);

const serviceMocks = vi.hoisted(() => {
  let subscriberNext:
    ((snapshot: ClinicalLibraryVisibilitySnapshot, meta: { fromCache: boolean }) => void) | null =
    null;
  const subscribe = vi.fn(
    (
      _hospitalId: string,
      _actor: unknown,
      onNext: (snapshot: ClinicalLibraryVisibilitySnapshot, meta: { fromCache: boolean }) => void
    ) => {
      subscriberNext = onNext;
      return vi.fn();
    }
  );
  const save = vi.fn();
  return {
    subscribe,
    save,
    readCache: vi.fn<
      () => { hasValue: false } | { hasValue: true; snapshot: ClinicalLibraryVisibilitySnapshot }
    >(() => ({ hasValue: false })),
    emit: (snapshot: ClinicalLibraryVisibilitySnapshot, fromCache = false) => {
      subscriberNext?.(snapshot, { fromCache });
    },
    reset: () => {
      subscriberNext = null;
      subscribe.mockClear();
      save.mockReset();
    },
  };
});

vi.mock('@/features/clinical-library/services/libraryVisibilityService', async importOriginal => {
  const actual =
    await importOriginal<
      typeof import('@/features/clinical-library/services/libraryVisibilityService')
    >();
  return {
    ...actual,
    subscribeClinicalLibraryVisibility: serviceMocks.subscribe,
    readCachedClinicalLibraryVisibility: serviceMocks.readCache,
    saveClinicalLibraryVisibility: serviceMocks.save,
  };
});

let publishDocuments: Parameters<typeof documentsService.subscribeDocuments>[2];
const renderWithRole = (ui: React.ReactElement, role: AuthContextType['role'], uid?: string) => {
  auth = createAuth(role, uid);
  return render(ui);
};

describe('Admin visibility settings UI and personal favorites', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetLibraryFavoritesRegistryForTests();
    serviceMocks.reset();
    vi.spyOn(documentsService, 'subscribeDocuments').mockImplementation(
      (_hospital, _actor, publish) => {
        publishDocuments = publish;
        publish({ revision: 0, items: [] }, true);
        return vi.fn();
      }
    );
    serviceMocks.readCache.mockReturnValue({ hasValue: false });
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the visibility settings button ONLY for admin (both Documentos and UCI)', () => {
    for (const nonAdmin of ['nurse_hospital', 'doctor_urgency', 'viewer'] as const) {
      const view = renderWithRole(
        <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />,
        nonAdmin
      );
      expect(
        screen.queryByTestId('clinical-library-visibility-settings-trigger')
      ).not.toBeInTheDocument();
      view.unmount();
    }

    const docsView = renderWithRole(
      <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />,
      'admin'
    );
    expect(screen.getByTestId('clinical-library-visibility-settings-trigger')).toBeInTheDocument();
    docsView.unmount();

    renderWithRole(<ClinicalLibraryDrawer mode="icu" onClose={vi.fn()} />, 'admin');
    expect(screen.getByTestId('clinical-library-visibility-settings-trigger')).toBeInTheDocument();
  });

  it('keeps a retired sheet out of the patient workspace when reopening offline', () => {
    const cache = documentsService.documentCache('hanga_roa');
    cache.set({
      revision: 2,
      items: [
        { id: 'registro-cnaf', removed: true },
        { id: 'solicitud-imagenologia', title: 'Radiología' },
      ],
    });
    vi.mocked(documentsService.subscribeDocuments).mockImplementation(() => undefined);
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    const view = renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'nurse_hospital');
    expect(screen.getByRole('button', { name: 'Completar Radiología' })).toBeInTheDocument();
    expect(screen.queryByTestId('library-document-registro-cnaf')).not.toBeInTheDocument();
    view.unmount();
    renderWithRole(
      <PatientCnafDialog patient={{}} date="2026-12-31" onClose={vi.fn()} />,
      'nurse_hospital'
    );
    expect(screen.queryByTitle('Vista previa de CNAF')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('CNAF');
  });

  it('shares a renamed title, keeps the original search term and requires confirmation to delete', async () => {
    const id = 'solicitud-imagenologia';
    const title = 'Radiología';
    const save = vi
      .spyOn(documentsService, 'saveDocument')
      .mockResolvedValueOnce({ revision: 1, items: [{ id, title }] })
      .mockResolvedValueOnce({ revision: 2, items: [{ id, removed: true }] });
    renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'admin');
    act(() => serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] }));
    const button = (name: string) => screen.getByRole('button', { name });
    const edit = () =>
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Editar documento',
          description: title,
        })
      );
    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    fireEvent.click(
      screen.getByRole('button', { name: 'Editar documento', description: /imagenología/i })
    );
    fireEvent.change(screen.getByLabelText('Título para todo el hospital'), {
      target: { value: title },
    });
    await act(async () => fireEvent.click(button('Guardar documento')));
    fireEvent.click(button('Volver al listado'));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'imagenologia' } });
    expect(button('Completar Radiología')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    edit();
    fireEvent.click(button('Eliminar…'));
    fireEvent.click(button('Cancelar'));
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Eliminar…'));
    await act(async () => fireEvent.click(button('Eliminar definitivamente')));
    expect(save).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ role: 'admin' }),
      1,
      { operation: 'delete', id }
    );
    fireEvent.click(button('Volver al listado'));
    expect(screen.queryByTestId('library-document-' + id)).not.toBeInTheDocument();
  });

  it('adds a template in the selected category and preserves the title after a failed upload', async () => {
    const item = {
      id: 'upload-' + 'b'.repeat(32),
      title: 'Planilla nueva',
      group: 'monitoring',
      format: 'pdf',
      size: 100,
      hidden: false,
    } as const;
    const save = vi
      .spyOn(documentsService, 'saveDocument')
      .mockRejectedValueOnce(new Error('Error de conexión'))
      .mockResolvedValueOnce({ revision: 1, items: [item] });
    renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'admin');
    act(() => serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] }));
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    click('Nuevo documento');
    const file = new File(['test'], 'planilla.pdf');
    fireEvent.change(screen.getByLabelText(/Plantilla sin datos/), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Título para todo el hospital'), {
      target: { value: item.title },
    });
    fireEvent.change(screen.getByLabelText('Categoría'), { target: { value: item.group } });
    await act(async () =>
      fireEvent.submit(screen.getByRole('button', { name: 'Agregar documento' }).closest('form')!)
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Error de conexión');
    expect(screen.getByLabelText('Título para todo el hospital')).toHaveValue(item.title);
    await act(async () =>
      fireEvent.submit(screen.getByRole('button', { name: 'Agregar documento' }).closest('form')!)
    );
    expect(save).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ role: 'admin' }),
      0,
      { operation: 'add', file, title: item.title, group: item.group }
    );
    click('Volver al listado');
    click('Cuidados');
    expect(screen.getByRole('button', { name: 'Imprimir Planilla nueva' })).toBeInTheDocument();
  });

  it('protects a selected file and title when Escape is pressed in the editor', () => {
    renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'admin');
    act(() => serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] }));
    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo documento' }));
    const file = new File(['test'], 'planilla.pdf');
    fireEvent.change(screen.getByLabelText(/Plantilla sin datos/), { target: { files: [file] } });
    const title = screen.getByLabelText('Título para todo el hospital');
    const confirm = vi
      .spyOn(defaultBrowserWindowRuntime, 'confirm')
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(title).toHaveValue('planilla');
    fireEvent.keyDown(title, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Nuevo documento' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Título para todo el hospital')).not.toBeInTheDocument();
  });

  it('opens a PDF viewer before the asynchronous read when inline printing is unavailable', async () => {
    const viewer = {
      opener: window,
      document: { title: '' },
      location: { replace: vi.fn() },
      close: vi.fn(),
    };
    const open = vi
      .spyOn(defaultBrowserWindowRuntime, 'open')
      .mockReturnValue(viewer as unknown as Window);
    const read = vi.spyOn(documentsService, 'readUploadedDocument').mockResolvedValue(new Blob());
    const original = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');
    Object.defineProperty(navigator, 'pdfViewerEnabled', { value: false, configurable: true });
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:test');
    try {
      renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'nurse_hospital');
      act(() =>
        publishDocuments(
          {
            revision: 1,
            items: [
              {
                id: 'upload-' + 'a'.repeat(32),
                title: 'Planilla',
                group: 'exams',
                format: 'pdf',
                size: 500,
                hidden: false,
              },
            ],
          },
          true
        )
      );
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'Imprimir Planilla' }))
      );
      expect(open).toHaveBeenCalledBefore(read);
      expect(viewer.opener).toBeNull();
      expect(viewer.location.replace).toHaveBeenCalledWith('blob:test');
      open.mockReturnValueOnce(null);
      await act(async () =>
        fireEvent.click(screen.getByRole('button', { name: 'Imprimir Planilla' }))
      );
      expect(screen.getByText(/Permite las ventanas emergentes/)).toBeInTheDocument();
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Object.defineProperty(navigator, 'pdfViewerEnabled', original);
      else Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
      URL.createObjectURL = originalCreate;
    }
  });

  it('applies a shared upload and later hiding to a reader with personal favorites', () => {
    renderWithRole(<ClinicalLibraryDrawer onClose={vi.fn()} />, 'nurse_hospital');
    const item = {
      id: 'upload-' + 'a'.repeat(32),
      title: 'Informe de traslado',
      format: 'docx',
      group: 'transfers',
      size: 500,
      hidden: false,
    } as const;
    act(() => publishDocuments({ revision: 1, items: [item] }, true));
    fireEvent.click(screen.getByRole('button', { name: 'Traslados' }));
    expect(
      screen.getByRole('button', { name: 'Descargar Informe de traslado' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('library-favorite-' + item.id));
    fireEvent.click(screen.getByRole('button', { name: /^Favoritos/ }));
    expect(screen.getByTestId('library-document-' + item.id)).toBeInTheDocument();
    act(() => publishDocuments({ revision: 2, items: [{ ...item, hidden: true }] }, true));
    expect(screen.queryByTestId('library-document-' + item.id)).not.toBeInTheDocument();
    act(() =>
      publishDocuments({ revision: 3, items: [{ ...item, title: 'Traslado actualizado' }] }, true)
    );
    expect(screen.getByText('Traslado actualizado')).toBeInTheDocument();
  });

  it('lists all 24 catalog entries and 9 scores, and commits one transactional save with baseRevision', async () => {
    serviceMocks.save.mockResolvedValue({
      revision: 2,
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['cam-icu'],
    });

    renderWithRole(<ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />, 'admin');
    act(() => {
      serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] });
    });

    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    const panel = screen.getByTestId('clinical-library-visibility-settings');
    const checkboxes = within(panel).getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(CLINICAL_LIBRARY_ENTRY_IDS.length + CLINICAL_SCORE_IDS.length);
    expect(checkboxes).toHaveLength(33);

    // Uncheck a document, an ICU tool and a score.
    fireEvent.click(within(panel).getByLabelText(/MEDIF/));
    fireEvent.click(within(panel).getByLabelText(/Dilución y velocidad de infusión/));
    fireEvent.click(within(panel).getByLabelText('CAM-ICU'));

    expect(within(panel).getByText('3 elementos ocultos')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Guardar' }));
    });

    await vi.waitFor(() => {
      expect(serviceMocks.save).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ role: 'admin' }),
        {
          hiddenEntryIds: ['medif-latam', 'infusion'],
          hiddenScoreIds: ['cam-icu'],
        },
        1
      );
      expect(screen.queryByTestId('clinical-library-visibility-settings')).not.toBeInTheDocument();
    });
  });

  it('preserves admin checkbox selections on concurrent revision conflict, surfaces retry errors, and allows overwriting', async () => {
    serviceMocks.save
      .mockRejectedValueOnce(new ClinicalLibraryVisibilityConflictError())
      .mockRejectedValueOnce(new Error('Permiso denegado al guardar'))
      .mockResolvedValueOnce({
        revision: 3,
        hiddenEntryIds: ['medif-latam'],
        hiddenScoreIds: [],
      });

    renderWithRole(<ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />, 'admin');
    act(() => {
      serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] });
    });

    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    const panel = screen.getByTestId('clinical-library-visibility-settings');

    // Admin A unchecks MEDIF and attempts to save, triggering a conflict before remote snapshot arrives.
    fireEvent.click(within(panel).getByLabelText(/MEDIF/));
    await act(async () => {
      fireEvent.click(within(panel).getByRole('button', { name: 'Guardar' }));
    });
    expect(screen.getByTestId('visibility-settings-conflict')).toBeInTheDocument();

    // Remote snapshot with revision 2 arrives while Admin A's MEDIF uncheck stays preserved.
    act(() => {
      serviceMocks.emit({ revision: 2, hiddenEntryIds: [], hiddenScoreIds: ['sas'] });
    });
    expect(within(panel).getByLabelText(/MEDIF/)).not.toBeChecked();
    expect(within(panel).getByRole('button', { name: 'Guardar' })).toBeDisabled();

    // First overwrite retry fails with a non-conflict error: that error MUST remain visible!
    await act(async () => {
      fireEvent.click(
        within(panel).getByRole('button', { name: 'Guardar mi selección igualmente' })
      );
    });
    expect(screen.getByTestId('visibility-settings-error')).toHaveTextContent(
      'Permiso denegado al guardar'
    );
    expect(within(panel).getByLabelText(/MEDIF/)).not.toBeChecked();

    // Second overwrite retry succeeds using revision 2 and returns to the main list.
    await act(async () => {
      fireEvent.click(
        within(panel).getByRole('button', { name: 'Guardar mi selección igualmente' })
      );
    });
    await vi.waitFor(() => {
      expect(serviceMocks.save).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining({ role: 'admin' }),
        { hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] },
        2
      );
      expect(screen.queryByTestId('clinical-library-visibility-settings')).not.toBeInTheDocument();
    });
  });

  it('disables editing when offline and keeps personal favorites isolated per UID and compatible with admin hiding', () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    const offlineView = renderWithRole(
      <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />,
      'admin',
      'admin-offline'
    );
    fireEvent.click(screen.getByTestId('clinical-library-visibility-settings-trigger'));
    const panel = screen.getByTestId('clinical-library-visibility-settings');
    expect(within(panel).getByText(/solo puede modificarse con internet/i)).toBeInTheDocument();
    expect(within(panel).getByLabelText(/MEDIF/)).toBeDisabled();
    expect(within(panel).getByRole('button', { name: 'Guardar' })).toBeDisabled();
    offlineView.unmount();

    // Online user A stars MEDIF.
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    const userA = renderWithRole(
      <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />,
      'nurse_hospital',
      'user-a'
    );
    act(() => {
      serviceMocks.emit({ revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] });
    });
    fireEvent.click(screen.getByTestId('library-favorite-medif-latam'));
    expect(screen.getByRole('heading', { name: 'Favoritos' })).toBeInTheDocument();
    expect(screen.getAllByTestId('library-document-medif-latam')).toHaveLength(1);

    // Admin hides MEDIF: disappears even from Favoritos.
    act(() => {
      serviceMocks.emit({ revision: 2, hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] });
    });
    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Favoritos' })).not.toBeInTheDocument();

    // Admin re-enables MEDIF: user A's personal star preference returns automatically.
    act(() => {
      serviceMocks.emit({ revision: 3, hiddenEntryIds: [], hiddenScoreIds: [] });
    });
    expect(screen.getByRole('heading', { name: 'Favoritos' })).toBeInTheDocument();
    expect(screen.getByTestId('library-favorite-medif-latam')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    userA.unmount();

    // User B does NOT inherit User A's personal favorites.
    renderWithRole(
      <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />,
      'nurse_hospital',
      'user-b'
    );
    expect(screen.queryByRole('heading', { name: 'Favoritos' })).not.toBeInTheDocument();
    expect(screen.getByTestId('library-favorite-medif-latam')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });
});
