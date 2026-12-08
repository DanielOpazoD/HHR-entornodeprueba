// @vitest-environment jsdom
import { ReminderBadgeFallback } from '@/components/layout/Navbar';
import NursingPasswordDialog from '@/components/layout/NursingPasswordDialog';
import { HandoffSaveDropdown } from '@/components/layout/date-strip/actions/HandoffSaveDropdown';
import { MoaHelpButton } from '@/components/layout/navbar/MoaHelpButton';
import {
  InitialLoadingScreen,
  resolveInitialLoadingScreenVariant,
} from '@/components/ui/InitialLoadingScreen';
import { CombinedSummaryCard, SummaryCard } from '@/features/census/components/SummaryCard';
import { MoaCompanionSlot } from '@/features/census/components/moa/MoaCompanionSlot';
import { moaScenes } from '@/features/census/components/moa/MoaSequence';
import { MovementDateTimeField } from '@/features/census/components/movements/shared/MovementDateTimeField';
import type { Statistics } from '@/features/census/types/statistics';
import { setMoaVisible } from '@/hooks/useMoaVisibility';
import type { DischargeData } from '@/types/domain/movements';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('HandoffSaveDropdown', () => {
  describe('HandoffSaveDropdown', () => {
    it('runs local export first and then triggers firebase backup when clicking "Descargar PDF"', async () => {
      const onExportPDF = vi.fn();
      const onBackupPDF = vi.fn().mockResolvedValue(undefined);

      render(
        <HandoffSaveDropdown
          onExportPDF={onExportPDF}
          onBackupPDF={onBackupPDF}
          isArchived={false}
          isBackingUp={false}
        />
      );

      fireEvent.click(screen.getByTitle('Opciones de guardado (PDF/Nube)'));
      fireEvent.click(screen.getByText('Descargar PDF'));

      await waitFor(() => {
        expect(onExportPDF).toHaveBeenCalledTimes(1);
        expect(onBackupPDF).toHaveBeenCalledTimes(1);
        expect(onBackupPDF).toHaveBeenCalledWith(true);
      });
      expect(onExportPDF.mock.invocationCallOrder[0]).toBeLessThan(
        onBackupPDF.mock.invocationCallOrder[0]
      );
    });

    it('runs browser print without triggering the generated PDF backup path', async () => {
      const onExportPDF = vi.fn();
      const onPrintWithBrowserOptions = vi.fn();
      const onBackupPDF = vi.fn().mockResolvedValue(undefined);

      render(
        <HandoffSaveDropdown
          onExportPDF={onExportPDF}
          onPrintWithBrowserOptions={onPrintWithBrowserOptions}
          onBackupPDF={onBackupPDF}
          isArchived={false}
          isBackingUp={false}
        />
      );

      fireEvent.click(screen.getByTitle('Opciones de guardado (PDF/Nube)'));
      expect(screen.queryByText('Imprimir con opciones')).not.toBeInTheDocument();
      fireEvent.click(screen.getByLabelText('Imprimir con opciones de Chrome'));

      expect(onPrintWithBrowserOptions).toHaveBeenCalledTimes(1);
      expect(onExportPDF).not.toHaveBeenCalled();
      expect(onBackupPDF).not.toHaveBeenCalled();
    });

    it('runs only firebase backup when clicking "Respaldo en Firebase"', async () => {
      const onExportPDF = vi.fn();
      const onBackupPDF = vi.fn().mockResolvedValue(undefined);

      render(
        <HandoffSaveDropdown
          onExportPDF={onExportPDF}
          onBackupPDF={onBackupPDF}
          isArchived={false}
          isBackingUp={false}
        />
      );

      fireEvent.click(screen.getByTitle('Opciones de guardado (PDF/Nube)'));
      fireEvent.click(screen.getByText('Respaldo en Firebase'));

      expect(onBackupPDF).toHaveBeenCalledTimes(1);
      expect(onBackupPDF).toHaveBeenCalledWith(false);
      expect(onExportPDF).not.toHaveBeenCalled();
    });

    it('hides firebase backup action when disabled for nursing users', () => {
      render(
        <HandoffSaveDropdown
          onExportPDF={vi.fn()}
          onBackupPDF={vi.fn().mockResolvedValue(undefined)}
          isArchived={false}
          isBackingUp={false}
          showFirebaseBackupOption={false}
        />
      );

      fireEvent.click(screen.getByTitle('Opciones de guardado (PDF/Nube)'));

      expect(screen.getByText('Descargar PDF')).toBeInTheDocument();
      expect(screen.getByText('Exportacion local')).toBeInTheDocument();
      expect(screen.queryByText('Respaldo en Firebase')).not.toBeInTheDocument();
    });
  });
});

