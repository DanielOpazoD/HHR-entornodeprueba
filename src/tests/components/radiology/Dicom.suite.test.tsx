// @vitest-environment jsdom
import { DicomCineControls } from '@/features/radiology/dicom-viewer/DicomCineControls';
import { DicomVideoPreview } from '@/features/radiology/dicom-viewer/DicomVideoPreview';
import { DicomViewportGrid } from '@/features/radiology/dicom-viewer/DicomViewportGrid';
import { DicomVolumeVideoControls } from '@/features/radiology/dicom-viewer/DicomVolumeVideoControls';
import type { DicomRuntime } from '@/features/radiology/services/dicomRuntimeTypes';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('DicomMediaControls', () => {
  describe('DICOM media controls', () => {
    it('never silently expands the selected partial cine playback bounds as availability grows', () => {
      const runtime = { sessionId: 'synthetic' } as DicomRuntime;
      const props = { runtime, total: 24, disabled: false, complete: false, busyChanged: vi.fn() };
      const view = render(<DicomCineControls {...props} available={[[4, 8]]} />);
      expect(screen.getByLabelText('Velocidad cine')).toHaveValue('20');
      fireEvent.change(screen.getByLabelText('Intervalo cine parcial'), {
        target: { value: '4,8' },
      });
      expect(screen.getByLabelText('Corte inicial')).toHaveValue(5);
      expect(screen.getByLabelText('Corte final')).toHaveValue(9);
      view.rerender(<DicomCineControls {...props} available={[[4, 12]]} />);
      expect(screen.getByLabelText('Intervalo cine parcial')).toHaveValue('');
      expect(screen.getByLabelText('Corte final')).toHaveValue(9);
      fireEvent.change(screen.getByLabelText('Intervalo cine parcial'), {
        target: { value: '4,12' },
      });
      expect(screen.getByLabelText('Corte final')).toHaveValue(13);
    });

    it.each([false, true])('offers a playable MP4 directly with identified=%s', identified => {
      const failed = vi.fn();
      render(
        <DicomVideoPreview
          preview={{
            url: 'blob:synthetic-video',
            identified,
            filename: 'secuencia-dicom.mp4',
            summary: '720×720 · 6 cuadros',
          }}
          discard={vi.fn()}
          failed={failed}
        />
      );
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText(/Revisa el video completo/)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Descargar MP4' })).toBeNull();
      const video = screen.getByLabelText('Vista previa MP4');
      fireEvent.loadedData(video);
      expect(screen.getByRole('link', { name: 'Descargar MP4' })).toHaveAttribute(
        'download',
        'secuencia-dicom.mp4'
      );
      fireEvent.error(video);
      expect(screen.queryByRole('link', { name: 'Descargar MP4' })).toBeNull();
      expect(failed).toHaveBeenCalledOnce();
    });
  });
});

describe('DicomViewportKeyboard', () => {
  describe('scoped DICOM keyboard', () => {
    it('navigates slices and planes, undoes measurements, and respects disabled shortcuts and busy state', () => {
      const step = vi.fn(),
        undoMeasurement = vi.fn(),
        activate = vi.fn();
      const runtime = { step, undoMeasurement } as unknown as DicomRuntime;
      const props = {
        mode: 'mpr' as const,
        title: 'Synthetic',
        busy: false,
        error: '',
        pending: false,
        activePlane: 0,
        expanded: null,
        orientations: [],
        runtime,
        elements: { current: [] },
        activate,
        expand: vi.fn(),
      };
      const view = render(<DicomViewportGrid {...props} />);
      const axial = screen.getByRole('img', { name: 'Axial · Synthetic' });
      const nativeKey = vi.fn();
      axial.addEventListener('keydown', nativeKey);
      fireEvent.keyDown(axial, { key: 'ArrowDown' });
      expect(step).toHaveBeenLastCalledWith(0, 1);
      fireEvent.keyDown(axial, { key: 'PageUp' });
      expect(step).toHaveBeenLastCalledWith(0, -10);
      fireEvent.keyDown(axial, { key: 'ArrowRight' });
      expect(screen.getByRole('img', { name: 'Coronal · Synthetic' })).toHaveFocus();
      fireEvent.keyDown(axial, { key: 'z', metaKey: true });
      expect(undoMeasurement).toHaveBeenCalledTimes(1);
      expect(nativeKey).not.toHaveBeenCalled();
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      axial.dispatchEvent(tab);
      expect(tab.defaultPrevented).toBe(false);
      view.rerender(<DicomViewportGrid {...props} keyboard={false} />);
      fireEvent.keyDown(axial, { key: 'ArrowDown' });
      expect(step).toHaveBeenCalledTimes(2);
      view.rerender(<DicomViewportGrid {...props} busy />);
      fireEvent.keyDown(axial, { key: 'z', ctrlKey: true });
      expect(undoMeasurement).toHaveBeenCalledTimes(1);
    });
  });
});

