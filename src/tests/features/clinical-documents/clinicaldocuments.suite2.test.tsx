// @vitest-environment jsdom
import { buildDocument } from './useClinicalDocumentWorkspaceBootstrap.fixtures';
import { ClinicalDocumentsSidebar } from '@/features/clinical-documents/components/ClinicalDocumentsSidebar';
import { ClinicalUpdateDateTimeHeader } from '@/features/clinical-documents/components/ClinicalUpdateDateTimeHeader';
import { InlineEditableTitle } from '@/features/clinical-documents/components/InlineEditableTitle';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

describe('ClinicalDocumentsSidebar.history', () => {
  describe('ClinicalDocumentsSidebar version history', () => {
    it('restores one section from a version history snapshot', () => {
      const document = {
        ...buildDocument(),
        currentVersion: 2,
        versionHistory: [
          {
            version: 2,
            savedAt: '2026-04-24T10:00:00.000Z',
            savedBy: {
              uid: 'u1',
              email: 'doctor@test.com',
              displayName: 'Doctor Test',
              role: 'doctor_urgency',
            },
            reason: 'manual' as const,
            changedSectionIds: ['evolucion'],
            sectionSnapshots: [
              {
                sectionId: 'evolucion',
                title: 'Evolución clínica',
                content: 'Texto anterior de evolución.',
                order: 1,
              },
            ],
          },
          {
            version: 1,
            savedAt: '2026-04-24T09:00:00.000Z',
            savedBy: {
              uid: 'u1',
              email: 'doctor@test.com',
              displayName: 'Doctor Test',
              role: 'doctor_urgency',
            },
            reason: 'manual' as const,
            sectionSnapshots: [
              {
                sectionId: 'evolucion',
                title: 'Evolución clínica',
                content: 'Texto base de evolución.',
                order: 1,
              },
            ],
          },
        ],
      };
      const onRestoreVersionSection = vi.fn();

      render(
        <ClinicalDocumentsSidebar
          canEdit={true}
          canDelete={false}
          readOnlyMessage={null}
          patientName="Paciente Test"
          templates={[{ id: 'epicrisis', name: 'Epicrisis' }]}
          selectedTemplateId="epicrisis"
          onSelectTemplate={() => {}}
          onCreateDocument={() => {}}
          documents={[document]}
          selectedDocumentId={document.id}
          onSelectDocument={() => {}}
          onDuplicateDocument={() => {}}
          onDeleteDocument={() => {}}
          onRestoreVersionSection={onRestoreVersionSection}
        />
      );

      fireEvent.click(screen.getByTitle(/ver historial de versiones/i));
      fireEvent.click(screen.getByRole('button', { name: /restaurar evolución clínica/i }));

      expect(onRestoreVersionSection).toHaveBeenCalledWith({
        sectionId: 'evolucion',
        title: 'Evolución clínica',
        content: 'Texto anterior de evolución.',
      });
    });

    it('does not show section-level changes when the latest version has no comparable snapshot', () => {
      const document = {
        ...buildDocument(),
        currentVersion: 2,
        sections: [
          {
            id: 'evolucion',
            title: 'Evolución clínica',
            content: 'Contenido actual recuperable.',
            order: 1,
          },
        ],
        versionHistory: [
          {
            version: 2,
            savedAt: '2026-04-25T09:40:00.000Z',
            savedBy: {
              uid: 'u1',
              email: 'doctor@test.com',
              displayName: 'Doctor Test',
              role: 'doctor_urgency',
            },
            reason: 'autosave' as const,
          },
        ],
      };

      render(
        <ClinicalDocumentsSidebar
          canEdit={true}
          canDelete={false}
          readOnlyMessage={null}
          patientName="Paciente Test"
          templates={[{ id: 'epicrisis', name: 'Epicrisis' }]}
          selectedTemplateId="epicrisis"
          onSelectTemplate={() => {}}
          onCreateDocument={() => {}}
          documents={[document]}
          selectedDocumentId={document.id}
          onSelectDocument={() => {}}
          onDuplicateDocument={() => {}}
          onDeleteDocument={() => {}}
        />
      );

      fireEvent.click(screen.getByTitle(/ver historial de versiones/i));

      expect(screen.queryByText('Cambios')).not.toBeInTheDocument();
      expect(screen.queryByText('Evolución clínica')).not.toBeInTheDocument();
      expect(screen.queryByText(/versión sin detalle por sección/i)).not.toBeInTheDocument();
    });
  });
});

