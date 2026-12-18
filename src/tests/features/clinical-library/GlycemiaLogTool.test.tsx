// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { PatientData } from '@/types/domain/patient';
import { ClinicalLibraryDrawer } from '@/features/clinical-library/components/ClinicalLibraryDrawer';
import { buildGlycemiaLogDocument } from '@/features/clinical-library/controllers/glycemiaLogPrint';
import { emptyGlycemiaLog } from '@/features/clinical-library/domain/glycemiaLog';
import type { PrintableHtmlDocument } from '@/features/clinical-library/services/printHtmlDocument';

const mocks = vi.hoisted(() => ({
  beds: {} as Record<string, PatientData>,
  print: vi.fn((_document: PrintableHtmlDocument) => 'printed' as const),
}));
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBeds: () => mocks.beds,
  useDailyRecordMeta: () => ({ date: '2026-12-18', activeExtraBeds: [] }),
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
  render(<ClinicalLibraryDrawer onClose={onClose} />);
  fireEvent.click(screen.getByRole('button', { name: 'Formularios' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'glicemia' } });
  const card = within(screen.getByTestId('library-document-registro-glicemia'));
  expect(card.getByRole('link', { name: /^Descargar/ })).toHaveAttribute(
    'href',
    '/docs/biblioteca/registro-glicemia.pdf'
  );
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

  it('blocks a manual reassignment and clears clinical data on both printed pages', async () => {
    const editor = await openLog();
    const name = editor.getByLabelText('Nombre y apellidos');
    const rut = editor.getByLabelText('RUT');
    const print = editor.getByRole('button', { name: 'Imprimir' });
    fireEvent.change(name, { target: { value: 'Persona ficticia A' } });
    fireEvent.change(rut, { target: { value: 'RUT-A' } });
    fireEvent.change(editor.getByLabelText('Filas'), { target: { value: '31' } });
    fireEvent.change(editor.getByLabelText('Dosis de insulinoterapia'), {
      target: { value: 'Pauta ficticia A' },
    });
    fireEvent.click(editor.getByLabelText('Metas metabólicas'));
    fireEvent.change(editor.getByLabelText('Hb glicosilada'), {
      target: { value: 'Meta ficticia A' },
    });
    fireEvent.change(editor.getByLabelText('Notas'), { target: { value: 'Nota ficticia A' } });
    fireEvent.change(editor.getByLabelText('Glicemia ayuno, fila 1'), {
      target: { value: '117' },
    });
    fireEvent.change(editor.getByLabelText('Glicemia ayuno, fila 31'), {
      target: { value: '229' },
    });

    fireEvent.change(name, { target: { value: 'Persona ficticia B' } });
    fireEvent.change(rut, { target: { value: 'RUT-B' } });
    expect(print).toBeDisabled();
    expect(editor.getByLabelText('Glicemia ayuno, fila 31')).toBeDisabled();
    expect(editor.queryByRole('button', { name: 'Es la misma persona' })).not.toBeInTheDocument();
    fireEvent.click(print);
    expect(mocks.print).not.toHaveBeenCalled();

    fireEvent.click(editor.getByRole('button', { name: 'Iniciar ficha sin datos previos' }));
    expect(print).toBeEnabled();
    fireEvent.click(print);
    const printed = mocks.print.mock.calls[0][0].body;
    const pages = new DOMParser().parseFromString(printed, 'text/html').querySelectorAll('.sheet');
    expect(pages).toHaveLength(2);
    for (const page of pages) {
      expect(page.textContent).toContain('Persona ficticia B');
      expect(page.textContent).toContain('RUT-B');
      expect(page.textContent).not.toMatch(/ficticia A|RUT-A|117|229/);
    }
  });

  it('permits a confirmed correction without allowing reassignment in two edits', async () => {
    const editor = await openLog();
    choosePatient(editor.getByLabelText('Desde el censo'), / — PACIENTE SINTÉTICO$/);
    const name = editor.getByLabelText('Nombre y apellidos');
    const rut = editor.getByLabelText('RUT');
    const print = editor.getByRole('button', { name: 'Imprimir' });
    const reading = editor.getByLabelText('Glicemia ayuno, fila 1');
    fireEvent.change(reading, { target: { value: '117' } });
    fireEvent.change(name, { target: { value: 'PACIENTE SINTÉTICO CORREGIDO' } });
    expect(print).toBeDisabled();
    fireEvent.click(editor.getByRole('button', { name: 'Es la misma persona' }));
    expect(print).toBeEnabled();
    fireEvent.click(print);
    expect(mocks.print.mock.calls[0][0].body).toContain('PACIENTE SINTÉTICO CORREGIDO');
    expect(mocks.print.mock.calls[0][0].body).toContain('<td>117</td>');

    fireEvent.change(rut, { target: { value: '22.222.222-2' } });
    expect(print).toBeDisabled();
    expect(editor.queryByRole('button', { name: 'Es la misma persona' })).not.toBeInTheDocument();
    fireEvent.click(editor.getByRole('button', { name: 'Deshacer cambio de identidad' }));
    expect(rut).toHaveValue('11.111.111-1');
    expect(reading).toHaveValue('117');
    expect(print).toBeEnabled();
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
});