describe('DicomVolumeVideoControls', () => {
  const runtime = (slices = { current: 4, total: 10 }) =>
    ({
      sessionId: 'synthetic',
      mprSlices: vi.fn(() => slices),
      onReconstruction: (listener: (state: unknown) => void) => {
        listener({ planes: [{ label: 'MIP · 10 mm' }, { label: 'Oblicuo · Corte fino' }] });
        return () => undefined;
      },
      openVideo: vi.fn(),
    }) as unknown as DicomRuntime;
  const props = { disabled: false, busyChanged: vi.fn(), identity: 'PACIENTE SINTÉTICO · 1-9' };

  describe('MPR and 3D video controls', () => {
    it('sweeps the whole active plane by default, anonymously, and counts back-and-forth frames', () => {
      render(<DicomVolumeVideoControls {...props} runtime={runtime()} mode="mpr" plane={0} />);
      expect(screen.getByLabelText('Plano del barrido')).toHaveTextContent(
        'Axial · MIP · 10 mm · corte actual 5 de 10'
      );
      expect(screen.getByLabelText('Corte inicial')).toHaveValue(1);
      expect(screen.getByLabelText('Corte final')).toHaveValue(10);
      expect(screen.getByLabelText('Perfil anónimo')).toBeChecked();
      expect(screen.getByLabelText('Resolución del video')).toHaveValue('720p');
      expect(screen.getByLabelText('Duración del video')).toHaveTextContent('10 cuadros · 0,5 s');
      fireEvent.change(screen.getByLabelText('Secuencia del video'), {
        target: { value: 'pingpong' },
      });
      expect(screen.getByLabelText('Duración del video')).toHaveTextContent('18 cuadros · 0,9 s');
    });
    it('names an oblique plane and resets the range when the plane changes', () => {
      const view = render(
        <DicomVolumeVideoControls {...props} runtime={runtime()} mode="mpr" plane={0} />
      );
      fireEvent.change(screen.getByLabelText('Corte final'), { target: { value: '6' } });
      view.rerender(
        <DicomVolumeVideoControls
          {...props}
          runtime={runtime({ current: 30, total: 64 })}
          mode="mpr"
          plane={1}
        />
      );
      expect(screen.getByLabelText('Plano del barrido')).toHaveTextContent(
        'Coronal · Oblicuo · Corte fino · corte actual 31 de 64'
      );
      expect(screen.getByLabelText('Corte final')).toHaveValue(64);
    });
    it('turns 360° in 48 frames by default and keeps the anonymous profile without identity', () => {
      render(
        <DicomVolumeVideoControls {...props} identity="" runtime={runtime()} mode="3d" plane={0} />
      );
      expect(screen.getByLabelText('Eje de giro 3D')).toHaveValue('vertical');
      expect(screen.getByLabelText('Giro 3D')).toHaveValue('360');
      expect(screen.getByLabelText('Duración del video')).toHaveTextContent('48 cuadros · 2,4 s');
      expect(screen.getByLabelText('Perfil anónimo')).toBeChecked();
      expect(screen.getByLabelText('Perfil anónimo')).toBeDisabled();
      fireEvent.change(screen.getByLabelText('Cuadros del giro 3D'), { target: { value: '2' } });
      expect(screen.queryByLabelText('Duración del video')).toBeNull();
    });
  });
});