describe('InitialLoadingScreen', () => {
  describe('InitialLoadingScreen', () => {
    beforeEach(() => {
      window.localStorage.clear();
    });

    it('resolves the login shell variant for the root route', () => {
      expect(resolveInitialLoadingScreenVariant('/')).toBe('login-shell');
    });

    it('falls back to the default loader on the root route when login shell is not preferred', () => {
      expect(resolveInitialLoadingScreenVariant('/', { preferLoginShell: false })).toBe('default');
    });

    it('resolves the default loader variant for authenticated module routes', () => {
      expect(resolveInitialLoadingScreenVariant('/census')).toBe('default');
      expect(resolveInitialLoadingScreenVariant('/census/')).toBe('default');
      expect(resolveInitialLoadingScreenVariant('/nursing-handoff')).toBe('default');
      expect(resolveInitialLoadingScreenVariant('/medical-handoff')).toBe('default');
      expect(resolveInitialLoadingScreenVariant('/transfer-management')).toBe('default');
      expect(resolveInitialLoadingScreenVariant('/diagnostics')).toBe('default');
    });

    it('renders the calm startup preparation panel on cold boot for the root route', () => {
      window.localStorage.setItem('hhr_login_background_mode', 'day');

      const { container } = render(<InitialLoadingScreen pathname="/" />);

      expect(screen.getByTestId('login-loading-shell')).toBeInTheDocument();
      expect(screen.getByTestId('login-loading-shell')).toHaveAttribute(
        'data-background-mode',
        'day'
      );
      expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Preparando pantalla de acceso');
      expect(screen.queryByText(/Validando tu acceso/)).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Ingresar$/ })).not.toBeInTheDocument();
      expect(screen.queryByTestId('initial-loading-spinner')).not.toBeInTheDocument();
      expect(container.querySelector('summary')).toBeNull();
      expect(container.querySelector('.animate-pulse')).toBeNull();
      expect(container.querySelector('.animate-spin')).toBeNull();
    });

    it('renders the active validation panel when explicitly validating access', () => {
      window.localStorage.setItem('hhr_login_background_mode', 'day');

      render(<InitialLoadingScreen pathname="/" phase="validating" />);

      expect(screen.getByTestId('login-loading-shell')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Validando tu acceso');
    });

    it('preserves the night login background and calm startup preparation during refresh', () => {
      window.localStorage.setItem('hhr_login_background_mode', 'night');

      const { container } = render(<InitialLoadingScreen pathname="/" />);

      expect(screen.getByTestId('login-loading-shell')).toHaveAttribute(
        'data-background-mode',
        'night'
      );
      expect(screen.getByTestId('login-loading-shell')).toHaveAttribute(
        'data-background-image',
        '/images/login/hhr-login-night.webp'
      );
      expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Preparando pantalla de acceso');
      expect(screen.queryByLabelText('Usuario')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Ingresar$/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/Validando tu acceso/)).not.toBeInTheDocument();
      expect(container.querySelector('summary')).toBeNull();
      expect(container.querySelector('.animate-pulse')).toBeNull();
      expect(container.querySelector('.animate-spin')).toBeNull();
    });

    it('renders the default loading screen for non-census routes', () => {
      render(<InitialLoadingScreen pathname="/diagnostics" />);

      expect(screen.getByTestId('default-loading-screen')).toBeInTheDocument();
    });

    it('renders the default loading screen on the root route when login shell is suppressed', () => {
      render(<InitialLoadingScreen pathname="/" preferLoginShell={false} />);

      expect(screen.getByTestId('default-loading-screen')).toBeInTheDocument();
      expect(screen.queryByTestId('login-loading-shell')).not.toBeInTheDocument();
    });
  });
});