describe('ClinicalUpdateDateTimeHeader', () => {
  describe('ClinicalUpdateDateTimeHeader', () => {
    it('renders date in DD/MM/YYYY display format with time', () => {
      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="s-1"
          date="2026-04-17"
          time="08:30"
          canEdit={false}
        />
      );

      expect(screen.getByText(/17\/04\/2026, 08:30/)).toBeInTheDocument();
    });

    it('passes through malformed dates unchanged and omits the comma separator when time is missing', () => {
      render(<ClinicalUpdateDateTimeHeader sectionId="s-1" date="not-iso" canEdit={false} />);

      expect(screen.getByText('not-iso')).toBeInTheDocument();
    });

    it('renders an empty span when neither date nor time are provided', () => {
      const { container } = render(
        <ClinicalUpdateDateTimeHeader sectionId="s-1" canEdit={false} />
      );

      const span = container.querySelector('span');
      expect(span?.textContent).toBe('');
    });

    it('does not switch to edit mode when canEdit is false', () => {
      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="s-1"
          date="2026-04-17"
          time="08:30"
          canEdit={false}
        />
      );

      fireEvent.click(screen.getByText(/17\/04\/2026/));
      expect(screen.queryByDisplayValue('2026-04-17')).not.toBeInTheDocument();
    });

    it('switches to edit mode on click when canEdit, and fires onPatchDate and onPatchTime', () => {
      const onPatchDate = vi.fn();
      const onPatchTime = vi.fn();

      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="s-42"
          date="2026-04-17"
          time="08:30"
          canEdit
          onPatchDate={onPatchDate}
          onPatchTime={onPatchTime}
        />
      );

      fireEvent.click(screen.getByText(/17\/04\/2026/));

      const dateInput = screen.getByDisplayValue('2026-04-17') as HTMLInputElement;
      fireEvent.change(dateInput, { target: { value: '2026-04-18' } });
      expect(onPatchDate).toHaveBeenCalledWith('s-42', '2026-04-18');

      const timeInput = screen.getByDisplayValue('08:30') as HTMLInputElement;
      fireEvent.change(timeInput, { target: { value: '09:15' } });
      expect(onPatchTime).toHaveBeenCalledWith('s-42', '09:15');
    });

    it('returns to display mode on blur', () => {
      render(
        <ClinicalUpdateDateTimeHeader sectionId="s-1" date="2026-04-17" time="08:30" canEdit />
      );

      fireEvent.click(screen.getByText(/17\/04\/2026/));
      const dateInput = screen.getByDisplayValue('2026-04-17');

      fireEvent.blur(dateInput);

      expect(screen.queryByDisplayValue('2026-04-17')).not.toBeInTheDocument();
      expect(screen.getByText(/17\/04\/2026/)).toBeInTheDocument();
    });
    it.each(['{Enter}', ' '])('opens date/time editing with %s after tabbing', async key => {
      const user = userEvent.setup();
      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="synthetic-section"
          date="2026-04-17"
          time="08:30"
          canEdit
        />
      );
      await user.tab();
      expect(screen.getByRole('button', { name: /Editar fecha y hora/ })).toHaveFocus();
      await user.keyboard(key);
      expect(screen.getByLabelText('Fecha')).toHaveFocus();
      await user.tab();
      expect(screen.getByLabelText('Hora')).toHaveFocus();
    });

    it('labels both date and time fields and preserves their section when editing', async () => {
      const user = userEvent.setup();
      const onPatchDate = vi.fn();
      const onPatchTime = vi.fn();
      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="synthetic-section"
          date="2026-04-17"
          time="08:30"
          canEdit
          onPatchDate={onPatchDate}
          onPatchTime={onPatchTime}
        />
      );
      await user.click(screen.getByText('17/04/2026, 08:30'));
      fireEvent.change(screen.getByLabelText('Fecha'), { target: { value: '2026-04-18' } });
      fireEvent.change(screen.getByLabelText('Hora'), { target: { value: '09:15' } });
      expect(onPatchDate).toHaveBeenCalledExactlyOnceWith('synthetic-section', '2026-04-18');
      expect(onPatchTime).toHaveBeenCalledExactlyOnceWith('synthetic-section', '09:15');
    });

    it('does not offer keyboard editing in read-only mode', async () => {
      const user = userEvent.setup();
      render(
        <ClinicalUpdateDateTimeHeader
          sectionId="synthetic-section"
          date="2026-04-17"
          time="08:30"
          canEdit={false}
        />
      );
      await user.tab();
      await user.keyboard('{Enter} ');
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Fecha')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Hora')).not.toBeInTheDocument();
    });
  });
});

describe('InlineEditableTitle', () => {
  describe('InlineEditableTitle', () => {
    it('activates editing and commits trimmed values on blur', () => {
      const onChange = vi.fn();
      const onActivate = vi.fn();
      const onDeactivate = vi.fn();

      render(
        <InlineEditableTitle
          value="Título actual"
          onChange={onChange}
          onActivate={onActivate}
          onDeactivate={onDeactivate}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Título actual' }));
      const input = screen.getByDisplayValue('Título actual');
      fireEvent.change(input, { target: { value: '  Título editado  ' } });
      fireEvent.blur(input);

      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith('Título editado');
      expect(onDeactivate).toHaveBeenCalledTimes(1);
    });

    it('restores the original value on escape and renders as text when disabled', () => {
      const onChange = vi.fn();
      const onDeactivate = vi.fn();

      const { rerender } = render(
        <InlineEditableTitle
          value="Título actual"
          onChange={onChange}
          onDeactivate={onDeactivate}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Título actual' }));
      const input = screen.getByDisplayValue('Título actual');
      fireEvent.change(input, { target: { value: 'Temporal' } });
      fireEvent.keyDown(input, { key: 'Escape' });

      expect(onChange).not.toHaveBeenCalled();
      expect(onDeactivate).toHaveBeenCalledTimes(1);

      rerender(<InlineEditableTitle value="Solo lectura" onChange={onChange} disabled={true} />);
      expect(screen.getByText('Solo lectura')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Solo lectura' })).not.toBeInTheDocument();
    });
  });
});
