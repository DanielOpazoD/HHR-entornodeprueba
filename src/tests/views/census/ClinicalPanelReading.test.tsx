// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ClinicalPanelEntry,
  ClinicalPanelIndicationDay,
} from '@/features/rayen-import/mapping/parseClinicalPanel';
import {
  EvolutionCard,
  IndicationDayCard,
} from '@/features/census/components/patient-row/ClinicalPanelSections';
import { ClinicalPanelHeading } from '@/features/census/components/patient-row/ClinicalPanelHeading';
import { ClinicalPanelProfessionTabs } from '@/features/census/components/patient-row/ClinicalPanelProfessionTabs';
import { ClinicalPanelUnavailable } from '@/features/census/components/patient-row/ClinicalPanelUnavailable';
import { ClinicalPanelAntecedents } from '@/features/census/components/patient-row/ClinicalPanelAntecedents';
import { ClinicalAntecedentDau } from '@/features/census/components/patient-row/ClinicalAntecedentDau';
import { ClinicalPanelPrescriptionButton } from '@/features/census/components/patient-row/ClinicalPanelPrescriptionButton';
import { PatientDocumentManagerButton } from '@/features/census/components/patient-row/PatientDocumentManagerButton';

const { requestClinicalAction } = vi.hoisted(() => ({ requestClinicalAction: vi.fn() }));
vi.mock('@/features/rayen-import/clinical-panel', async importOriginal => ({
  ...(await importOriginal<object>()),
  requestClinicalAction,
}));

const entry: ClinicalPanelEntry = {
  id: 'note-1',
  kind: 'evolution',
  title: '',
  text: 'Texto clínico de prueba.',
  author: 'Profesional de prueba',
  role: 'Médico',
  profession: 'medical',
  publishedAt: '2026-09-04T10:00:00',
  archived: false,
  suspended: false,
  isNew: false,
  crossedOut: false,
};

/** Type the panel would render under 12 px, or as spaced capitals instead of a plain label. */
const SMALL_OR_SHOUTED_TYPE =
  /(^|\s)(text-\[(\d|1[01])(\.\d+)?px\]|uppercase|tracking-\S+)(?=\s|$)/;
const smallOrShoutedClasses = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('*')]
    .map(element => element.getAttribute('class') ?? '')
    .filter(className => SMALL_OR_SHOUTED_TYPE.test(className));

const indicationDay: ClinicalPanelIndicationDay = {
  day: '2026-09-04',
  label: 'Hoy · 04/09/2026',
  active: [
    { ...entry, id: 'diet', kind: 'diet', title: 'Régimen liviano', text: 'Fraccionado' },
    {
      ...entry,
      id: 'drug',
      kind: 'pharma',
      title: 'Fármaco de prueba',
      text: 'Cada 8 horas',
      validitySource: 'daily-validation',
    },
  ],
  suspended: [
    { ...entry, id: 'stop', kind: 'pharma', title: 'Suspendido', text: 'Dosis', suspended: true },
  ],
};

