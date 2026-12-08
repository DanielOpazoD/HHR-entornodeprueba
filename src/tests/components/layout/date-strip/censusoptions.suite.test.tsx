// @vitest-environment jsdom
import { CensusOptionsMenu } from '@/components/layout/date-strip/CensusOptionsMenu';
import { DateStripQuickActions } from '@/components/layout/date-strip/DateStripQuickActions';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it, vi } from 'vitest';

describe('CensusOptionsMenu', () => {
  describe('CensusOptionsMenu', () => {
    it('closes when Shift+Tab returns to the trigger without breaking click-to-close', async () => {
      const user = userEvent.setup();
      render(
        <CensusOptionsMenu>
          <button data-census-menu-action>Buscar</button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.click(trigger);
      await user.tab({ shift: true });
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await user.click(trigger);
      await user.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('focuses the first enabled action and closes when Tab leaves the options', async () => {
      const user = userEvent.setup();
      render(
        <>
          <CensusOptionsMenu>
            <button disabled data-census-menu-action>
              Esperar
            </button>
            <button data-census-menu-action>Buscar</button>
            <button data-census-menu-action>Laboratorio</button>
          </CensusOptionsMenu>
          <button>Después</button>
        </>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.tab();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('button', { name: 'Buscar' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Laboratorio' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await user.tab();
      expect(screen.getByRole('button', { name: 'Después' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('does not steal focus for Escape bubbling from an owned dialog portal', async () => {
      const user = userEvent.setup();
      function DialogOwner() {
        const [open, setOpen] = useState(false);
        return (
          <>
            <button data-census-menu-action onClick={() => setOpen(true)}>
              Abrir
            </button>
            {open &&
              createPortal(
                <div role="dialog">
                  <button>Dentro del visor</button>
                </div>,
                document.body
              )}
          </>
        );
      }
      render(
        <CensusOptionsMenu>
          <DialogOwner />
        </CensusOptionsMenu>
      );
      await user.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
      await user.click(screen.getByRole('button', { name: 'Abrir' }));
      const dialogButton = screen.getByRole('button', { name: 'Dentro del visor' });
      await user.click(dialogButton);
      await user.keyboard('{Escape}');
      expect(dialogButton).toHaveFocus();
    });

    it('closes with Escape and restores trigger focus', () => {
      render(
        <CensusOptionsMenu>
          <button data-census-menu-action>Buscar</button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Buscar' }), { key: 'Escape' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(trigger).toHaveFocus();
    });

    it('closes for a portaled action without unmounting its opened dialog', () => {
      function Fixture() {
        const [target, setTarget] = useState<HTMLDivElement | null>(null);
        const [open, setOpen] = useState(false);
        return (
          <>
            <CensusOptionsMenu>
              <div ref={setTarget} />
            </CensusOptionsMenu>
            {target &&
              createPortal(
                <button data-census-menu-action onClick={() => setOpen(true)}>
                  Abrir
                </button>,
                target
              )}
            {open && createPortal(<div role="dialog">Visor</div>, document.body)}
          </>
        );
      }
      render(<Fixture />);
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('dialog')).toBeVisible();
    });

    it('keeps disabled options inert and closes on outside click', () => {
      render(
        <CensusOptionsMenu>
          <button disabled data-census-menu-action>
            Esperar
          </button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Esperar' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.mouseDown(document.body);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });
  });
});

describe('DateStripQuickActions', () => {
  // The authenticated shell hands the date strip the MMRAD viewer from features/radiology.
  const RadiologyViewer = ({
    isOpen,
    patients,
  }: {
    isOpen: boolean;
    patients: Array<{ rut: string; patientName: string }>;
  }) =>
    isOpen ? <div>Radiology Viewer {patients[0]?.patientName ?? patients[0]?.rut}</div> : null;

  describe('DateStripQuickActions', () => {
    const patients = [
      {
        bedId: 'R1',
        label: 'R1 · Juan Perez',
        patientName: 'Juan Perez',
        rut: '11.111.111-1',
        diagnosis: 'Neumonia',
        age: '66',
        birthDate: '1960-01-02',
        admissionDate: '2026-03-31',
      },
    ];

    it('does not mount radiology viewer until the quick action is opened', async () => {
      render(
        <DateStripQuickActions
          censusQuickActionPatients={patients}
          radiologyViewer={RadiologyViewer}
        />
      );

      expect(screen.queryByText(/Radiology Viewer/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /indicaciones/i })).not.toBeInTheDocument();
      expect(screen.getByTitle('Radiología / Imagenología')).toHaveClass(
        'border-slate-200',
        'bg-slate-50',
        'text-slate-600'
      );

      fireEvent.click(screen.getByTitle('Radiología / Imagenología'));

      expect(await screen.findByText(/Radiology Viewer Juan Perez/i)).toBeInTheDocument();
    });

    it('keeps MMRAD as a loading placeholder until the shell hands it the viewer', () => {
      render(<DateStripQuickActions censusQuickActionPatients={patients} />);

      expect(screen.queryByTitle('Radiología / Imagenología')).not.toBeInTheDocument();
      expect(screen.getByTitle('MMRAD (cargando...)')).toBeDisabled();
    });

    it('defers feature quick actions during startup and filters patients before invoking them', async () => {
      vi.useFakeTimers();
      const renderFeatureQuickActions = vi.fn(() => <div>Feature quick actions</div>);

      try {
        render(
          <DateStripQuickActions
            censusQuickActionPatients={[
              ...patients,
              {
                bedId: 'R2',
                label: 'R2 · incompleto',
                patientName: '',
                rut: '22.222.222-2',
                diagnosis: 'Sin nombre',
                age: '45',
                birthDate: '1981-02-03',
                admissionDate: '2026-04-01',
              },
              {
                bedId: 'R3',
                label: 'R3 · sin rut',
                patientName: 'Paciente sin rut',
                rut: '',
                diagnosis: 'Sin rut',
                age: '39',
                birthDate: '1987-04-10',
                admissionDate: '2026-04-02',
              },
            ]}
            renderFeatureQuickActions={renderFeatureQuickActions}
          />
        );

        expect(renderFeatureQuickActions).not.toHaveBeenCalled();
        expect(screen.getByTitle('Lab (cargando...)')).toBeInTheDocument();

        await act(async () => {
          vi.advanceTimersByTime(1200);
        });

        expect(renderFeatureQuickActions).toHaveBeenCalledWith(patients);
        expect(screen.getByText('Feature quick actions')).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('hides radiology and lab actions when clinical quick actions are disabled', () => {
      const renderFeatureQuickActions = vi.fn(() => <div>Feature quick actions</div>);

      render(
        <DateStripQuickActions
          onOpenBedManager={vi.fn()}
          censusQuickActionPatients={patients}
          radiologyViewer={RadiologyViewer}
          renderFeatureQuickActions={renderFeatureQuickActions}
          hideClinicalQuickActions
        />
      );

      expect(screen.getByTitle('Bloqueo de camas')).toBeInTheDocument();
      expect(screen.queryByTitle('Radiología / Imagenología')).not.toBeInTheDocument();
      expect(screen.queryByText('Feature quick actions')).not.toBeInTheDocument();
      expect(renderFeatureQuickActions).not.toHaveBeenCalled();
    });
  });
});
