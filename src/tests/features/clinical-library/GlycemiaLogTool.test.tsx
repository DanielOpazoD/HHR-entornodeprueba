// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { PatientData } from '@/types/domain/patient';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import { buildGlycemiaLogDocument } from '@/features/clinical-library/controllers/glycemiaLogPrint';
import {
  emptyGlycemiaLog,
  hasGlycemiaLogIdentityConflict,
} from '@/features/clinical-library/domain/glycemiaLog';
import type { PrintableHtmlDocument } from '@/features/clinical-library/services/printHtmlDocument';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const mocks = vi.hoisted(() => ({
  beds: {} as Record<string, PatientData>,
  print: vi.fn((_document: PrintableHtmlDocument) => 'printed' as const),
}));
vi.mock('@/features/clinical-library/services/printHtmlDocument', async importOriginal => ({
  ...(await importOriginal<
    typeof import('@/features/clinical-library/services/printHtmlDocument')
  >()),
  printHtmlDocument: mocks.print,
}));

const synthetic = (bedId: string, patch: Partial<PatientData> = {}): PatientData => ({
  ...createEmptyPatient(bedId),
  patientName: 'PACIENTE SINTÉTICO',
  rut: '11.111.111-1',
  documentType: 'RUT',
  identityStatus: 'official',
  clinicalEpisodeId: 'episode-synthetic',
  ...patch,
});

