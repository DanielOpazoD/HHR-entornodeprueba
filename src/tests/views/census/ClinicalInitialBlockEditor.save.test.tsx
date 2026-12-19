// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ClinicalInitialBlockEditor } from '@/features/census/components/patient-row/ClinicalInitialBlockEditor';
import { flushPendingCensusEdits } from '@/hooks/useCensusSyncProtection';
import { DataFactory } from '@/tests/factories/DataFactory';

vi.mock('@/context/StaffContext', () => ({
  useStaffContext: () => ({ professionalsCatalog: [] }),
}));
const patient = DataFactory.createMockPatient('R1', {
  patientName: 'Paciente sintético',
  clinicalEpisodeId: 'synthetic-episode',
  specialty: 'Med Interna',
});
const blocksUnload = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const props = { data: patient, currentDateString: '2026-01-03' };

describe('clinical editor confirmed saves', () => {
  it('protects an edited diagnosis from outside clicks and scroll until explicitly discarded', () => {
    const update = vi.fn();
    render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
    fireEvent.click(screen.getByTitle('Editar diagnóstico'));
    expect(blocksUnload()).toBe(false);
    fireEvent.change(screen.getByLabelText('Diagnóstico'), { target: { value: 'Borrador' } });
    expect(blocksUnload()).toBe(true);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    fireEvent.scroll(window);
    expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Borrador');
    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));
    expect(blocksUnload()).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(flushPendingCensusEdits()).toBeNull();
  });

  it('requires a decision before sync and keeps a rejected draft for retry', async () => {
    const update = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
    fireEvent.click(screen.getByTitle('Editar diagnóstico'));
    expect(flushPendingCensusEdits()).toBeNull();
    fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Cirugía' } });
    const decide = async (choice: string) => {
      let pending: ReturnType<typeof flushPendingCensusEdits> = null;
      act(() => {
        pending = flushPendingCensusEdits();
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: choice }));
      });
      return pending;
    };
    expect(await decide('Volver a editar')).toBe(false);
    expect(update).not.toHaveBeenCalled();
    expect(await decide('Guardar y sincronizar')).toBe(false);
    expect(screen.getByLabelText('Especialidad')).toHaveValue('Cirugía');
    expect(blocksUnload()).toBe(true);
    expect(await decide('Guardar y sincronizar')).toBe(true);
    expect(blocksUnload()).toBe(false);
    expect(update).toHaveBeenCalledTimes(2);
    expect(flushPendingCensusEdits()).toBeNull();
  });

  it('aborts sync on episode replacement, but allows explicitly discarding a draft', async () => {
    const update = vi.fn();
    const view = render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={update} />);
    const start = () => {
      fireEvent.click(screen.getByTitle('Editar diagnóstico'));
      fireEvent.change(screen.getByLabelText('Diagnóstico'), { target: { value: 'Borrador' } });
      let pending: ReturnType<typeof flushPendingCensusEdits> = null;
      act(() => {
        pending = flushPendingCensusEdits();
      });
      return pending;
    };
    const first = start();
    view.rerender(
      <ClinicalInitialBlockEditor
        {...props}
        data={{ ...patient, clinicalEpisodeId: 'nuevo' }}
        onMultipleUpdate={update}
      />
    );
    await expect(first).resolves.toBe(false);
    const second = start();
    fireEvent.click(screen.getByRole('button', { name: 'Descartar y sincronizar' }));
    await expect(second).resolves.toBe(true);
    expect(update).not.toHaveBeenCalled();
  });

  it('waits for confirmation without converting an untouched specialty into a manual decision', async () => {
    let confirm!: (saved: boolean) => void;
    const onMultipleUpdate = vi.fn(
      (_fields: Partial<typeof patient>) =>
        new Promise<boolean>(resolve => {
          confirm = resolve;
        })
    );
    render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />);
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Diagnóstico sintético' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate.mock.calls[0][0]).toStrictEqual({ pathology: 'Diagnóstico sintético' });
    expect(screen.getByRole('status')).toHaveTextContent('Guardando cambios');
    expect(screen.getByLabelText('Especialidad')).toBeDisabled();
    expect(screen.getByLabelText('Diagnóstico')).toBeDisabled();
    await act(async () => {
      confirm(true);
    });
    expect(screen.queryByTestId('clinical-block-editor-R1')).toBeNull();
  });

  it('keeps the draft available after a rejected or partially saved form', async () => {
    render(
      <ClinicalInitialBlockEditor {...props} onMultipleUpdate={vi.fn().mockResolvedValue(false)} />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Borrador sintético' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No se pudo confirmar todo el cambio'
    );
    expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Borrador sintético');
    expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
  });

  it('closes without writing when a diagnosis edit is undone', () => {
    const onMultipleUpdate = vi.fn();
    render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />);
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    const field = screen.getByLabelText('Diagnóstico');
    fireEvent.change(field, { target: { value: 'Borrador' } });
    fireEvent.change(field, { target: { value: patient.pathology || '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate).not.toHaveBeenCalled();
    expect(screen.queryByTestId('clinical-block-editor-R1')).toBeNull();
  });

  it('does not overwrite concurrent diagnosis or physician updates when saving specialty', () => {
    const onMultipleUpdate = vi.fn();
    const view = render(
      <ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Cirugía' } });
    view.rerender(
      <ClinicalInitialBlockEditor
        {...props}
        data={{ ...patient, pathology: 'Cambio remoto', treatingPhysicianName: 'Médico nuevo' }}
        onMultipleUpdate={onMultipleUpdate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onMultipleUpdate.mock.calls[0][0]).toStrictEqual({ specialty: 'Cirugía' });
  });

  it('closes an old draft and ignores a late result when the same bed changes episode', async () => {
    let reject!: (error: Error) => void;
    const onMultipleUpdate = vi.fn(
      () =>
        new Promise<boolean>((_resolve, fail) => {
          reject = fail;
        })
    );
    const view = render(
      <ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Diagnóstico'), {
      target: { value: 'Borrador anterior' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    view.rerender(
      <ClinicalInitialBlockEditor
        {...props}
        data={{
          ...patient,
          clinicalEpisodeId: 'replacement-episode',
          pathology: 'Nuevo diagnóstico',
        }}
        onMultipleUpdate={onMultipleUpdate}
      />
    );
    expect(screen.queryByTestId('clinical-block-editor-R1')).toBeNull();
    await act(async () => {
      reject(new Error('synthetic late rejection'));
    });
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Diagnóstico')).toHaveValue('Nuevo diagnóstico');
  });

  it('submits Otro without a free-text specialty description input', async () => {
    const onMultipleUpdate = vi.fn().mockResolvedValue(true);
    render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />);
    fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
    fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Otro' } });
    expect(screen.queryByLabelText('Describir especialidad')).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    });
    expect(onMultipleUpdate).toHaveBeenCalledWith(expect.objectContaining({ specialty: 'Otro' }));
  });

  it('allows saving diagnosis offline even when specialty also changed, omitting specialty from the offline patch', async () => {
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      const onMultipleUpdate = vi.fn().mockResolvedValue(true);
      render(<ClinicalInitialBlockEditor {...props} onMultipleUpdate={onMultipleUpdate} />);
      fireEvent.click(screen.getByRole('button', { name: /^Editar diagnóstico/ }));
      fireEvent.change(screen.getByLabelText('Especialidad'), { target: { value: 'Cirugía' } });
      expect(screen.getByRole('button', { name: 'Guardar' })).toBeDisabled();

      fireEvent.change(screen.getByLabelText('Diagnóstico'), {
        target: { value: 'Neumonía adquirida en la comunidad' },
      });
      expect(screen.getByRole('button', { name: 'Guardar' })).toBeEnabled();
      expect(screen.getByRole('status')).toHaveTextContent(
        'puedes guardar diagnóstico y médico; la especialidad requiere conexión'
      );

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      });
      expect(onMultipleUpdate).toHaveBeenCalledWith({
        pathology: 'Neumonía adquirida en la comunidad',
      });
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
    }
  });
});