describe('MoaHelpButton', () => {
  const renderMoa = () =>
    render(
      <>
        <MoaHelpButton currentModule="CENSUS" />
        <MoaCompanionSlot />
      </>
    );

  describe('Moa visibility and companion', () => {
    afterEach(() => vi.restoreAllMocks());
    beforeEach(() => {
      localStorage.clear();
      setMoaVisible(true);
    });

    it('toggles the census companion directly and preserves the preference on remount', async () => {
      const first = renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const toggle = document.querySelector('[data-moa-toggle]')!;
      expect(toggle).toHaveAttribute('aria-controls', companion.id);
      expect(screen.queryByText('Guía local, sin IA clínica.')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      fireEvent.click(toggle);
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
      expect(localStorage.getItem('hhr_moa_visible_v1')).toBe('false');
      first.unmount();
      renderMoa();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Mostrar Moa' }));
      expect(await screen.findByRole('region', { name: 'Moa' })).toBeInTheDocument();
    });

    it('hides from the companion and restores focus to the navbar toggle', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      fireEvent.click(within(companion).getByRole('button', { name: 'Ocultar Moa' }));
      expect(screen.getByRole('button', { name: 'Mostrar Moa' })).toHaveFocus();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });

    it('keeps both surfaces in sync when storage is unavailable', async () => {
      const read = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
        throw new Error('Blocked');
      });
      const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
        throw new Error('Blocked');
      });
      try {
        renderMoa();
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Mostrar Moa' }));
        expect(await screen.findByRole('region', { name: 'Moa' })).toBeInTheDocument();
        fireEvent.click(document.querySelector('[data-moa-toggle]')!);
        expect(screen.queryByRole('region')).not.toBeInTheDocument();
      } finally {
        read.mockRestore();
        write.mockRestore();
      }
    });

    it('responds to a preference changed in another tab', async () => {
      renderMoa();
      await screen.findByRole('region', { name: 'Moa' });
      act(() => {
        localStorage.setItem('hhr_moa_visible_v1', 'false');
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'hhr_moa_visible_v1', newValue: 'false' })
        );
      });
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Mostrar Moa' })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
    });

    it('keeps the toggle scoped to the census', () => {
      render(<MoaHelpButton currentModule="ANALYTICS" />);
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('starts hidden with no preference or an invalid value and uses its own portrait', () => {
      localStorage.clear();
      const first = renderMoa();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Mostrar Moa' }).querySelector('svg')).toBeTruthy();
      first.unmount();
      localStorage.setItem('hhr_moa_visible_v1', 'unexpected');
      renderMoa();
      expect(screen.queryByRole('region')).not.toBeInTheDocument();
    });

    it('offers only play and a discreet close control, with automatic pausing', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      expect(within(companion).getAllByRole('button')).toHaveLength(2);
      expect(
        within(companion).queryByRole('button', { name: 'Elegir animación de Moa' })
      ).toBeNull();
      expect(within(companion).queryByRole('listbox')).toBeNull();
      expect(within(companion).queryByRole('dialog')).toBeNull();
      expect(
        within(companion).getByRole('button', { name: 'Ocultar Moa' }).querySelector('svg')
      ).toHaveAttribute('width', '8');
      expect(within(companion).queryByRole('button', { name: /Pausar/ })).toBeNull();
      const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      try {
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        expect(companion).toHaveAttribute('data-paused', 'true');
        hidden.mockReturnValue(false);
        act(() => document.dispatchEvent(new Event('visibilitychange')));
        expect(companion).toHaveAttribute('data-paused', 'false');
      } finally {
        hidden.mockRestore();
      }
    });

    it('returns quietly to rest when a scene image cannot load', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const character = within(companion).getByRole('button', { name: 'Jugar con Moa' });
      fireEvent.click(character);
      fireEvent.error(companion.querySelector('.moa-scene-frames')!);
      expect(character).toHaveAttribute('data-gesture', 'idle');
      expect(within(companion).queryByRole('alert')).toBeNull();
      expect(within(companion).getByRole('button', { name: 'Ocultar Moa' })).toBeInTheDocument();
    });

    it('uses the same illustrated sequence for the welcome and returns to its neutral portrait', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const character = within(companion).getByRole('button', { name: 'Jugar con Moa' });
      expect(character).toHaveAttribute('data-gesture', 'welcome');
      const welcome = companion.querySelector('.moa-scene-frames')!;
      expect(welcome).toHaveAttribute('src', '/images/moa/moa-wave-v2.png');
      fireEvent.load(welcome);
      fireEvent.animationEnd(welcome);
      expect(character).toHaveAttribute('data-gesture', 'idle');
      expect(within(companion).getByTestId('moa-mascot')).toHaveAttribute(
        'src',
        '/images/moa/moa-wave-v2.png'
      );
    });

    it('restarts the curious scene on a tap even when hover already started it', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const character = within(companion).getByRole('button', { name: 'Jugar con Moa' });
      vi.spyOn(Math, 'random').mockReturnValue(15.5 / moaScenes.length);
      fireEvent.animationEnd(companion.querySelector('.moa-scene-frames')!);
      fireEvent.pointerEnter(character);
      const incidental = companion.querySelector('.moa-scene-frames')!;
      expect(character).toHaveAttribute('data-gesture', 'curious');
      fireEvent.click(character);
      const replay = companion.querySelector('.moa-scene-frames')!;
      expect(replay).not.toBe(incidental);
      expect(character).toHaveAttribute('data-gesture', 'curious');
      fireEvent.load(replay);
      fireEvent.animationEnd(replay);
      expect(character).toHaveAttribute('data-gesture', 'idle');
      vi.mocked(Math.random).mockReturnValue(0.99);
      fireEvent.click(character);
      expect(character).toHaveAttribute('data-gesture', 'happy');
    });

    it('plays all scenes, including the former gestures, and returns to a quiet rest', async () => {
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const character = within(companion).getByRole('button', { name: 'Jugar con Moa' });
      const random = vi.spyOn(Math, 'random');
      let lastChoice = '';
      for (const scene of moaScenes) {
        const available = moaScenes.filter(id => id !== lastChoice);
        random.mockReturnValue((available.indexOf(scene) + 0.5) / available.length);
        lastChoice = scene;
        fireEvent.click(character);
        expect(character).toHaveAttribute('data-gesture', scene);
        expect(companion.querySelector(`[data-moa-scene="${scene}"]`)).toBeTruthy();
        const frames = companion.querySelector('.moa-scene-frames')!;
        fireEvent.load(frames);
        expect(frames).toHaveAttribute('data-ready', 'true');
        fireEvent.animationEnd(frames);
        expect(character).toHaveAttribute('data-gesture', 'idle');
        expect(companion.querySelector('[data-moa-scene]')).toBeNull();
      }
    });
    it('chooses a new surprise on each tap even after the previous animation has finished', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      renderMoa();
      const companion = await screen.findByRole('region', { name: 'Moa' });
      const character = within(companion).getByRole('button', { name: 'Jugar con Moa' });
      fireEvent.click(character);
      expect(character).toHaveAttribute('data-gesture', 'drink');
      const frames = companion.querySelector('.moa-scene-frames')!;
      fireEvent.load(frames);
      fireEvent.animationEnd(frames);
      expect(character).toHaveAttribute('data-gesture', 'idle');
      fireEvent.click(character);
      expect(character).toHaveAttribute('data-gesture', 'juggle');
      vi.mocked(Math.random).mockReturnValue(0.99);
      fireEvent.click(character);
      expect(character).toHaveAttribute('data-gesture', 'happy');
    });
  });
});

