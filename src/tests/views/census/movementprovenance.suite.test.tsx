// @vitest-environment jsdom
import { BaseModal } from '@/components/shared/BaseModal';
import { MovementProvenanceBadge } from '@/features/census/components/MovementProvenanceBadge';
import { PatientActionMenu } from '@/features/census/components/patient-row/PatientActionMenu';
import { PatientActionMenuPanel } from '@/features/census/components/patient-row/PatientActionMenuPanel';
import { PatientEmptyCell } from '@/features/census/components/patient-row/PatientEmptyCell';
import { PatientRowMenuPortal } from '@/features/census/components/patient-row/PatientRowMenuPortal';
import { resolveMovementProvenancePresentation } from '@/features/census/controllers/movementProvenancePresentationController';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Trash2 } from 'lucide-react';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('movementProvenancePresentation', () => {
  const localStamp = (iso: string): string => {
    const stamp = calendarStampInClinicalTimeZone(new Date(iso));
    return `${stamp.iso.split('-').reverse().join('-')} ${stamp.hhmm}`;
  };

  describe('movement provenance presentation', () => {
    it('presents an authoritative Gestión de Camas movement without exposing raw payloads', () => {
      const classifiedAt = '2026-07-14T18:20:00.000Z';
      const presentation = resolveMovementProvenancePresentation({
        source: 'gestion_camas',
        lineageId: 'movement-1',
        classifiedAt,
        classifiedBy: 'Enfermera Uno',
        syncRunId: 'run-1',
      });

      expect(presentation).toEqual({
        label: 'Egreso estad.',
        title: 'Egreso estadístico confirmado en Eloísa',
        tone: 'teal',
        icon: 'verified',
      });
      expect(JSON.stringify(presentation)).not.toContain(classifiedAt);
      expect(JSON.stringify(presentation)).not.toContain('run-1');
      expect(JSON.stringify(presentation)).not.toContain('Enfermera Uno');
    });

    it('renders a compact accessible badge for a reclassification', () => {
      const classifiedAt = '2026-07-14T19:10:00.000Z';
      render(
        <MovementProvenanceBadge
          provenance={{
            source: 'reclassified',
            lineageId: 'movement-1',
            classifiedAt,
            classifiedBy: 'Enfermera Dos',
            previousMovementId: 'movement-1',
            previousClassification: 'discharge',
          }}
        />
      );

      expect(screen.getByTestId('movement-provenance')).toHaveTextContent('Reclasif.');
      expect(
        screen.getByLabelText(
          `Reclasificado desde alta domicilio · Enfermera Dos · ${localStamp(classifiedAt)}`
        )
      ).toBeInTheDocument();
    });

    it('turns an authoritative badge into an accessible download action', () => {
      const onClick = vi.fn();
      render(
        <MovementProvenanceBadge
          provenance={{
            source: 'gestion_camas',
            lineageId: 'movement-1',
            classifiedAt: '2026-07-14T18:20:00.000Z',
            syncRunId: 'run-1',
          }}
          onClick={onClick}
        />
      );

      const action = screen.getByRole('button', { name: /Descargar PDF del egreso/i });
      expect(action).toHaveTextContent('Egreso');
      expect(action).toHaveAttribute('title', 'Descargar PDF del egreso');
      action.click();
      expect(onClick).toHaveBeenCalledOnce();
    });

    it('omits an invalid classification timestamp instead of displaying raw text', () => {
      const presentation = resolveMovementProvenancePresentation({
        source: 'manual',
        lineageId: 'movement-2',
        classifiedAt: 'invalid-date',
      });

      expect(presentation.title).toBe('Registrado manualmente en HHR');
    });

    it('does not mislabel legacy movements as manual', () => {
      const presentation = resolveMovementProvenancePresentation();

      expect(presentation.label).toBe('');
      expect(presentation.title).toContain('Origen no registrado');
    });
  });
});