const openLog = async () => {
  const onClose = vi.fn();
  render(
    <DailyRecordProvider
      value={createCensusTestDailyRecordValue({ date: '2026-12-18', beds: mocks.beds })}
    >
      <ClinicalLibraryDrawer onClose={onClose} />
    </DailyRecordProvider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Cuidados' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'glicemia' } });
  const card = within(screen.getByTestId('library-document-registro-glicemia'));
  expect(card.queryByRole('link', { name: /^Descargar/ })).not.toBeInTheDocument();
  expect(card.getByRole('button', { name: /^Imprimir/ })).toBeInTheDocument();
  fireEvent.click(card.getByRole('button', { name: /^Completar/ }));
  return within(await screen.findByTestId('library-tool-registro-glicemia'));
};

const choosePatient = (selector: HTMLElement, label: RegExp) => {
  const option = within(selector).getByRole<HTMLOptionElement>('option', { name: label });
  fireEvent.change(selector, { target: { value: option.value } });
};

describe('Glycemia log in Documentos', () => {
  beforeEach(() => {
    mocks.print.mockClear();
    mocks.beds = {
      R1: synthetic('R1', {
        clinicalCrib: synthetic('R1', {
          patientName: 'CUNA SINTÉTICA',
          rut: '',
          identityStatus: 'provisional',
          clinicalEpisodeId: 'crib',
        }),
      }),
      R2: synthetic('R2', {
        patientName: 'OTRO PACIENTE SINTÉTICO',
        rut: '22.222.222-2',
        clinicalEpisodeId: 'other',
      }),
    };
  });

  it('prefills reviewed census identity, permits configuring and filling the sheet, and prints the result', async () => {
    const before = JSON.stringify(mocks.beds);
    const editor = await openLog();
    choosePatient(editor.getByLabelText('Desde el censo'), / — PACIENTE SINTÉTICO$/);
    expect(editor.getByLabelText('Nombre y apellidos')).toHaveValue('PACIENTE SINTÉTICO');
    expect(editor.getByLabelText('RUT')).toHaveValue('11.111.111-1');
    expect(editor.getByLabelText('Dosis de insulinoterapia')).toHaveValue('');
    fireEvent.change(editor.getByLabelText('Dosis de insulinoterapia'), {
      target: { value: 'Pauta individual' },
    });
    fireEvent.click(editor.getByLabelText('Metas metabólicas'));
    expect(editor.getByLabelText('Hb glicosilada')).toHaveValue('');
    fireEvent.change(editor.getByLabelText('Hb glicosilada'), {
      target: { value: 'Meta individual' },
    });
    fireEvent.change(editor.getByLabelText('Filas'), { target: { value: '2' } });
    fireEvent.click(editor.getByRole('button', { name: 'Agregar columna' }));
    fireEvent.change(editor.getByLabelText('Horario 6'), { target: { value: '03:00' } });
    fireEvent.click(editor.getByRole('button', { name: 'Eliminar columna Antes de once' }));
    fireEvent.change(editor.getByLabelText('03:00, fila 2'), { target: { value: '125' } });
    fireEvent.change(editor.getByLabelText('Notas'), { target: { value: 'Nota <de prueba>' } });
    fireEvent.click(editor.getByRole('button', { name: 'Imprimir' }));
    const printed = mocks.print.mock.calls[0][0];
    expect(printed.body).toContain('PACIENTE SINTÉTICO');
    expect(printed.body).toContain('11.111.111-1');
    expect(printed.body).toContain('Pauta individual');
    expect(printed.body).toContain('Meta individual');
    expect(printed.body).toContain('03:00');
    expect(printed.body).toContain('<td>125</td>');
    expect(printed.body).toContain('Nota &lt;de prueba&gt;');
    expect(printed.body).not.toContain('Antes de once');
    expect(printed.body).toContain('rowspan="2"');
    expect(JSON.stringify(mocks.beds)).toBe(before);
  });

  it('keeps patient drafts isolated on replacement, including a clinical crib without its own RUT', async () => {
    const editor = await openLog();
    const selector = editor.getByLabelText('Desde el censo');
    choosePatient(selector, / — PACIENTE SINTÉTICO$/);
    fireEvent.change(editor.getByLabelText('Glicemia ayuno, fila 1'), { target: { value: '120' } });
    choosePatient(selector, /CUNA SINTÉTICA/);
    fireEvent.click(editor.getByRole('button', { name: 'Conservar formulario' }));
    expect(editor.getByLabelText('Glicemia ayuno, fila 1')).toHaveValue('120');
    choosePatient(selector, /CUNA SINTÉTICA/);
    fireEvent.click(editor.getByRole('button', { name: 'Cambiar paciente' }));
    expect(editor.getByLabelText('Nombre y apellidos')).toHaveValue('CUNA SINTÉTICA');
    expect(editor.getByLabelText('RUT')).toHaveValue('');
    expect(editor.getByLabelText('Glicemia ayuno, fila 1')).toHaveValue('');
    fireEvent.click(editor.getByRole('button', { name: 'Volver a la biblioteca' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(
      '¿Salir de la planilla de glicemia?'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Seguir editando' }));
    expect(editor.getByLabelText('Nombre y apellidos')).toHaveValue('CUNA SINTÉTICA');
  });

  it('prints manual identity and retains the configured row count after invalid input', async () => {
    const editor = await openLog();
    fireEvent.change(editor.getByLabelText('Nombre y apellidos'), {
      target: { value: 'Paciente manual' },
    });
    fireEvent.change(editor.getByLabelText('RUT'), { target: { value: 'RUT manual' } });
    fireEvent.change(editor.getByLabelText('Filas'), { target: { value: '0' } });
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeDisabled();
    fireEvent.change(editor.getByLabelText('Filas'), { target: { value: '1' } });
    fireEvent.click(editor.getByRole('button', { name: 'Imprimir' }));
    expect(mocks.print.mock.calls[0][0].body).toContain('Paciente manual');
    expect(mocks.print.mock.calls[0][0].body).toContain('RUT manual');
    expect(mocks.print.mock.calls[0][0].body).toContain('rowspan="1"');
  });

  it('divides long sheets without losing readings', () => {
    const log = {
      ...emptyGlycemiaLog(),
      patientName: 'Paciente manual',
      rut: 'RUT manual',
      rowCount: 31,
      readings: { 30: { date: '17/12', fasting: '90' } },
    };
    const document = buildGlycemiaLogDocument(log);
    const element = new DOMParser().parseFromString(document.body, 'text/html');
    expect(element.querySelectorAll('.sheet')).toHaveLength(2);
    expect(element.querySelectorAll('tbody tr')).toHaveLength(31);
    expect(element.querySelectorAll('.sheet')[1].textContent).toContain('Paciente manual');
    expect(element.querySelectorAll('tbody tr')[30].textContent).toContain('17/1290');
  });

  it('detects manual identity replacement while allowing non-conflicting typo fixes', () => {
    const base = { patientName: 'JUAN PÉREZ', rut: '11.111.111-1' };
    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'Juan Perez', rut: '11111111-1' })
    ).toBe(false);
    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'JUAN PEREZ SOTO', rut: '11.111.111-1' })
    ).toBe(false);
    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'JUAN PÉREZ', rut: '11.111.111-K' })
    ).toBe(false);
    expect(
      hasGlycemiaLogIdentityConflict(
        { patientName: 'CUNA SINTÉTICA', rut: '' },
        { patientName: 'CUNA SINTÉTICA', rut: '33.333.333-3' }
      )
    ).toBe(false);
    expect(hasGlycemiaLogIdentityConflict({ patientName: '', rut: '' }, base)).toBe(false);

    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'MARÍA SOTO', rut: '22.222.222-2' })
    ).toBe(true);
    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'MARÍA SOTO', rut: '11.111.111-1' })
    ).toBe(true);
    expect(
      hasGlycemiaLogIdentityConflict(base, { patientName: 'JUAN PÉREZ', rut: '22.222.222-2' })
    ).toBe(true);
    expect(hasGlycemiaLogIdentityConflict(base, { patientName: '', rut: '' })).toBe(true);
    expect(
      hasGlycemiaLogIdentityConflict(
        { patientName: 'CUNA SINTÉTICA', rut: '' },
        { patientName: 'OTRA CUNA', rut: '33.333.333-3' }
      )
    ).toBe(true);
  });

  it('blocks printing on manual identity replacement without freezing inputs and clears prior clinical data on fresh start', async () => {
    const editor = await openLog();
    const selector = editor.getByLabelText('Desde el censo');
    choosePatient(selector, / — PACIENTE SINTÉTICO$/);
    fireEvent.change(editor.getByLabelText('Dosis de insulinoterapia'), {
      target: { value: 'NPH 14 U' },
    });
    fireEvent.click(editor.getByLabelText('Metas metabólicas'));
    fireEvent.change(editor.getByLabelText('Hb glicosilada'), { target: { value: '< 7%' } });
    fireEvent.change(editor.getByLabelText('Filas'), { target: { value: '31' } });
    fireEvent.change(editor.getByLabelText('Glicemia ayuno, fila 31'), {
      target: { value: '118' },
    });
    fireEvent.change(editor.getByLabelText('Notas'), { target: { value: 'Nota paciente A' } });

    fireEvent.change(editor.getByLabelText('Nombre y apellidos'), {
      target: { value: 'OTRO PACIENTE SINTÉTICO' },
    });
    fireEvent.change(editor.getByLabelText('RUT'), { target: { value: '22.222.222-2' } });

    const printButton = editor.getByRole('button', { name: 'Imprimir' });
    expect(printButton).toBeDisabled();
    expect(editor.getByRole('alert')).toHaveTextContent('PACIENTE SINTÉTICO · 11.111.111-1');
    expect(editor.getByLabelText('RUT')).toBeEnabled();

    fireEvent.click(editor.getByRole('button', { name: 'Iniciar ficha sin datos previos' }));
    expect(selector).toHaveValue('');
    expect(printButton).toBeEnabled();
    expect(editor.getByLabelText('Dosis de insulinoterapia')).toHaveValue('');
    expect(editor.getByLabelText('Hb glicosilada')).toHaveValue('');
    expect(editor.getByLabelText('Glicemia ayuno, fila 31')).toHaveValue('');
    expect(editor.getByLabelText('Notas')).toHaveValue('');

    fireEvent.click(printButton);
    const printed = mocks.print.mock.calls[0][0];
    const element = new DOMParser().parseFromString(printed.body, 'text/html');
    expect(element.querySelectorAll('.sheet')).toHaveLength(2);
    expect(printed.body).toContain('OTRO PACIENTE SINTÉTICO');
    expect(printed.body).toContain('22.222.222-2');
    expect(printed.body).not.toContain('NPH 14 U');
    expect(printed.body).not.toContain('< 7%');
    expect(printed.body).not.toContain('118');
    expect(printed.body).not.toContain('Nota paciente A');
  });

  it('allows single-field typo fixes without friction, catches two-step replacement, and restores prior identity', async () => {
    const editor = await openLog();
    choosePatient(editor.getByLabelText('Desde el censo'), / — PACIENTE SINTÉTICO$/);
    fireEvent.change(editor.getByLabelText('Glicemia ayuno, fila 1'), { target: { value: '132' } });

    // Fixing an accent or adding a surname while RUT stays equal produces zero interruption.
    fireEvent.change(editor.getByLabelText('Nombre y apellidos'), {
      target: { value: 'PACIENTE SINTETICO SEGUNDO' },
    });
    expect(editor.queryByRole('alert')).not.toBeInTheDocument();
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeEnabled();

    // Changing RUT next completes a two-step replacement and blocks printing.
    fireEvent.change(editor.getByLabelText('RUT'), { target: { value: '22.222.222-2' } });
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeDisabled();

    // Restoring identity recovers both fields and keeps clinical readings intact.
    fireEvent.click(editor.getByRole('button', { name: 'Restaurar identidad anterior' }));
    expect(editor.getByLabelText('Nombre y apellidos')).toHaveValue('PACIENTE SINTÉTICO');
    expect(editor.getByLabelText('RUT')).toHaveValue('11.111.111-1');
    expect(editor.getByLabelText('Glicemia ayuno, fila 1')).toHaveValue('132');
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeEnabled();
  });

  it('supports sole-identifier correction and protects printed anonymous drafts against later reuse', async () => {
    const editor = await openLog();
    // 1. Anonymous draft with clinical data can be identified and printed with zero friction.
    fireEvent.change(editor.getByLabelText('Dosis de insulinoterapia'), {
      target: { value: 'Glargina 18 U' },
    });
    fireEvent.change(editor.getByLabelText('Nombre y apellidos'), {
      target: { value: 'RN DE PRUEBA' },
    });
    expect(editor.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(editor.getByRole('button', { name: 'Imprimir' }));
    expect(mocks.print).toHaveBeenCalledTimes(1);

    // 2. Editing the sole identifier after printing triggers the guard; confirming same person allows typo fixes.
    fireEvent.change(editor.getByLabelText('Nombre y apellidos'), {
      target: { value: 'RN DE PRUEBA CORREGIDO' },
    });
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeDisabled();
    fireEvent.click(editor.getByRole('button', { name: 'Es la misma persona' }));
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeEnabled();
    expect(editor.getByLabelText('Dosis de insulinoterapia')).toHaveValue('Glargina 18 U');
  });

  it('anchors an anonymous clinical draft once identity editing blurs and blocks homonym RUT replacement', async () => {
    const editor = await openLog();
    fireEvent.change(editor.getByLabelText('Dosis de insulinoterapia'), {
      target: { value: 'NPH 12 U' },
    });
    const nameInput = editor.getByLabelText('Nombre y apellidos');
    const rutInput = editor.getByLabelText('RUT');
    fireEvent.change(nameInput, { target: { value: 'JUAN PÉREZ' } });
    // Moving focus from Name to RUT stays inside the identity group without prematurely anchoring.
    fireEvent.blur(nameInput, { relatedTarget: rutInput });
    fireEvent.change(rutInput, { target: { value: '11.111.111-1' } });
    // Leaving the identity group anchors the completed patient identity before printing.
    fireEvent.blur(rutInput, { relatedTarget: editor.getByLabelText('Dosis de insulinoterapia') });

    // Replacing RUT with another patient's RUT even under the same name (homonym) blocks printing.
    fireEvent.change(rutInput, { target: { value: '22.222.222-2' } });
    expect(editor.getByRole('button', { name: 'Imprimir' })).toBeDisabled();
    expect(editor.getByRole('alert')).toHaveTextContent('JUAN PÉREZ · 11.111.111-1');
  });
});