describe('MovementDateTimeField', () => {
  describe('MovementDateTimeField', () => {
    it('renders date + time inputs when showDateInput is true', () => {
      render(
        <MovementDateTimeField
          label="Fecha y Hora"
          showDateInput={true}
          dateValue="2026-02-14"
          timeValue="08:00"
          minDate="2026-02-14"
          maxDate="2026-02-15"
          nextDay="2026-02-15"
          nextDayMaxTime="08:59"
          tone="emerald"
          onDateChange={vi.fn()}
          onTimeChange={vi.fn()}
        />
      );

      expect(screen.getByText('Fecha y Hora')).toBeInTheDocument();
      expect(screen.getByDisplayValue('2026-02-14')).toBeInTheDocument();
      expect(screen.getByDisplayValue('08:00')).toBeInTheDocument();
    });

    it('hides date input when showDateInput is false and keeps time interaction', () => {
      const onTimeChange = vi.fn();

      render(
        <MovementDateTimeField
          label="Hora"
          showDateInput={false}
          dateValue="2026-02-14"
          timeValue="08:00"
          minDate="2026-02-14"
          maxDate="2026-02-15"
          nextDay="2026-02-15"
          nextDayMaxTime="08:59"
          tone="blue"
          onDateChange={vi.fn()}
          onTimeChange={onTimeChange}
        />
      );

      expect(screen.queryByDisplayValue('2026-02-14')).not.toBeInTheDocument();
      fireEvent.change(screen.getByDisplayValue('08:00'), { target: { value: '09:30' } });
      expect(onTimeChange).toHaveBeenCalledWith('09:30');
    });

    it('applies next-day max time constraint only when selected date is next day', () => {
      const { rerender } = render(
        <MovementDateTimeField
          label="Fecha y Hora"
          showDateInput={true}
          dateValue="2026-02-15"
          timeValue="08:00"
          minDate="2026-02-14"
          maxDate="2026-02-15"
          nextDay="2026-02-15"
          nextDayMaxTime="08:59"
          tone="emerald"
          onDateChange={vi.fn()}
          onTimeChange={vi.fn()}
        />
      );

      const timeInput = screen.getByDisplayValue('08:00') as HTMLInputElement;
      expect(timeInput.max).toBe('08:59');

      rerender(
        <MovementDateTimeField
          label="Fecha y Hora"
          showDateInput={true}
          dateValue="2026-02-14"
          timeValue="08:00"
          minDate="2026-02-14"
          maxDate="2026-02-15"
          nextDay="2026-02-15"
          nextDayMaxTime="08:59"
          tone="emerald"
          onDateChange={vi.fn()}
          onTimeChange={vi.fn()}
        />
      );

      expect((screen.getByDisplayValue('08:00') as HTMLInputElement).max).toBe('');
    });
  });
});