describe('PatientActionMenu', () => {
  const MenuWithModal = () => {
    const [isOpen, setIsOpen] = useState(false);
    return (
      <>
        <PatientActionMenu
          isBlocked={false}
          onAction={() => setIsOpen(true)}
          onViewDemographics={vi.fn()}
          onViewHistory={() => setIsOpen(true)}
        />
        <BaseModal isOpen={isOpen} onClose={() => setIsOpen(false)} title="Acción de prueba">
          <input aria-label="Dato de prueba" />
        </BaseModal>
      </>
    );
  };

  describe('PatientActionMenu', () => {
    it('shows an anchored loading state while the actions menu code loads', () => {
      render(
        <table>
          <tbody>
            <tr>
              <td>
                <PatientActionMenu
                  isBlocked={false}
                  onAction={vi.fn()}
                  onViewDemographics={vi.fn()}
                />
              </td>
            </tr>
          </tbody>
        </table>
      );

      fireEvent.click(screen.getByTitle('Acciones'));

      const loadingState = screen.getByRole('status');
      expect(loadingState).toHaveTextContent('Cargando acciones…');
      expect(loadingState.closest('[data-testid="patient-row-menu-portal"]')).toHaveProperty(
        'parentElement',
        document.body
      );

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('keeps the demographics icon visible for specialist access without opening demographics', () => {
      const onViewDemographics = vi.fn();

      render(
        <PatientActionMenu
          isBlocked={false}
          readOnly={true}
          accessProfile="specialist"
          hasClinicalDocument={true}
          isNewAdmission={false}
          onAction={vi.fn()}
          onViewDemographics={onViewDemographics}
          onViewClinicalDocuments={vi.fn()}
          onViewExamRequest={vi.fn()}
          onViewImagingRequest={vi.fn()}
        />
      );

      const demographicsButton = screen.getByTitle('Datos del Paciente');
      expect(demographicsButton).toBeInTheDocument();

      fireEvent.click(demographicsButton);
      expect(onViewDemographics).not.toHaveBeenCalled();
    });

    it('does not render the actions trigger when the row has no patient identity yet', () => {
      render(
        <PatientActionMenu
          isBlocked={false}
          readOnly={false}
          hasPatientIdentity={false}
          hasClinicalDocument={false}
          isNewAdmission={false}
          onAction={vi.fn()}
          onViewDemographics={vi.fn()}
        />
      );

      expect(screen.queryByTitle('Acciones')).not.toBeInTheDocument();
    });
    it('opens by keyboard and restores its trigger on Escape and outside close', async () => {
      const user = userEvent.setup();
      render(<MenuWithModal />);
      const trigger = screen.getByRole('button', { name: 'Acciones' });
      expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      trigger.focus();
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('menuitem', { name: 'Ver Historial' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await user.tab();
      expect(screen.getByRole('menuitem', { name: 'Limpiar' })).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await user.keyboard('{Enter}');
      expect(await screen.findByRole('menuitem', { name: 'Ver Historial' })).toHaveFocus();
      await user.click(document.body);
      expect(trigger).toHaveFocus();
      await user.keyboard('{Enter}');
      const demographics = screen.getByRole('button', { name: 'Datos del Paciente' });
      await user.click(demographics);
      expect(demographics).toHaveFocus();
    });

    it.each(['Ver Historial', 'Dar de Alta'])(
      'restores the row trigger after the %s modal closes',
      async name => {
        const user = userEvent.setup();
        render(<MenuWithModal />);
        const trigger = screen.getByRole('button', { name: 'Acciones' });
        trigger.focus();
        await user.keyboard('{Enter}');
        const item = await screen.findByRole('menuitem', { name });
        item.focus();
        await user.keyboard('{Enter}');
        expect(screen.getByRole('textbox', { name: 'Dato de prueba' })).toHaveFocus();
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        await user.keyboard('{Escape}');
        expect(trigger).toHaveFocus();
      }
    );
  });
});

describe('PatientActionMenuPanel', () => {
  describe('PatientActionMenuPanel', () => {
    it('does not render when closed', () => {
      const { container } = render(
        <PatientActionMenuPanel
          anchorRef={{ current: null }}
          isOpen={false}
          binding={{
            align: 'top',
            isBlocked: false,
            readOnly: false,
            showCmaAction: true,
            indicators: {
              hasClinicalDocument: false,
              isNewAdmission: false,
            },
            availability: {
              showDemographicsAction: true,
              showMenuTrigger: true,
              showHistoryAction: true,
              showUtilityActions: true,
              showClinicalSection: true,
              showBuiltInClinicalActions: true,
              showClinicalDocumentsAction: true,
              showExamRequestAction: true,
              showImagingRequestAction: true,
            },
          }}
          utilityActions={[]}
          onClose={vi.fn()}
          onAction={vi.fn()}
          onViewHistory={vi.fn()}
        />
      );

      expect(container.firstChild).toBeNull();
    });

    it('renders history, utility actions and clinical management actions', () => {
      const onClose = vi.fn();
      const onAction = vi.fn();
      const onViewHistory = vi.fn();

      render(
        <PatientActionMenuPanel
          anchorRef={{ current: null }}
          isOpen={true}
          binding={{
            align: 'bottom',
            isBlocked: false,
            readOnly: false,
            showCmaAction: true,
            indicators: {
              hasClinicalDocument: true,
              isNewAdmission: true,
            },
            availability: {
              showDemographicsAction: true,
              showMenuTrigger: true,
              showHistoryAction: true,
              showUtilityActions: true,
              showClinicalSection: true,
              showBuiltInClinicalActions: true,
              showClinicalDocumentsAction: true,
              showExamRequestAction: true,
              showImagingRequestAction: true,
            },
          }}
          utilityActions={[
            {
              action: 'clear',
              label: 'Limpiar',
              title: 'Borrar datos',
              icon: Trash2,
              iconClassName: 'x',
              visibleWhenBlocked: true,
            },
          ]}
          onClose={onClose}
          onAction={onAction}
          onViewHistory={onViewHistory}
        />
      );

      fireEvent.click(screen.getByText('Ver Historial'));
      expect(onViewHistory).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByText('Limpiar'));
      expect(onAction).toHaveBeenCalledWith('clear');

      fireEvent.click(screen.getByText('Dar de Alta'));
      expect(onAction).toHaveBeenCalledWith('discharge');

      fireEvent.click(screen.getByText('Trasladar'));
      expect(onAction).toHaveBeenCalledWith('transfer');

      fireEvent.click(screen.getByText('Egreso CMA'));
      expect(onAction).toHaveBeenCalledWith('cma');
      expect(screen.queryByText('Documentos Clínicos')).not.toBeInTheDocument();
      expect(screen.queryByText('Solicitud Exámenes')).not.toBeInTheDocument();
      expect(screen.queryByText('Solicitud de Imágenes')).not.toBeInTheDocument();

      expect(screen.getByTestId('patient-row-menu-portal').parentElement).toBe(document.body);
      fireEvent.mouseDown(document.body);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('returns null when the classic panel has no remaining actions to show', () => {
      const { container } = render(
        <PatientActionMenuPanel
          anchorRef={{ current: null }}
          isOpen={true}
          binding={{
            align: 'bottom',
            isBlocked: false,
            readOnly: true,
            showCmaAction: false,
            accessProfile: 'specialist',
            indicators: {
              hasClinicalDocument: true,
              isNewAdmission: false,
            },
            availability: {
              showDemographicsAction: false,
              showMenuTrigger: true,
              showHistoryAction: false,
              showUtilityActions: false,
              showClinicalSection: true,
              showBuiltInClinicalActions: false,
              showClinicalDocumentsAction: true,
              showExamRequestAction: true,
              showImagingRequestAction: true,
            },
          }}
          utilityActions={[]}
          onClose={vi.fn()}
          onAction={vi.fn()}
          onViewHistory={vi.fn()}
        />
      );

      expect(container.firstChild).toBeNull();
    });

    describe('paciente no válido', () => {
      const binding = {
        align: 'bottom' as const,
        isBlocked: false,
        readOnly: false,
        showCmaAction: true,
        indicators: { hasClinicalDocument: false, isNewAdmission: false },
        availability: {
          showDemographicsAction: true,
          showMenuTrigger: true,
          showHistoryAction: true,
          showUtilityActions: true,
          showClinicalSection: true,
          showBuiltInClinicalActions: true,
          showClinicalDocumentsAction: true,
          showExamRequestAction: true,
          showImagingRequestAction: true,
        },
      };
      const clear = {
        action: 'clear' as const,
        label: 'Limpiar',
        title: 'Borrar datos',
        icon: Trash2,
        iconClassName: 'x',
        visibleWhenBlocked: true,
      };
      const renderPanel = (canMarkInvalid: boolean, utilityActions = [clear]) => {
        const onAction = vi.fn();
        render(
          <PatientActionMenuPanel
            anchorRef={{ current: null }}
            isOpen={true}
            binding={binding}
            utilityActions={utilityActions}
            canMarkInvalid={canMarkInvalid}
            onClose={vi.fn()}
            onAction={onAction}
            onViewHistory={vi.fn()}
          />
        );
        return onAction;
      };

      it('offers the option for an Eloísa episode to whoever may clear the bed', () => {
        const onAction = renderPanel(true);

        fireEvent.click(screen.getByRole('menuitem', { name: 'Paciente no válido' }));

        expect(onAction).toHaveBeenCalledWith('invalid');
      });

      it('hides it without an Eloísa episode or without permission to clear', () => {
        renderPanel(false);
        expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).toBeNull();
      });

      it('hides it when the person cannot clear the bed', () => {
        renderPanel(true, []);
        expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).toBeNull();
      });
    });
  });
});

describe('PatientEmptyCell', () => {
  describe('PatientEmptyCell', () => {
    it('renders default marker and base styles', () => {
      const { container } = render(
        <table>
          <tbody>
            <tr>
              <PatientEmptyCell tdClassName="w-20" />
            </tr>
          </tbody>
        </table>
      );

      expect(container.querySelector('td')).toHaveClass('w-20');
      expect(screen.getByText('-')).toBeInTheDocument();
    });

    it('supports custom marker and content classes', () => {
      render(
        <table>
          <tbody>
            <tr>
              <PatientEmptyCell tdClassName="w-20" contentClassName="p-1" marker="N/A" />
            </tr>
          </tbody>
        </table>
      );

      const marker = screen.getByText('N/A');
      expect(marker).toBeInTheDocument();
      expect(marker).toHaveClass('p-1');
    });
  });
});

describe('PatientRowMenuPortal', () => {
  describe('PatientRowMenuPortal', () => {
    it('skips disabled items when focusing an opened menu', () => {
      render(
        <PatientRowMenuPortal anchorRef={createRef<HTMLDivElement>()} align="top" onClose={vi.fn()}>
          <button disabled>Disabled</button>
          <button aria-disabled="true">Unavailable</button>
          <button>Enabled</button>
        </PatientRowMenuPortal>
      );
      expect(screen.getByRole('button', { name: 'Enabled' })).toHaveFocus();
    });

    it('escapes table overflow, preserves inside clicks and closes on outside click, Escape and scroll', () => {
      const anchorRef = createRef<HTMLDivElement>();
      const onClose = vi.fn();
      const onAction = vi.fn();
      const { container } = render(
        <div style={{ overflowX: 'auto' }}>
          <div ref={anchorRef}>Anchor</div>
          <PatientRowMenuPortal anchorRef={anchorRef} align="top" onClose={onClose}>
            <button onClick={onAction}>Action</button>
          </PatientRowMenuPortal>
        </div>
      );
      const panel = screen.getByTestId('patient-row-menu-portal');
      expect(panel.parentElement).toBe(document.body);
      expect(container.contains(panel)).toBe(false);
      fireEvent.mouseDown(screen.getByText('Action'));
      fireEvent.click(screen.getByText('Action'));
      fireEvent.mouseDown(anchorRef.current!);
      fireEvent.scroll(panel);
      expect(onAction).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.mouseDown(document.body);
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.scroll(container);
      expect(onClose).toHaveBeenCalledTimes(3);
    });

    it.each(['top', 'bottom'] as const)(
      'keeps the %s-aligned menu inside the viewport',
      async align => {
        const anchor = document.createElement('div');
        anchor.getBoundingClientRect = () =>
          ({
            top: 9999,
            bottom: 10020,
            right: 9999,
          }) as DOMRect;
        render(
          <PatientRowMenuPortal anchorRef={{ current: anchor }} align={align} onClose={vi.fn()}>
            Menu
          </PatientRowMenuPortal>
        );
        await waitFor(() => {
          const panel = screen.getByTestId('patient-row-menu-portal');
          expect(parseFloat(panel.style.left)).toBeLessThan(window.innerWidth);
          expect(parseFloat(panel.style.top)).toBeLessThan(window.innerHeight);
          expect(parseFloat(panel.style.left)).toBeGreaterThanOrEqual(8);
          expect(parseFloat(panel.style.top)).toBeGreaterThanOrEqual(8);
        });
      }
    );
  });
});