describe('Clinical panel reading density', () => {
  it('reads every panel section at 12 px or more, with plain-case labels', () => {
    const { container } = render(
      <>
        <ClinicalPanelHeading
          patientName="Paciente de prueba"
          bedId="R1"
          isWide={false}
          onToggleWidth={vi.fn()}
          onClose={vi.fn()}
        />
        <ClinicalPanelProfessionTabs selected="medical" onSelect={vi.fn()} count={() => 2}>
          {null}
        </ClinicalPanelProfessionTabs>
        <EvolutionCard entry={{ ...entry, kind: 'shift-change' }} />
        <EvolutionCard entry={{ ...entry, id: 'annulled', crossedOut: true }} />
        <IndicationDayCard day={indicationDay} />
        <ClinicalPanelUnavailable message="Tiempo de espera agotado" onRetry={vi.fn()} />
      </>
    );
    fireEvent.click(screen.getByRole('button', { name: /1 inactiva/ }));

    expect(screen.getByText('Suspendida')).toBeVisible();
    expect(smallOrShoutedClasses(container)).toEqual([]);
  });

  it('reads the Antecedentes tab and the panel actions at 12 px or more, with plain-case labels', async () => {
    const encounter = {
      date: '20261102 14:35',
      diagnosis: 'Diagnóstico sintético',
      type: 'Consulta',
    };
    const details: Record<string, object> = {
      urgency: {
        careType: 'emergency',
        reason: 'Motivo sintético',
        history: 'Historia sintética',
        professional: 'Profesional sintético',
        attachments: [{ id: 'file', label: 'Epicrisis sintética' }],
        physicalExams: [{ name: 'Signos vitales', fields: [{ label: 'Pulso', value: '80' }] }],
      },
      outpatient: {
        careType: 'outpatient',
        reason: 'Control sintético',
        history: '',
        professional: 'Profesional sintético',
        attachments: [],
        prescriptions: [
          { id: '9', date: '20261020', type: 'Crónica', status: 'Vigente', items: ['Fármaco'] },
        ],
      },
    };
    requestClinicalAction.mockImplementation(
      async (
        _episode: string,
        operation: string,
        id?: string,
        _signal?: AbortSignal,
        before?: string
      ) =>
        operation === 'detail'
          ? { ok: true, detail: details[id?.split(':')[1] ?? ''] }
          : before
            ? { ok: true, entries: [], warnings: ['Fuente sintética sin respuesta.'] }
            : {
                ok: true,
                nextBeforeDate: '2026-05-01',
                warnings: ['Fuente sintética sin respuesta.'],
                entries: [
                  {
                    ...encounter,
                    id: 'urgency',
                    source: 'Primaria',
                    facility: 'Urgencia sintética',
                  },
                  {
                    ...encounter,
                    id: 'outpatient',
                    source: 'Primaria',
                    facility: 'CESFAM sintético',
                  },
                  { ...encounter, id: 'external', source: 'Otra', facility: 'Registro sintético' },
                ],
              }
    );
    const auth = {
      flowId: 'flow',
      url: 'chrome-extension://synthetic/urgency-login.html',
      reason: 'profile' as const,
    };
    const { container } = render(
      <>
        <PatientDocumentManagerButton patientName="Paciente de prueba" count={3} onOpen={vi.fn()} />
        <ClinicalPanelPrescriptionButton clinicalEpisodeId="12" />
        <ClinicalPanelAntecedents clinicalEpisodeId="12" />
        <ClinicalAntecedentDau
          request={async () => ({ opened: false, error: 'Perfil sintético', auth })}
        />
      </>
    );
    expect(
      await screen.findByText('Descargar DAU oficial (PDF)', { selector: 'button' })
    ).toBeVisible();
    expect(await screen.findByText('Receta N° 9')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cargar período anterior' }));
    expect(await screen.findByText(/Período hasta/)).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: /Descargar DAU oficial/ }).at(-1)!);
    expect(
      await screen.findByRole('button', { name: 'Iniciar sesión con otro perfil' })
    ).toBeVisible();

    expect(screen.getByText('Antecedentes de Eloísa')).toBeVisible();
    expect(screen.getByText('Documentos')).toBeInTheDocument();
    expect(smallOrShoutedClasses(container)).toEqual([]);
  });

  it.each([false, true])(
    'keeps annulled notes collapsed and identifiable (compact=%s)',
    compact => {
      render(<EvolutionCard compact={compact} entry={{ ...entry, crossedOut: true }} />);
      expect(screen.getByText(entry.author)).toBeVisible();
      expect(screen.getByText('Anulada')).toBeVisible();
      expect(screen.queryByText(entry.text)).not.toBeInTheDocument();
      const toggle = screen.getByRole('button', { name: 'Mostrar evolución anulada' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(toggle);
      expect(screen.getByText(entry.text)).toHaveClass('line-through');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(screen.getByRole('button', { name: 'Ocultar evolución anulada' }));
      expect(screen.queryByText(entry.text)).not.toBeInTheDocument();
    }
  );

  it.each(['medical', 'nursing', 'other'] as const)(
    'keeps archived evolutions visible without showing an Archivada badge (%s)',
    profession => {
      render(<EvolutionCard entry={{ ...entry, profession, archived: true }} />);
      expect(screen.getByText(entry.text)).toBeVisible();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(screen.queryByText('Archivada')).not.toBeInTheDocument();
    }
  );

  it('separates long notes into paragraphs and highlights only the latest valid entry', () => {
    render(
      <EvolutionCard entry={{ ...entry, text: 'Primer párrafo.\n\nSegundo párrafo.' }} isLatest />
    );
    expect(screen.getByText('Primer párrafo.').tagName).toBe('P');
    expect(screen.getByText('Segundo párrafo.').tagName).toBe('P');
    expect(screen.getByRole('article')).toHaveClass('border-l-medical-600');
    expect(screen.getByText('04-09-2026 10:00').tagName).toBe('TIME');
  });

  it('renders a discreet transparent print icon in the corner when printable and hides it on annulled notes', () => {
    const onPrint = vi.fn();
    const { container, rerender } = render(
      <EvolutionCard entry={entry} compact isLatest onPrint={onPrint} />
    );

    const printButton = screen.getByRole('button', {
      name: /Imprimir evolución médica de Profesional de prueba/,
    });
    expect(printButton).toHaveClass('bg-transparent');
    expect(smallOrShoutedClasses(container)).toEqual([]);

    fireEvent.click(printButton);
    expect(onPrint).toHaveBeenCalledTimes(1);

    rerender(<EvolutionCard entry={entry} compact isLatest onPrint={onPrint} isPrinting />);
    expect(
      screen.getByRole('button', { name: /Imprimir evolución médica de Profesional de prueba/ })
    ).toBeDisabled();

    rerender(<EvolutionCard entry={{ ...entry, crossedOut: true }} compact onPrint={onPrint} />);
    expect(
      screen.queryByRole('button', { name: /Imprimir evolución médica/ })
    ).not.toBeInTheDocument();
  });

  it('shows only the bed below the patient name', () => {
    render(
      <ClinicalPanelHeading
        patientName="Paciente de prueba"
        bedId="R1"
        isWide={false}
        onToggleWidth={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Cama R1')).toBeVisible();
    expect(screen.queryByText(/RUT|Pasaporte/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Eloísa en vivo|no se guarda en HHR/)).not.toBeInTheDocument();
  });

  it('shows formatted RUT, age and stay under the patient name at 12 px or more', () => {
    const { container } = render(
      <ClinicalPanelHeading
        patientName="Paciente de prueba"
        bedId="R1"
        patientAge="58"
        patientRun=" 123456785 "
        admissionDate="2026-07-13"
        censusDate="2026-07-17"
        isWide={false}
        onToggleWidth={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText('Cama R1')).toBeVisible();
    expect(screen.getByText('58a')).toBeVisible();
    expect(screen.getByText('4 días')).toBeVisible();
    expect(screen.getByText('RUT 12.345.678-5')).toBeVisible();
    expect(smallOrShoutedClasses(container)).toEqual([]);
  });

  it('keeps the passport number intact and omits the document placeholder', () => {
    const props = {
      patientName: 'Paciente de prueba',
      bedId: 'R1',
      isWide: false,
      onClose: vi.fn(),
    };
    const { rerender } = render(
      <ClinicalPanelHeading {...props} patientRun="00012345" patientDocumentType="Pasaporte" />
    );
    expect(screen.getByText('Pasaporte 00012345')).toBeVisible();
    rerender(<ClinicalPanelHeading {...props} patientRun="-" />);
    expect(screen.queryByText(/RUT|Pasaporte/)).not.toBeInTheDocument();
  });

  it('classifies missing tabs and closed worker channels as connection states rather than generic failures', () => {
    const { rerender } = render(
      <ClinicalPanelUnavailable
        message="No hay una pestaña de Ficha Médico abierta. Ábrela e inicia sesión."
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByText('Conectemos tu ficha clínica')).toBeVisible();

    rerender(
      <ClinicalPanelUnavailable
        message="A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByText('Conectemos tu ficha clínica')).toBeVisible();

    rerender(
      <ClinicalPanelUnavailable
        message="Falló la descarga del panel clínico: plan de cuidados: HTTP 503 [HHR_PANEL_V1;care:failed:401ms]"
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByText('La ficha no pudo cargarse')).toBeVisible();

    rerender(
      <ClinicalPanelUnavailable
        message="Falló la descarga del panel clínico: plan de cuidados: HTTP 401"
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByText('Renueva tu sesión en Eloísa')).toBeVisible();
  });
});