describe('Navbar', () => {
  describe('Navbar fallback slots', () => {
    it('keeps the notification icon visible while the reminder badge chunk loads', () => {
      render(<ReminderBadgeFallback />);

      const fallback = screen.getByLabelText('Avisos cargando');
      expect(fallback).toHaveClass('h-8');
      expect(fallback).toHaveClass('w-[58px]');
      expect(fallback.querySelector('svg')).not.toBeNull();
    });
  });
});

describe('NursingPasswordDialog', () => {
  describe('NursingPasswordDialog', () => {
    it('opens over the whole page, outside the navbar that would cut it off', () => {
      render(
        <nav style={{ transform: 'translateZ(0)' }} data-testid="navbar">
          <NursingPasswordDialog onClose={vi.fn()} />
        </nav>
      );

      const dialog = screen.getByRole('dialog');
      expect(dialog.parentElement).toBe(document.body);
      expect(screen.getByTestId('navbar')).not.toContainElement(dialog);
    });

    it('closes when pressing Escape', () => {
      const onClose = vi.fn();
      render(<NursingPasswordDialog onClose={onClose} />);
      const dialog = screen.getByRole('dialog');
      fireEvent.keyDown(dialog, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('SummaryCard', () => {
  describe('SummaryCard Components', () => {
    const asDischarge = (partial: Partial<DischargeData>): DischargeData =>
      partial as DischargeData;

    const mockStats: Statistics = {
      occupiedBeds: 10,
      occupiedCribs: 0,
      clinicalCribsCount: 5,
      companionCribs: 3,
      totalCribsUsed: 8,
      totalHospitalized: 10,
      blockedBeds: 2,
      serviceCapacity: 20,
      availableCapacity: 8,
    };

    describe('CombinedSummaryCard', () => {
      it('renders integrated statistics with all sections', () => {
        const discharges = [asDischarge({ status: 'Fallecido' })];
        render(
          <CombinedSummaryCard
            stats={mockStats}
            discharges={discharges}
            transfers={[]}
            cmaCount={3}
            newAdmissions={4}
          />
        );

        expect(screen.getByText('Censo Camas')).toBeInTheDocument();
        expect(screen.getByText('Cunas')).toBeInTheDocument();
        expect(screen.getByText('Cunas').nextElementSibling).toHaveTextContent('8');
        expect(screen.queryByText('Cunas RN')).not.toBeInTheDocument();
        expect(screen.getByText('Movimientos')).toBeInTheDocument();
        expect(screen.getByText('Ingresos')).toBeInTheDocument();
        const ingresos = screen.getByText('Ingresos').nextElementSibling;
        expect(ingresos?.textContent).toBe('4');

        // Check specific section values
        expect(screen.getByText('Fall.')).toBeInTheDocument();
        const fall = screen.getByText('Fall.').nextElementSibling;
        expect(fall?.textContent).toBe('1');
      });

      it('handles default values for optional props', () => {
        render(<CombinedSummaryCard stats={mockStats} />);
        expect(screen.queryByText('Fall.')).not.toBeInTheDocument();
        // Egresos, Traslados, H.Diurna, Ingresos should all be 0
        const zeros = screen.getAllByText('0');
        expect(zeros.length).toBeGreaterThanOrEqual(4);
      });

      it('excludes nested discharges and separates live Altas from Fallecidos consistently with Excel', () => {
        const discharges = [
          asDischarge({ status: 'Vivo' }),
          asDischarge({ status: 'Fallecido' }),
          asDischarge({ status: 'Vivo', isNested: true }),
        ];
        render(<CombinedSummaryCard stats={mockStats} discharges={discharges} />);
        expect(screen.getByText('Altas').nextElementSibling).toHaveTextContent('1');
        expect(screen.getByText('Fall.').nextElementSibling).toHaveTextContent('1');
      });
    });

    it('Legacy SummaryCard wrapper renders CombinedSummaryCard', () => {
      render(<SummaryCard stats={mockStats} />);
      expect(screen.getByText('Censo Camas')).toBeInTheDocument();
    });
  });
});
