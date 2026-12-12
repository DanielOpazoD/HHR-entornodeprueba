// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

import { ExamRequestModal } from '@/features/census/components/exam-request/ExamRequestModal';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import type { PatientData } from '@/types/domain/patient';

const printMock = vi.hoisted(() => vi.fn());
vi.mock('@/features/census/components/exam-request/examRequestPrintController', () => ({
  runExamRequestPrint: printMock,
}));

vi.mock('@/hooks/useScrollLock', () => ({
  useScrollLock: () => {},
  default: () => {},
}));

const mockPatient: PatientData = {
  bedId: 'bed-1',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: 'Paciente Integracion',
  rut: '11.111.111-1',
  age: '45',
  pathology: 'Neumonia',
  specialty: 'Medicina' as PatientData['specialty'],
  status: 'Hospitalizado' as PatientData['status'],
  admissionDate: '2026-04-04',
  hasWristband: true,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  insurance: 'Fonasa',
};

describe('ExamRequestModal integration', () => {
  afterEach(() => {
    cleanup();
  });

  it('does not reopen an old episode when a bed changes during download or retry', () => {
    render(
      <ExamRequestModal
        isOpen
        onClose={vi.fn()}
        patient={mockPatient}
        patientKey="departed"
        candidates={[
          {
            key: 'replacement',
            label: 'R1',
            patient: { ...mockPatient, patientName: 'Otro episodio' },
          },
        ]}
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('ya no están en el censo');
    expect(screen.queryByRole('button', { name: /Imprimir/ })).toBeNull();
    expect(screen.queryByText(/Paciente Integracion/)).toBeNull();
  });

  it('renders the exam request modal without duplicated green-tube exams', () => {
    render(<ExamRequestModal isOpen={true} onClose={vi.fn()} patient={mockPatient} />);

    expect(screen.getByText('Solicitud de Laboratorio')).toBeInTheDocument();
    expect(screen.getAllByText('ELECTROLITOS PLASMATICOS')).toHaveLength(1);
    expect(screen.getAllByText('LACTATO')).toHaveLength(1);
  });

  it('keeps the name beside the bed, separate from the dialog title', () => {
    render(
      <ExamRequestModal isOpen onClose={vi.fn()} patient={{ ...mockPatient, bedName: 'R1' }} />
    );
    const dialog = screen.getByRole('dialog', { name: 'Solicitud de Laboratorio' });
    expect(within(dialog).getByText(/R1 Paciente Integracion/i)).toBeInTheDocument();
  });

  it('follows census updates only until the diagnosis is edited, including a deliberate blank', () => {
    const modal = (pathology: string) => (
      <ExamRequestModal
        isOpen
        onClose={vi.fn()}
        patient={{ ...mockPatient, clinicalEpisodeId: 'episode-1', pathology }}
      />
    );
    const { rerender } = render(modal('Inicial'));
    const input = screen.getByRole('textbox', { name: 'Diagnóstico' });
    const paper = screen.getByTestId('exam-request-print-diagnostico');
    expect(input).toHaveValue('Inicial');
    rerender(modal('Actualizado'));
    expect(input).toHaveValue('Actualizado');
    fireEvent.change(input, { target: { value: 'Solo en la orden' } });
    rerender(modal('Otro cambio del censo'));
    expect(input).toHaveValue('Solo en la orden');
    expect(paper).toHaveTextContent('Solo en la orden');
    fireEvent.change(input, { target: { value: '' } });
    rerender(modal('Cambio posterior'));
    expect(input).toHaveValue('');
    expect(paper).toBeEmptyDOMElement();
  });

  it('keeps one editable order, mirrors edits to the copies and resets on reopening', () => {
    const modal = (isOpen: boolean) => (
      <ExamRequestModal isOpen={isOpen} onClose={vi.fn()} patient={mockPatient} />
    );
    const { rerender } = render(modal(true));
    const add = screen.getByRole('button', { name: 'Agregar una copia' });
    const remove = screen.getByRole('button', { name: 'Quitar una copia' });
    expect(remove).toBeDisabled();
    fireEvent.click(add);
    expect(screen.getByRole('button', { name: 'Imprimir 2 copias' })).toBeEnabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnóstico' }), {
      target: { value: 'Exclusivo de esta solicitud' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'GLICEMIA' }));
    const copy = screen.getByTestId('exam-request-copy');
    expect(copy).toHaveClass('hidden', 'print:block');
    expect(within(copy).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(copy).getByTestId('exam-request-print-diagnostico')).toHaveTextContent(
      'Exclusivo de esta solicitud'
    );
    expect(within(copy).getByText('GLICEMIA').parentElement).toHaveTextContent('X');
    expect(screen.getByTestId('exam-request-form')).toHaveStyle({ breakAfter: 'page' });
    expect(copy.style.breakAfter).toBe('');
    fireEvent.click(remove);
    expect(screen.queryByTestId('exam-request-copy')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'GLICEMIA' })).toBeChecked();
    fireEvent.click(add);
    rerender(modal(false));
    rerender(modal(true));
    expect(screen.getByRole('button', { name: 'Quitar una copia' })).toBeDisabled();
    expect(screen.queryByTestId('exam-request-copy')).not.toBeInTheDocument();
  });

  it('prints the census date in the exam request form', () => {
    render(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={mockPatient}
        recordDate="2026-04-30"
      />
    );

    expect(
      within(screen.getByTestId('exam-request-form')).getByText('30-04-2026')
    ).toBeInTheDocument();
  });

  it('prepares orders for several census patients and prints them as one document', () => {
    const second: PatientData = {
      ...mockPatient,
      patientName: 'Segundo Sintetico',
      insurance: 'Isapre',
    };
    render(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={mockPatient}
        candidates={[
          { key: 'R1', label: 'R1', patient: mockPatient },
          { key: 'R2', label: 'R2', patient: second },
        ]}
        patientKey="R1"
      />
    );
    const tabs = screen.getByRole('tablist', { name: 'Pacientes de la solicitud' });
    expect(within(tabs).getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Imprimir$/ })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnóstico' }), {
      target: { value: 'Diagnóstico para R1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Paciente/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /R2/ }));
    const [first, added] = within(tabs).getAllByRole('tab');
    expect(added).toHaveAttribute('aria-selected', 'true');
    expect(added).toHaveTextContent('Segundo Sintetico');

    // Each patient keeps its own marks: one exam on the second order only.
    fireEvent.click(screen.getAllByText('ELECTROLITOS PLASMATICOS')[1]);
    expect(added).toHaveTextContent('1');
    expect(first).toHaveTextContent('0');

    // Both forms are in the printed document, one page each; only the active one shows.
    const forms = screen.getAllByTestId('exam-request-form');
    expect(forms).toHaveLength(2);
    expect(forms[0]).toHaveClass('hidden', 'print:block');
    expect(forms[0]).toHaveStyle({ breakAfter: 'page' });
    expect(forms[1]).not.toHaveClass('hidden');
    const secondDiagnosis = within(forms[1]).getByRole('textbox', { name: 'Diagnóstico' });
    expect(secondDiagnosis).toHaveValue(second.pathology);
    fireEvent.change(secondDiagnosis, { target: { value: 'Diagnóstico para R2' } });
    expect(within(forms[0]).getByTestId('exam-request-print-diagnostico')).toHaveTextContent(
      'Diagnóstico para R1'
    );
    expect(within(forms[1]).getByTestId('exam-request-print-diagnostico')).toHaveTextContent(
      'Diagnóstico para R2'
    );
    expect(mockPatient.pathology).toBe('Neumonia');
    expect(second.pathology).toBe('Neumonia');
    fireEvent.click(screen.getByRole('button', { name: /Imprimir 2 órdenes/ }));
    expect(printMock).toHaveBeenCalledTimes(1);

    fireEvent.click(first);
    expect(screen.getAllByTestId('exam-request-form')[0]).not.toHaveClass('hidden');

    // A tab list: arrows move between patients, and each tab names the form it shows.
    expect(first).toHaveAttribute('tabindex', '0');
    expect(added).toHaveAttribute('tabindex', '-1');
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(added).toHaveAttribute('aria-selected', 'true');
    expect(added).toHaveFocus();
    const panel = screen.getByRole('tabpanel', { name: /R2/ });
    expect(added).toHaveAttribute('aria-controls', panel.id);
    fireEvent.keyDown(added, { key: 'Home' });
    expect(first).toHaveFocus();
  });

  it('prints all the typed OTROS and MEDICO TRATANTE, wrapping instead of cutting', () => {
    const { rerender } = render(
      <ExamRequestModal isOpen={true} onClose={vi.fn()} patient={mockPatient} />
    );
    const form = screen.getByTestId('exam-request-form');
    const otros =
      'Perfil lipídico, ferritina, vitamina B12, procalcitonina, hemoglobina glicosilada, cortisol, acido folico';
    const medico = 'Dra. Sintética Pérez de la Fuente Riroroko, Medicina Interna, turno de noche';

    fireEvent.change(within(form).getByRole('textbox', { name: 'OTROS' }), {
      target: { value: otros },
    });
    fireEvent.change(within(form).getByRole('textbox', { name: 'MEDICO TRATANTE' }), {
      target: { value: medico },
    });

    // Paper gets a plain copy of every character, which wraps onto the next ruled line; the
    // fields, whose box would cut what does not fit, stay off the page.
    const printedOtros = within(form).getByTestId('exam-request-print-otros');
    const printedMedico = within(form).getByTestId('exam-request-print-medicoTratante');
    expect(printedOtros).toHaveTextContent(otros, { normalizeWhitespace: false });
    expect(printedMedico).toHaveTextContent(medico, { normalizeWhitespace: false });
    for (const printed of [printedOtros, printedMedico]) {
      expect(printed).toHaveClass('hidden', 'print:block', 'whitespace-pre-wrap', 'break-words');
    }
    within(form)
      .getAllByRole('textbox')
      .forEach(input => expect(input).toHaveClass('print:hidden'));
    // FIRMA stays a blank line for handwriting.
    expect(within(form).getAllByRole('textbox')).toHaveLength(3);

    // Nothing is kept once the dialog closes: the next opening starts blank.
    rerender(<ExamRequestModal isOpen={false} onClose={vi.fn()} patient={mockPatient} />);
    rerender(<ExamRequestModal isOpen={true} onClose={vi.fn()} patient={mockPatient} />);
    const reopened = screen.getByTestId('exam-request-form');
    within(reopened)
      .getAllByRole('textbox', { name: /OTROS|MEDICO TRATANTE/ })
      .forEach(input => expect(input).toHaveValue(''));
    expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(mockPatient.pathology);
    expect(within(reopened).getByTestId('exam-request-print-otros')).toBeEmptyDOMElement();
  });

  it('forgets what was typed when the session changes, since computers are shared', () => {
    render(<ExamRequestModal isOpen={true} onClose={vi.fn()} patient={mockPatient} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'OTROS' }), {
      target: { value: 'Ferritina' },
    });

    fireEvent.change(screen.getByRole('textbox', { name: 'Diagnóstico' }), {
      target: { value: 'Privado' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar una copia' }));
    act(() => setSessionGeneration(`session-${Date.now()}`));

    expect(screen.getByRole('button', { name: 'Quitar una copia' })).toBeDisabled();

    expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(mockPatient.pathology);
    expect(screen.getByRole('textbox', { name: 'OTROS' })).toHaveValue('');
  });

  it('starts a blank request for a same-day readmission without an episode', () => {
    const stay = { ...mockPatient, admissionTime: '07:00' };
    const { rerender } = render(
      <ExamRequestModal isOpen={true} onClose={vi.fn()} patient={stay} />
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'OTROS' }), {
      target: { value: 'Ferritina' },
    });

    // The same stay refreshed by a sync keeps what was typed.
    rerender(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={{ ...stay, pathology: 'Neumonia grave' }}
      />
    );
    expect(screen.getByDisplayValue('Ferritina')).toBeInTheDocument();

    // Discharged and admitted again the same day: same document and day, another stay.
    rerender(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={{ ...stay, admissionTime: '19:40' }}
      />
    );
    expect(screen.getByRole('textbox', { name: 'OTROS' })).toHaveValue('');
  });

  it('starts a blank request when another patient takes the bed while it is open', () => {
    const first = { ...mockPatient, clinicalEpisodeId: 'episode-a' };
    const { rerender } = render(
      <ExamRequestModal isOpen={true} onClose={vi.fn()} patient={first} />
    );
    fireEvent.click(screen.getByText('ELECTROLITOS PLASMATICOS'));
    fireEvent.change(screen.getByRole('textbox', { name: 'OTROS' }), {
      target: { value: 'Ferritina' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'MEDICO TRATANTE' }), {
      target: { value: 'Dra. Sintética' },
    });

    // A sync refresh of the same patient and episode keeps what was typed.
    rerender(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={{ ...first, pathology: 'Neumonia grave' }}
      />
    );
    expect(screen.getByDisplayValue('Ferritina')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'ELECTROLITOS PLASMATICOS' })).toBeChecked();

    rerender(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={{
          ...mockPatient,
          patientName: 'Otro Sintetico',
          rut: '22.222.222-2',
          clinicalEpisodeId: 'episode-b',
        }}
      />
    );
    const form = screen.getByTestId('exam-request-form');
    expect(within(form).getByText(/Otro Sintetico/i)).toBeInTheDocument();
    expect(
      within(form).getByRole('checkbox', { name: 'ELECTROLITOS PLASMATICOS' })
    ).not.toBeChecked();
    within(form)
      .getAllByRole('textbox', { name: /OTROS|MEDICO TRATANTE/ })
      .forEach(input => expect(input).toHaveValue(''));
    expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(mockPatient.pathology);
  });

  it('never carries a request between patients that no episode or document identifies', () => {
    // Two provisional newborns: same name and admission day, no RUT and no episode yet.
    const newborn = { ...mockPatient, rut: '', patientName: 'RN de Madre Sintética' };
    const first = { ...newborn, admissionTime: '08:10' };
    const { rerender } = render(
      <ExamRequestModal isOpen={true} onClose={vi.fn()} patient={first} />
    );
    fireEvent.click(screen.getByText('ELECTROLITOS PLASMATICOS'));
    fireEvent.change(screen.getByRole('textbox', { name: 'OTROS' }), {
      target: { value: 'Bilirrubina' },
    });

    // Re-rendering the same record keeps what was typed.
    rerender(<ExamRequestModal isOpen={true} onClose={vi.fn()} patient={first} />);
    expect(screen.getByDisplayValue('Bilirrubina')).toBeInTheDocument();

    rerender(
      <ExamRequestModal
        isOpen={true}
        onClose={vi.fn()}
        patient={{ ...newborn, admissionTime: '21:40' }}
      />
    );
    const form = screen.getByTestId('exam-request-form');
    expect(
      within(form).getByRole('checkbox', { name: 'ELECTROLITOS PLASMATICOS' })
    ).not.toBeChecked();
    within(form)
      .getAllByRole('textbox', { name: /OTROS|MEDICO TRATANTE/ })
      .forEach(input => expect(input).toHaveValue(''));
    expect(screen.getByRole('textbox', { name: 'Diagnóstico' })).toHaveValue(mockPatient.pathology);
  });

  it('updates the selected exam count when a visible exam is toggled', async () => {
    render(<ExamRequestModal isOpen={true} onClose={vi.fn()} patient={mockPatient} />);

    fireEvent.click(screen.getByText('ELECTROLITOS PLASMATICOS'));

    await waitFor(() => {
      expect(screen.getByText('1 examen')).toBeInTheDocument();
    });
  });
});
