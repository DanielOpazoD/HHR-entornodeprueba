// @vitest-environment jsdom
import { DateStrip } from '@/components/layout/DateStrip';
import { DateStripMonthNavigator } from '@/components/layout/date-strip/DateStripMonthNavigator';
import { DateStripYearNavigator } from '@/components/layout/date-strip/DateStripYearNavigator';
import { DraggableInlineSignatureItem } from '@/components/shared/DraggableInlineSignatureItem';
import { DraggableSignatureBox } from '@/components/shared/DraggableSignatureBox';
import { DeviceBadge } from '@/features/census/components/device-selector/DeviceBadge';
import { DeviceSelector } from '@/features/census/components/device-selector/DeviceSelector';
import { FittedOverlayText } from '@/features/census/components/imaging-request/FittedOverlayText';
import { DischargeModal } from '@/features/census/components/movements/DischargeModal';
import { DeliveryRoutePopover } from '@/features/census/components/patient-row/DeliveryRoutePopover';
import type {
  InlineSignatureTransform,
  NormalizedSignatureBox,
} from '@/utils/signaturePlacementUtils';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('dateStripHospitalClock', () => {
  // 22:30 on 31 December 2026 in Rapa Nui; mainland Chile and UTC already read 1 January 2027.
  const HOSPITAL_NEW_YEARS_EVE = '2027-01-01T03:30:00Z';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(HOSPITAL_NEW_YEARS_EVE));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const renderHandoffStrip = (selectedYear: number, selectedMonth: number, selectedDay: number) =>
    render(
      <DateStrip
        selectedYear={selectedYear}
        setSelectedYear={vi.fn()}
        selectedMonth={selectedMonth}
        setSelectedMonth={vi.fn()}
        selectedDay={selectedDay}
        setSelectedDay={vi.fn()}
        currentDateString={`${selectedYear}-${String(selectedMonth + 1).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`}
        daysInMonth={31}
        existingDaysInMonth={[]}
        currentModule="NURSING_HANDOFF"
        navigateDays={vi.fn()}
        role="viewer"
        emailStatus="idle"
        isBackingUp={false}
      />
    );

  describe('date strip uses the hospital day, not the device calendar', () => {
    it('marks the hospital today in a handoff without a clinical day', () => {
      renderHandoffStrip(2026, 11, 31);

      expect(
        screen.getByRole('button', { name: /31 de diciembre de 2026 \(hoy\)/i })
      ).toBeEnabled();
    });

    it('lets a handoff open only up to the hospital tomorrow', () => {
      renderHandoffStrip(2027, 0, 1);

      expect(screen.getByRole('button', { name: /1 de enero de 2027$/i })).toBeEnabled();
      expect(screen.getByRole('button', { name: /2 de enero de 2027$/i })).toBeDisabled();
    });

    it('centers the year menu on the hospital year', () => {
      render(<DateStripYearNavigator selectedYear={2026} setSelectedYear={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Seleccionar año'));

      expect(screen.getByRole('button', { name: '2021' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '2032' })).not.toBeInTheDocument();
    });

    it('highlights the hospital month in the month menu', () => {
      render(<DateStripMonthNavigator selectedMonth={5} onChangeMonth={vi.fn()} />);
      fireEvent.click(screen.getByTitle('Seleccionar mes'));

      expect(screen.getByRole('button', { name: 'Dic' })).toHaveClass('font-semibold');
      expect(screen.getByRole('button', { name: 'Ene' })).not.toHaveClass('font-semibold');
    });
  });
});

describe('DeliveryRoutePopover', () => {
  describe('DeliveryRoutePopover', () => {
    it('closes through the named icon button without saving', async () => {
      const onSave = vi.fn();
      render(<DeliveryRoutePopover onSave={onSave} />);
      fireEvent.click(screen.getByTitle('Vía del parto'));
      const button = await screen.findByRole('button', { name: 'Cerrar' });
      expect(button.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      fireEvent.click(button);
      expect(screen.queryByText('Vía del Parto')).not.toBeInTheDocument();
      expect(onSave).not.toHaveBeenCalled();
    });

    it('opens popover and saves selected route/date', async () => {
      const onSave = vi.fn();

      render(<DeliveryRoutePopover onSave={onSave} />);

      fireEvent.click(screen.getByTitle('Vía del parto'));
      fireEvent.click(await screen.findByRole('button', { name: 'Vaginal' }));
      const dateInput = document.querySelector('input[type="date"]');
      if (!dateInput) {
        throw new Error('Date input not found');
      }
      fireEvent.change(dateInput, { target: { value: '2026-02-15' } });
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

      expect(onSave).toHaveBeenCalledWith('Vaginal', '2026-02-15', undefined);
    });

    it('clears persisted delivery route data', async () => {
      const onSave = vi.fn();

      render(
        <DeliveryRoutePopover deliveryRoute="Cesárea" deliveryDate="2026-02-14" onSave={onSave} />
      );

      fireEvent.click(screen.getByTitle(/Cesárea/i));
      fireEvent.click(await screen.findByTitle('Limpiar'));

      expect(onSave).toHaveBeenCalledWith(undefined, undefined, undefined);
    });

    it('allows saving cesárea without labor classification', async () => {
      const onSave = vi.fn();

      render(<DeliveryRoutePopover onSave={onSave} />);

      fireEvent.click(screen.getByTitle('Vía del parto'));
      fireEvent.click(await screen.findByRole('button', { name: 'Cesárea' }));

      expect(screen.getByText('Trabajo de parto')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

      expect(onSave).toHaveBeenCalledWith('Cesárea', undefined, undefined);
    });

    it('closes on outside click', async () => {
      render(<DeliveryRoutePopover onSave={vi.fn()} />);

      fireEvent.click(screen.getByTitle('Vía del parto'));
      expect(await screen.findByText('Vía del Parto')).toBeInTheDocument();

      fireEvent.mouseDown(document.body);
      expect(screen.queryByText('Vía del Parto')).not.toBeInTheDocument();
    });
  });
});

describe('DeviceBadge', () => {
  describe('DeviceBadge layout', () => {
    it('preserves installation details without an out-of-flow tooltip extending the table', () => {
      const { container } = render(
        <DeviceBadge
          device="VVP#1"
          currentDate="2026-09-04"
          deviceDetails={{ 'VVP#1': { installationDate: '2026-09-02' } }}
        />
      );
      expect(screen.getByText('VVP')).toBeInTheDocument();
      expect(screen.getByTitle('VVP#1 · 3 días · FI: 02-09-2026')).toBeInTheDocument();
      expect(container.querySelector('.absolute')).toBeNull();
    });

    it('keeps the full device name and reports unknown age without inventing a date', () => {
      const { container } = render(<DeviceBadge device="VVP#2" />);
      expect(screen.getByText('VVP#2')).toBeInTheDocument();
      expect(screen.getByTitle('VVP#2 · antigüedad sin registrar')).toBeInTheDocument();
      expect(container.querySelector('[title]')).toHaveAttribute('tabindex', '0');
    });
  });
});

describe('DeviceSelectorKeyboard', () => {
  describe('DeviceSelector keyboard access', () => {
    it.each(['{Enter}', ' '])(
      'opens an empty editor with %s and returns focus on close',
      async key => {
        const user = userEvent.setup();
        render(<DeviceSelector devices={[]} onChange={vi.fn()} />);
        const trigger = screen.getByRole('button', { name: 'Agregar dispositivo' });
        expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await user.tab();
        expect(trigger).toHaveFocus();
        await user.keyboard(key);
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        const menu = await screen.findByRole('dialog', { name: 'Editar dispositivos' });
        expect(
          within(menu).getByRole('button', { name: 'Cerrar editor de dispositivos' })
        ).toHaveFocus();
        await user.keyboard('{Enter}');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(trigger).toHaveFocus();
      }
    );

    it('names the editor with badge text and age, and skips badges in the tab order', async () => {
      const user = userEvent.setup();
      render(
        <>
          <DeviceSelector
            devices={['VVP#1', 'Sonda Nasogástrica']}
            deviceDetails={{ 'VVP#1': { installationDate: '2026-11-06' } }}
            currentDate="2026-11-08"
            onChange={vi.fn()}
          />
          <button>Después</button>
        </>
      );
      await user.tab();
      expect(
        screen.getByRole('button', { name: 'Editar dispositivos: SNG VVP(3d)' })
      ).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Después' })).toHaveFocus();
    });

    it('selects and retires options with keyboard and exposes their current pressed state', async () => {
      const user = userEvent.setup();
      const onConfigChange = vi.fn();
      const onRetireChange = vi.fn();
      render(
        <DeviceSelector
          devices={[]}
          onChange={vi.fn()}
          onConfigChange={onConfigChange}
          onRetireChange={onRetireChange}
          currentDate="2026-11-08"
        />
      );
      await user.tab();
      await user.keyboard('{Enter}');
      const option = await screen.findByRole('button', { name: 'CVC', pressed: false });
      option.focus();
      await user.keyboard('{Enter}');
      (await screen.findByRole('button', { name: 'Confirmar e Instalar' })).focus();
      await user.keyboard('{Enter}');
      expect(onConfigChange).toHaveBeenCalledWith(['CVC'], expect.any(Object));
      const selected = screen.getByRole('button', { name: 'CVC', pressed: true });
      expect(within(selected).queryByRole('button')).not.toBeInTheDocument();
      selected.focus();
      await user.keyboard(' ');
      (await screen.findByRole('button', { name: 'Confirmar Retiro' })).focus();
      await user.keyboard('{Enter}');
      expect(onRetireChange).toHaveBeenCalledWith([], expect.any(Object));
      expect(screen.getByRole('button', { name: 'CVC', pressed: false })).toBeInTheDocument();
    });

    it('names the custom add button and activates it with Space', async () => {
      const user = userEvent.setup();
      render(<DeviceSelector devices={[]} onChange={vi.fn()} />);
      await user.tab();
      await user.keyboard('{Enter}');
      await user.type(await screen.findByPlaceholderText('Otro dispositivo...'), 'Drenaje');
      const add = screen.getByRole('button', { name: 'Agregar dispositivo personalizado' });
      add.focus();
      await user.keyboard(' ');
      expect(
        await screen.findByRole('button', { name: 'Confirmar e Instalar' })
      ).toBeInTheDocument();
    });

    it.each(['{Enter}', ' '])('opens overflow independently with %s', async key => {
      const user = userEvent.setup();
      render(<DeviceSelector devices={['CVC', 'TET', 'SNG', 'LA']} onChange={vi.fn()} />);
      const trigger = screen.getByRole('button', { name: /Editar dispositivos:.*LA/ });
      expect(within(trigger).queryByRole('button')).not.toBeInTheDocument();
      await user.tab();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Ver los 4 dispositivos' })).toHaveFocus();
      await user.keyboard(key);
      expect(screen.getByRole('dialog', { name: 'Dispositivos del paciente' })).toBeInTheDocument();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('dialog', { name: 'Editar dispositivos' })).not.toBeInTheDocument();
    });

    it.each([{ devices: [] }, { devices: ['CVC'] }])(
      'keeps the read-only editor unavailable for %j',
      ({ devices }) => {
        render(<DeviceSelector devices={devices} onChange={vi.fn()} disabled />);
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      }
    );
  });
});

describe('DeviceSelectorOverflow', () => {
  const FOUR_DEVICES = ['TET', 'VVP#1', 'VVP#2', 'VVP#3'];

  // jsdom applies no stylesheet: a badge is off screen when it sits in the print-only wrapper.
  const onScreen = (label: string) => !screen.getByText(label).closest('.hidden');

  describe('DeviceSelector overflow', () => {
    it.each([
      ['read-only', true],
      ['editable', false],
    ])('shows three devices and «+N» for the rest when %s', (_mode, disabled) => {
      render(
        <DeviceSelector
          devices={FOUR_DEVICES}
          onChange={vi.fn()}
          disabled={disabled}
          currentDate="2026-11-08"
        />
      );

      expect(['TET', 'VVP', 'VVP#2'].map(onScreen)).toEqual([true, true, true]);
      // The fourth still prints, but on screen «+1» stands in for it.
      expect(onScreen('VVP#3')).toBe(false);
      expect(screen.getByTestId('device-overflow')).toHaveTextContent('+1');
    });

    it('opens a card with every device without opening the device menu', () => {
      const onChange = vi.fn();
      render(
        <DeviceSelector devices={FOUR_DEVICES} onChange={onChange} currentDate="2026-11-08" />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Ver los 4 dispositivos' }));

      const card = screen.getByRole('dialog', { name: 'Dispositivos del paciente' });
      expect(within(card).getByText('Dispositivos (4)')).toBeInTheDocument();
      expect(within(card).getByText('VVP#3')).toBeInTheDocument();
      expect(within(card).getAllByText(/^(TET|VVP|VVP#2|VVP#3)$/)).toHaveLength(4);
      expect(screen.queryByPlaceholderText(/otro/i)).toBeNull();
      expect(onChange).not.toHaveBeenCalled();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('adds nothing with three devices or fewer', () => {
      render(<DeviceSelector devices={['TET', 'VVP#1', 'VVP#2']} onChange={vi.fn()} disabled />);

      expect(screen.queryByTestId('device-overflow')).toBeNull();
      expect(['TET', 'VVP', 'VVP#2'].map(onScreen)).toEqual([true, true, true]);
    });
  });
});

describe('DischargeModal', () => {
  describe('DischargeModal', () => {
    it('renders the streamlined discharge form without redundant final-state banner before confirming', () => {
      const onConfirm = vi.fn();
      render(
        <DischargeModal
          isOpen={true}
          isEditing={false}
          status="Vivo"
          initialType="Voluntaria"
          initialOtherDetails=""
          initialTime="11:30"
          onStatusChange={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      expect(screen.queryByText('Estado final')).not.toBeInTheDocument();
      expect(screen.getByRole('group', { name: 'Tipo de alta' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /confirmar alta/i }));
      expect(onConfirm).toHaveBeenCalledOnce();
    });

    it('shows validation error when type is Otra without details', () => {
      const onConfirm = vi.fn();

      render(
        <DischargeModal
          isOpen={true}
          isEditing={false}
          status="Vivo"
          initialType="Otra"
          initialOtherDetails=""
          initialTime="10:00"
          onStatusChange={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /confirmar alta/i }));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByText(/Debe especificar el detalle/i)).toBeInTheDocument();
    });

    it('submits payload without dischargeTarget when no clinical crib exists', () => {
      const onConfirm = vi.fn();

      render(
        <DischargeModal
          isOpen={true}
          isEditing={false}
          status="Vivo"
          initialType="Voluntaria"
          initialOtherDetails=""
          initialTime="11:30"
          hasClinicalCrib={false}
          onStatusChange={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /confirmar alta/i }));

      expect(onConfirm).toHaveBeenCalledTimes(1);
      expect(onConfirm).toHaveBeenCalledWith({
        status: 'Vivo',
        type: 'Voluntaria',
        typeOther: undefined,
        time: '11:30',
        movementDate: undefined,
        dischargeTarget: undefined,
      });
    });
  });
});

describe('DraggableSignatureBox', () => {
  const CanvasHarness: React.FC<{ onCanvasClick?: () => void }> = ({ onCanvasClick }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const [box, setBox] = useState<NormalizedSignatureBox>({ x: 40, y: 50, width: 20, height: 10 });

    return (
      <div
        ref={containerRef}
        data-testid="stage"
        onClick={onCanvasClick}
        style={{ width: 500, height: 500 }}
      >
        <DraggableSignatureBox
          kind="signature"
          imageUrl="blob:sig"
          alt="Firma arrastrable"
          label="Firma"
          box={box}
          containerRef={containerRef}
          onChange={setBox}
          testId="drag-box"
        />
      </div>
    );
  };

  const InlineHarness: React.FC = () => {
    const [transform, setTransform] = useState<InlineSignatureTransform>({
      x: 0,
      y: 0,
      height: 32,
    });
    return (
      <DraggableInlineSignatureItem
        kind="stamp"
        imageUrl="blob:stamp"
        alt="Timbre inline"
        label="Timbre"
        transform={transform}
        onChange={setTransform}
      />
    );
  };

  describe('DraggableSignatureBox & DraggableInlineSignatureItem', () => {
    afterEach(() => {
      cleanup();
    });

    it('moves and resizes DraggableSignatureBox via pointer drag without triggering parent canvas click', () => {
      const onCanvasClick = vi.fn();
      render(<CanvasHarness onCanvasClick={onCanvasClick} />);
      const stage = screen.getByTestId('stage');
      stage.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 500,
          height: 500,
          right: 500,
          bottom: 500,
          x: 0,
          y: 0,
          toJSON: () => {},
        }) as DOMRect;

      const box = screen.getByTestId('drag-box');
      // Drag box +50px right (+10%) and -25px up (-5%)
      fireEvent.pointerDown(box, { pointerId: 1, clientX: 200, clientY: 250 });
      fireEvent.pointerMove(box, { pointerId: 1, clientX: 250, clientY: 225 });
      fireEvent.pointerUp(box, { pointerId: 1, clientX: 250, clientY: 225 });
      fireEvent.click(box);

      expect(box).toHaveStyle({ left: '50%', top: '45%' });
      expect(onCanvasClick).not.toHaveBeenCalled();

      // Resize via bottom-right corner handle (+50px right = +10% width, +25px down = +5% height)
      const seHandle = screen.getByLabelText(/esquina inferior derecha/i);
      fireEvent.pointerDown(seHandle, { pointerId: 2, clientX: 350, clientY: 275 });
      fireEvent.pointerMove(seHandle, { pointerId: 2, clientX: 400, clientY: 300 });
      fireEvent.pointerUp(seHandle, { pointerId: 2, clientX: 400, clientY: 300 });

      expect(box).toHaveStyle({ width: '30%', height: '15%' });
    });

    it('moves and resizes DraggableInlineSignatureItem smoothly with mouse drag', () => {
      render(<InlineHarness />);
      const group = screen.getByRole('group', { name: /Timbre/i });

      fireEvent.pointerDown(group, { pointerId: 1, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(group, { pointerId: 1, clientX: 140, clientY: 85 });
      fireEvent.pointerUp(group, { pointerId: 1, clientX: 140, clientY: 85 });
      expect(group).toHaveStyle({ transform: 'translate(40px, -15px)' });

      const resizeHandle = screen.getByLabelText('Cambiar tamaño de Timbre');
      fireEvent.pointerDown(resizeHandle, { pointerId: 2, clientX: 140, clientY: 120 });
      fireEvent.pointerMove(resizeHandle, { pointerId: 2, clientX: 140, clientY: 144 });
      fireEvent.pointerUp(resizeHandle, { pointerId: 2, clientX: 140, clientY: 144 });
      expect(group).toHaveStyle({ height: '56px' });
    });

    it('supports keyboard move/resize on DraggableInlineSignatureItem and focuses DraggableSignatureBox on tap', () => {
      render(<InlineHarness />);
      const group = screen.getByRole('group', { name: /Timbre/i });
      expect(group).toHaveAttribute('tabindex', '0');

      fireEvent.keyDown(group, { key: 'ArrowRight' });
      fireEvent.keyDown(group, { key: 'ArrowUp', shiftKey: true });
      fireEvent.keyDown(group, { key: '+' });
      expect(group).toHaveStyle({ transform: 'translate(4px, -12px)', height: '36px' });

      cleanup();
      render(<CanvasHarness />);
      const box = screen.getByTestId('drag-box');
      const stage = screen.getByTestId('stage');
      stage.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 500,
          height: 500,
          right: 500,
          bottom: 500,
          x: 0,
          y: 0,
          toJSON: () => {},
        }) as DOMRect;
      fireEvent.pointerDown(box, { pointerId: 3, clientX: 100, clientY: 100 });
      expect(document.activeElement).toBe(box);
    });
  });
});

describe('FittedOverlayText', () => {
  const NAME = 'Ana María Josefa Valentina Del Sagrado Corazón de la Fuente';

  // jsdom has no layout: give the field and its text the widths a browser would measure.
  const stubLayout = ({ field, text }: { field: number; text: number }) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(field);
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(text);
    const computedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
      const style = computedStyle(element);
      const fontSize = (element as HTMLElement).style.fontSize || '14px';
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'fontSize') return fontSize;
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
  };

  const renderName = () =>
    render(
      <FittedOverlayText
        text={NAME}
        className="absolute text-sm"
        style={{ left: '16.27%', top: '17.12%' }}
        width="36.93%"
      />
    );

  describe('FittedOverlayText', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('shrinks a name wider than its field so it stays on one line inside it', () => {
      stubLayout({ field: 266, text: 420 });
      renderName();

      const name = screen.getByText(NAME);
      expect(name).toHaveStyle({ width: '36.93%' });
      expect(name).toHaveClass('whitespace-nowrap');
      expect(name.style.fontSize).toBe('8.8px');
    });

    it('keeps the base size when the name fits', () => {
      stubLayout({ field: 266, text: 200 });
      renderName();

      expect(screen.getByText(NAME).style.fontSize).toBe('');
    });
  });
});
