// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClinicalInitialBlockEditor } from '@/features/census/components/patient-row/ClinicalInitialBlockEditor';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import {
  SESSION_GENERATION_KEY,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { CLINICAL_DRAFTS_KEY } from '@/services/storage/indexeddb/clinicalDraftStorage';
import { DataFactory } from '@/tests/factories/DataFactory';

vi.mock('@/context/StaffContext', () => ({
  useStaffContext: () => ({ professionalsCatalog: [] }),
}));
const patient = DataFactory.createMockPatient('R1', {
  clinicalEpisodeId: 'synthetic-episode',
  pathology: 'Original',
  specialty: 'Med Interna',
});
const props = { data: patient, currentDateString: '2026-01-03' };
const read = () => hospitalDB.settings.get(CLINICAL_DRAFTS_KEY);
const open = () => fireEvent.click(screen.getByTitle('Editar diagnóstico'));
const edit = () =>
  fireEvent.change(screen.getByLabelText('Diagnóstico'), { target: { value: 'Texto pendiente' } });
const button = (name: string) => screen.getByRole('button', { name });
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic');
  localStorage.setItem(SESSION_GENERATION_KEY, 'session-a');
  setSessionGeneration('session-a', 'user:synthetic');
});
afterEach(async () => {
  await hospitalDB.settings.delete(CLINICAL_DRAFTS_KEY);
  setSessionGeneration(null);
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function interrupt() {
  const editor = render(<ClinicalInitialBlockEditor {...props} />);
  open();
  edit();
  await waitFor(async () => expect(await read()).toBeDefined());
  editor.unmount();
}
it('offers only a matching draft, and clears it only after a confirmed save', async () => {
  await interrupt();
  const update = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const view = render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
  open();
  await screen.findByText('Restaurar borrador');
  expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Original');
  fireEvent.click(button('Restaurar borrador'));
  expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Texto pendiente');
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(button('Guardar'));
  await screen.findByRole('alert');
  expect(await read()).toBeDefined();
  fireEvent.click(button('Guardar'));
  await waitFor(async () => expect(await read()).toBeUndefined());
  expect(update).toHaveBeenLastCalledWith({ pathology: 'Texto pendiente' });
  view.unmount();
});
it('does not restore over changes from Eloísa when the editor is open or reopened', async () => {
  await interrupt();
  const update = vi.fn();
  const view = render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
  open();
  await screen.findByText('Restaurar borrador');
  view.rerender(
    <ClinicalInitialBlockEditor
      {...props}
      data={{ ...patient, pathology: 'Nuevo diagnóstico' }}
      onMultipleUpdate={update}
    />
  );
  expect(screen.queryByText('Restaurar borrador')).toBeNull();
  expect(button('Guardar')).toBeDisabled();
  fireEvent.click(button('Cancelar'));
  open();
  await screen.findByText(/Los datos cambiaron/);
  expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Nuevo diagnóstico');
  fireEvent.click(button('Descartar borrador'));
  await waitFor(async () => expect(await read()).toBeUndefined());
  expect(update).not.toHaveBeenCalled();
});
it('refuses a specialty save offline and releases it when online', async () => {
  const update = vi.fn().mockResolvedValue(true);
  render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
  open();
  fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Cirugía' } });
  fireEvent(window, new Event('offline'));
  expect(button('Guardar')).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('Diagnóstico'), { key: 'Enter' });
  expect(update).not.toHaveBeenCalled();
  fireEvent(window, new Event('online'));
  await act(async () => fireEvent.click(button('Guardar')));
  expect(update).toHaveBeenCalledWith({ specialty: 'Cirugía' });
});

it('hides the offer on session change and never backs up a provisional episode', async () => {
  await interrupt();
  const view = render(<ClinicalInitialBlockEditor {...props} />);
  open();
  await screen.findByText('Restaurar borrador');
  act(() => setSessionGeneration(null));
  expect(screen.queryByText(/Texto pendiente/)).toBeNull();
  view.unmount();
  await hospitalDB.settings.delete(CLINICAL_DRAFTS_KEY);
  setSessionGeneration('session-a', 'user:synthetic');
  const legacy = render(
    <ClinicalInitialBlockEditor
      {...props}
      data={{ ...patient, clinicalEpisodeId: 'legacy_ep_xyz' }}
    />
  );
  const access = vi.spyOn(hospitalDB.settings, 'get');
  open();
  edit();
  fireEvent(window, new Event('pagehide'));
  legacy.unmount();
  expect(access).not.toHaveBeenCalledWith(CLINICAL_DRAFTS_KEY);
});
it('recovers the last edit after leaving immediately while encrypted storage opens', async () => {
  const update = vi.fn();
  const view = render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
  open();
  edit();
  fireEvent.change(screen.getByLabelText('Diagnóstico'), { target: { value: 'Última edición' } });
  view.unmount();
  await waitFor(async () => expect(await read()).toBeDefined());
  render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
  open();
  fireEvent.click(await screen.findByText('Restaurar borrador'));
  expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Última edición');
  expect(update).not.toHaveBeenCalled();
});
