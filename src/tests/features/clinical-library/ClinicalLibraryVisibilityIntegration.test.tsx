// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextType } from '@/context/AuthContext';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import { ScoresTool } from '@/features/clinical-library/components/tools/ScoresTool';
import { ClinicalFormEditor } from '@/features/clinical-library/components/tools/forms/ClinicalFormEditor';
import { exportClinicalFormDraft } from '@/features/clinical-library/domain/forms/clinicalFormDraft';
import {
  CLINICAL_SCORE_IDS,
  type ClinicalLibraryVisibilitySnapshot,
} from '@/features/clinical-library/domain/libraryVisibility';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const serviceMocks = vi.hoisted(() => {
  let subscriberNext:
    ((snapshot: ClinicalLibraryVisibilitySnapshot, meta: { fromCache: boolean }) => void) | null =
    null;
  let subscriberError: ((error: unknown) => void) | null = null;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(
    (
      _hospitalId: string,
      _actor: unknown,
      onNext: (snapshot: ClinicalLibraryVisibilitySnapshot, meta: { fromCache: boolean }) => void,
      onError: (error: unknown) => void
    ) => {
      subscriberNext = onNext;
      subscriberError = onError;
      return unsubscribe;
    }
  );
  return {
    subscribe,
    unsubscribe,
    readCache: vi.fn<
      () => { hasValue: false } | { hasValue: true; snapshot: ClinicalLibraryVisibilitySnapshot }
    >(() => ({ hasValue: false })),
    save: vi.fn(),
    emit: (snapshot: ClinicalLibraryVisibilitySnapshot, fromCache = false) => {
      subscriberNext?.(snapshot, { fromCache });
    },
    emitError: (error: unknown) => {
      subscriberError?.(error);
    },
    reset: () => {
      subscriberNext = null;
      subscriberError = null;
      unsubscribe.mockClear();
      subscribe.mockClear();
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

const authValue = (role: AuthContextType['role'] = 'nurse_hospital'): AuthContextType =>
  ({
    currentUser: { uid: 'user-clinical-1', email: 'clinico@example.test', displayName: 'Clínico' },
    role,
    isAuthenticated: true,
    isLoading: false,
    signOut: vi.fn(),
  }) as unknown as AuthContextType;

const renderWithAuth = (ui: React.ReactElement, role: AuthContextType['role'] = 'nurse_hospital') =>
  render(
    <AuthContext.Provider value={authValue(role)}>
      <DailyRecordProvider value={createCensusTestDailyRecordValue({ record: null })}>
        {ui}
      </DailyRecordProvider>
    </AuthContext.Provider>
  );

describe('Clinical library global visibility integration', () => {
  beforeEach(() => {
    serviceMocks.reset();
    serviceMocks.readCache.mockReturnValue({ hasValue: false });
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  it('hides documents and ICU tools globally, auto-hides scores when all 9 are hidden, and unsubscribes on close', () => {
    const { unmount } = renderWithAuth(
      <ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />
    );
    expect(serviceMocks.subscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('library-document-medif-latam')).toBeInTheDocument();

    act(() => {
      serviceMocks.emit({
        revision: 1,
        hiddenEntryIds: ['medif-latam', 'transfer-cover'],
        hiddenScoreIds: [],
      });
    });

    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();
    expect(screen.queryByTestId('library-tool-transfer-cover')).not.toBeInTheDocument();
    // Hidden entries must not reappear via search.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'MEDIF' } });
    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();
    unmount();
    expect(serviceMocks.unsubscribe).toHaveBeenCalledTimes(1);

    // ICU mode hides selected ICU tools and automatically hides `scores` when all 9 scores are hidden.
    serviceMocks.reset();
    renderWithAuth(<ClinicalLibraryDrawer mode="icu" onClose={vi.fn()} />);
    act(() => {
      serviceMocks.emit({
        revision: 2,
        hiddenEntryIds: ['infusion'],
        hiddenScoreIds: [...CLINICAL_SCORE_IDS],
      });
    });
    expect(screen.queryByTestId('library-tool-infusion')).not.toBeInTheDocument();
    expect(screen.queryByTestId('library-tool-scores')).not.toBeInTheDocument();
    expect(screen.getByTestId('library-tool-dosing')).toBeInTheDocument();
    expect(screen.getByTestId('library-tool-critical-medications')).toBeInTheDocument();
  });

  it('preserves dirty MEDIF edits when hidden remotely and blocks reopening after exit', async () => {
    renderWithAuth(<ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />);
    fireEvent.click(
      within(screen.getByTestId('library-document-medif-latam')).getByRole('button', {
        name: /Completar/i,
      })
    );
    const medifEditor = await screen.findByTestId('library-tool-medif', {}, { timeout: 5000 });
    const nameInput = within(medifEditor).getByLabelText('Nombre completo');
    fireEvent.change(nameInput, { target: { value: 'EDICION EN CURSO' } });

    // Admin hides medif-latam remotely while the clinician has unsaved edits.
    act(() => {
      serviceMocks.emit({
        revision: 3,
        hiddenEntryIds: ['medif-latam'],
        hiddenScoreIds: [],
      });
    });

    // Editor and unsaved work stay alive!
    expect(screen.getByTestId('library-tool-medif')).toBeInTheDocument();
    expect(nameInput).toHaveValue('EDICION EN CURSO');

    // Exiting triggers dirty confirmation; after confirming, MEDIF is no longer in the list.
    fireEvent.click(within(medifEditor).getByRole('button', { name: 'Volver a la biblioteca' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Salir y descartar' }));
    expect(screen.queryByTestId('library-tool-medif')).not.toBeInTheDocument();
    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();
  });

  it('evicts a clean active ICU tool when hidden remotely and shows a discreet notice', async () => {
    renderWithAuth(<ClinicalLibraryDrawer mode="icu" onClose={vi.fn()} />);
    fireEvent.click(screen.getByTestId('library-tool-infusion'));
    expect(await screen.findByTestId('library-tool-infusion')).toBeInTheDocument();

    act(() => {
      serviceMocks.emit({
        revision: 4,
        hiddenEntryIds: ['infusion'],
        hiddenScoreIds: [],
      });
    });

    expect(screen.queryByTestId('library-tool-infusion')).not.toBeInTheDocument();
    expect(screen.getByTestId('clinical-library-visibility-notice')).toHaveTextContent(
      /ocultado por administración/i
    );
  });

  it('keeps cached visibility and shows a discreet warning when Firestore errors', () => {
    serviceMocks.readCache.mockReturnValue({
      hasValue: true,
      snapshot: {
        revision: 2,
        hiddenEntryIds: ['medif-latam'],
        hiddenScoreIds: [],
      },
    });
    renderWithAuth(<ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />);
    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();

    act(() => {
      serviceMocks.emitError(new Error('offline'));
    });

    expect(screen.queryByTestId('library-document-medif-latam')).not.toBeInTheDocument();
    expect(screen.getByTestId('clinical-library-visibility-notice')).toHaveTextContent(
      /última visibilidad guardada/i
    );
  });

  it('shows the offline saved-visibility warning when browser is offline with a cached snapshot and clears it once online & confirmed', () => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    serviceMocks.readCache.mockReturnValue({
      hasValue: true,
      snapshot: {
        revision: 2,
        hiddenEntryIds: ['medif-latam'],
        hiddenScoreIds: [],
      },
    });

    renderWithAuth(<ClinicalLibraryDrawer mode="documents" onClose={vi.fn()} />);

    // Even when Firestore emits a valid cached snapshot without error, offline users see the warning.
    act(() => {
      serviceMocks.emit({ revision: 2, hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] }, true);
    });
    expect(screen.getByTestId('clinical-library-visibility-notice')).toHaveTextContent(
      /última visibilidad guardada/i
    );

    // Coming back online and receiving a server-confirmed snapshot clears the notice.
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    act(() => {
      window.dispatchEvent(new Event('online'));
      serviceMocks.emit(
        { revision: 2, hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] },
        false
      );
    });
    expect(screen.queryByTestId('clinical-library-visibility-notice')).not.toBeInTheDocument();
  });

  it('handles hidden scores in ScoresTool: skips hidden default, clears hidden active score and handles 0 visible', () => {
    const { rerender } = render(
      <ScoresTool
        onBack={vi.fn()}
        onClose={vi.fn()}
        patients={[]}
        hiddenScoreIds={['news2', 'sas']}
      />
    );
    // NEWS2 and SAS are hidden; qSOFA becomes the initial active score.
    expect(screen.queryByRole('button', { name: 'NEWS2' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'SAS' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'qSOFA' })).toHaveAttribute('aria-pressed', 'true');

    // User selects Glasgow and answers an item.
    fireEvent.click(screen.getByRole('button', { name: 'Glasgow' }));
    fireEvent.click(screen.getByLabelText(/^Espontánea/));
    expect(screen.getByTestId('score-result')).toBeInTheDocument();

    // Admin hides Glasgow mid-use: result and bibliographic reference clear immediately.
    rerender(
      <ScoresTool
        onBack={vi.fn()}
        onClose={vi.fn()}
        patients={[]}
        hiddenScoreIds={['news2', 'sas', 'glasgow']}
      />
    );
    expect(screen.queryByTestId('score-result')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Ver fuente' })).not.toBeInTheDocument();
    expect(screen.getByTestId('score-hidden-notice')).toHaveTextContent(
      /ocultado por administración/i
    );

    // Selecting another visible score restores normal scoring.
    fireEvent.click(screen.getByRole('button', { name: 'qSOFA' }));
    expect(screen.getByTestId('score-result')).toBeInTheDocument();

    // Hiding all 9 scores shows an explicit empty state without crashing.
    rerender(
      <ScoresTool
        onBack={vi.fn()}
        onClose={vi.fn()}
        patients={[]}
        hiddenScoreIds={[...CLINICAL_SCORE_IDS]}
      />
    );
    expect(screen.getByText(/No hay scores clínicos habilitados/i)).toBeInTheDocument();
  });

  it('hides disabled forms from ClinicalFormEditor switcher and blocks draft imports targeting a hidden form before confirming', async () => {
    const onFormChange = vi.fn();
    render(
      <ClinicalFormEditor
        formId="solicitud-imagenologia"
        onFormChange={onFormChange}
        patients={[]}
        hiddenEntryIds={['encuesta-contraste']}
        onBack={vi.fn()}
        onClose={vi.fn()}
        onGeneratePdf={vi.fn().mockResolvedValue(new Uint8Array())}
      />
    );

    const formSelect = screen.getByLabelText('Formulario clínico');
    expect(
      within(formSelect).queryByRole('option', { name: /contraste/i })
    ).not.toBeInTheDocument();

    // Type an existing value so a normal cross-form draft import would open replacement confirmation.
    const patientInput = screen.getByLabelText(/Nombre/i);
    fireEvent.change(patientInput, { target: { value: 'DATOS ACTUALES' } });

    // Import a draft targeting the hidden `encuesta-contraste` form.
    const draftJson = exportClinicalFormDraft('encuesta-contraste', {
      paciente_nombre_completo: 'OTRO',
    });
    const file = new File([draftJson], 'contraste.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => draftJson });
    const fileInput = screen.getByLabelText('Archivo de borrador del formulario');
    fireEvent.change(fileInput, { target: { files: [file] } });

    // Must show error notice, NEVER open replacement confirm, NEVER switch form, and preserve current input.
    expect(await screen.findByText(/oculto por administración/i)).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onFormChange).not.toHaveBeenCalled();
    expect(patientInput).toHaveValue('DATOS ACTUALES');
  });

  it('aborts pending draft replacement without overwriting data if the target form is hidden while the confirm dialog is open', async () => {
    const onFormChange = vi.fn();
    const { rerender } = render(
      <ClinicalFormEditor
        formId="solicitud-imagenologia"
        onFormChange={onFormChange}
        patients={[]}
        hiddenEntryIds={[]}
        onBack={vi.fn()}
        onClose={vi.fn()}
        onGeneratePdf={vi.fn().mockResolvedValue(new Uint8Array())}
      />
    );

    const patientInput = screen.getByLabelText(/Nombre/i);
    fireEvent.change(patientInput, { target: { value: 'DATOS EN EDICION' } });

    const draftJson = exportClinicalFormDraft('encuesta-contraste', {
      paciente_nombre_completo: 'BORRADOR RECIEN OCULTADO',
    });
    const file = new File([draftJson], 'contraste.json', { type: 'application/json' });
    Object.defineProperty(file, 'text', { value: async () => draftJson });
    fireEvent.change(screen.getByLabelText('Archivo de borrador del formulario'), {
      target: { files: [file] },
    });

    // Replacement dialog opens while encuesta-contraste is still visible.
    const dialog = await screen.findByRole('alertdialog');

    // Admin hides encuesta-contraste before the clinician confirms replacement.
    rerender(
      <ClinicalFormEditor
        formId="solicitud-imagenologia"
        onFormChange={onFormChange}
        patients={[]}
        hiddenEntryIds={['encuesta-contraste']}
        onBack={vi.fn()}
        onClose={vi.fn()}
        onGeneratePdf={vi.fn().mockResolvedValue(new Uint8Array())}
      />
    );

    fireEvent.click(within(dialog).getByRole('button', { name: /Reemplazar/i }));

    // Current values must remain untouched and form switch must not occur.
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText(/oculto por administración/i)).toBeInTheDocument();
    expect(onFormChange).not.toHaveBeenCalled();
    expect(patientInput).toHaveValue('DATOS EN EDICION');
  });
});
