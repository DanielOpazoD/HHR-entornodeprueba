// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ACTIVE_FEATURES_POLICY } from '@/shared/access/activeFeaturesPolicy';
import { resetActiveFeaturesPolicyStoreForTests } from '@/services/storage/activeFeaturesStore';

import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientClinicalAccessProps } from '@/features/census/components/patient-row/patientRowContracts';

vi.mock('@/features/laboratory', () => ({
  LabResultsViewerModal: ({ onRequestExams }: { onRequestExams?: () => void }) => (
    <div role="dialog" aria-label="Visualizador de laboratorio">
      {onRequestExams && (
        <button type="button" onClick={onRequestExams}>
          Solicitar exámenes
        </button>
      )}
    </div>
  ),
}));

vi.mock('@/features/radiology/components/RadiologyViewerModal', () => ({
  RadiologyViewerModal: ({ onRequestImaging }: { onRequestImaging?: () => void }) => (
    <div role="dialog" aria-label="Visualizador MMRAD">
      {onRequestImaging && (
        <button type="button" onClick={onRequestImaging}>
          Solicitar imagen
        </button>
      )}
    </div>
  ),
}));

const openClinicalExplorer = vi.hoisted(() => vi.fn());
vi.mock(
  '@/features/census/components/clinical-explorer/clinicalExplorerStore',
  async importOriginal => ({
    ...(await importOriginal<object>()),
    openClinicalExplorer,
  })
);

vi.mock('@/features/census/components/patient-row/ClinicalPanelDrawer', () => ({
  ClinicalPanelDrawer: ({ patientName }: { patientName: string }) => (
    <div role="dialog" aria-label="Ficha clínica">
      Panel de {patientName}
    </div>
  ),
}));

import { PatientClinicalAccess } from '@/features/census/components/patient-row/PatientClinicalAccess';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';

const patient = DataFactory.createMockPatient('R2', {
  patientName: 'Paciente de prueba',
  rut: '12.345.678-5',
  clinicalEpisodeId: '141336',
});

const passportPatient = DataFactory.createMockPatient('R2', {
  patientName: 'Paciente de prueba',
  rut: 'AB123456',
  documentType: 'Pasaporte',
  clinicalEpisodeId: '',
});

const renderAccess = (props: Partial<PatientClinicalAccessProps> = {}) =>
  render(
    <table>
      <tbody>
        <tr>
          <td>
            <PatientClinicalAccess patient={patient} censusDate="2026-09-03" {...props} />
          </td>
        </tr>
      </tbody>
    </table>
  );

const accessButton = (name = 'Paciente de prueba') =>
  screen.getByRole('button', { name: `Accesos de ${name}` });

/** Opens the ring from the row's access button and returns one of its entries. */
const access = async (topic: string, name = 'Paciente de prueba') => {
  if (!screen.queryByRole('menu')) fireEvent.click(accessButton(name));
  return screen.findByRole('menuitem', { name: `${topic} de ${name}` });
};

describe('PatientClinicalAccess', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveFeaturesPolicyStoreForTests({
      ...DEFAULT_ACTIVE_FEATURES_POLICY,
      features: { ...DEFAULT_ACTIVE_FEATURES_POLICY.features, clinicalExplorer: 'active' },
    });
  });

  afterEach(() => {
    resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
  });

  it('omits the clinical explorer entry when the active-feature policy keeps it hidden', () => {
    resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
    renderAccess();
    fireEvent.click(accessButton());
    const menu = screen.getByRole('menu', { name: 'Accesos de Paciente de prueba' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => item.getAttribute('aria-label'))
    ).not.toContain('Explorador clínico de Paciente de prueba');
  });

  it('shows one access button per patient and opens the ring with its four topics around the explorer', async () => {
    renderAccess();

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(accessButton()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(accessButton());

    expect(accessButton()).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Accesos de Paciente de prueba' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map(item => item.getAttribute('aria-label'))
    ).toEqual([
      'Ficha clínica de Paciente de prueba',
      'Laboratorio de Paciente de prueba',
      'Imágenes de Paciente de prueba',
      'Documentos de Paciente de prueba',
      'Explorador clínico de Paciente de prueba',
    ]);
    // The centre takes the focus, so Enter goes straight to the explorer.
    expect(await access('Explorador clínico')).toHaveFocus();
  });

  it('opens the episode in Eloísa from the small mark on the access button, in a new tab', () => {
    renderAccess();

    const eloisa = screen.getByRole('link', { name: 'Abrir a Paciente de prueba en Eloísa' });
    expect(eloisa).toHaveAttribute(
      'href',
      'https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse/141336'
    );
    expect(eloisa).toHaveAttribute('target', '_blank');
    expect(eloisa).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.click(eloisa);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('leaves out the Eloísa mark when the patient has no episode', () => {
    renderAccess({ patient: passportPatient });

    expect(screen.queryByRole('link')).toBeNull();
  });

  it('opens ficha, laboratory and imaging and offers no request when reading', async () => {
    renderAccess();

    fireEvent.click(await access('Laboratorio'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(
      await screen.findByRole('dialog', { name: 'Visualizador de laboratorio' })
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Solicitar exámenes' })).toBeNull();

    fireEvent.click(await access('Imágenes'));
    expect(await screen.findByRole('dialog', { name: 'Visualizador MMRAD' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Solicitar imagen' })).toBeNull();

    fireEvent.click(await access('Ficha clínica'));
    expect(await screen.findByRole('dialog', { name: 'Ficha clínica' })).toHaveTextContent(
      'Panel de Paciente de prueba'
    );
  });

  it('opens the clinical explorer on this patient from the centre, with focus back on the access button', async () => {
    let focusedWhenOpened: Element | null = null;
    openClinicalExplorer.mockImplementation(() => {
      focusedWhenOpened = document.activeElement;
    });
    renderAccess();

    fireEvent.click(await access('Explorador clínico'));

    expect(openClinicalExplorer).toHaveBeenCalledWith({ censusDate: '2026-09-03', bedId: 'R2' });
    // The explorer returns focus to whoever opened it: the access button, never the closed ring.
    expect(focusedWhenOpened).toBe(accessButton());
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('hands laboratory and imaging requests to the row from their viewers', async () => {
    const onRequestExams = vi.fn();
    const onRequestImaging = vi.fn();
    renderAccess({ onRequestExams, onRequestImaging });

    fireEvent.click(await access('Laboratorio'));
    fireEvent.click(await screen.findByRole('button', { name: 'Solicitar exámenes' }));
    expect(onRequestExams).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Visualizador de laboratorio' })).toBeNull();

    fireEvent.click(await access('Imágenes'));
    fireEvent.click(await screen.findByRole('button', { name: 'Solicitar imagen' }));
    expect(onRequestImaging).toHaveBeenCalledTimes(1);
  });

  it('opens documents with their count in the ring', async () => {
    const onViewClinicalDocuments = vi.fn();
    renderAccess({ onViewClinicalDocuments, clinicalDocumentCount: 2 });

    const documents = await access('Documentos');
    expect(documents).toHaveTextContent('2');
    fireEvent.click(documents);
    expect(onViewClinicalDocuments).toHaveBeenCalledTimes(1);
  });

  it('keeps the ring whole and greys out what the patient cannot use', async () => {
    renderAccess({ patient: passportPatient, censusDate: undefined });

    for (const topic of ['Ficha clínica', 'Laboratorio', 'Imágenes', 'Documentos']) {
      expect(await access(topic)).toHaveAttribute('aria-disabled', 'true');
    }
    const explorer = await access('Explorador clínico');
    expect(explorer).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(explorer);
    fireEvent.click(await access('Ficha clínica'));
    expect(openClinicalExplorer).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('still requests directly when nothing can be read yet but the row can edit', async () => {
    const onRequestExams = vi.fn();
    const onRequestImaging = vi.fn();
    renderAccess({ patient: passportPatient, onRequestExams, onRequestImaging });

    fireEvent.click(await access('Laboratorio'));
    fireEvent.click(await access('Imágenes'));

    expect(onRequestExams).toHaveBeenCalledTimes(1);
    expect(onRequestImaging).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers the exam request for a lone K from Eloísa, which stays a passport', async () => {
    const fromEloisa = rayenToPatientData(
      {
        encounterId: '141336',
        run: 'K',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Sintético',
        birthDate: '1990-01-01',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'H5',
        bed: 'C1',
        admissionDatetime: '2026-11-05T10:00:00-06:00',
        diagnosis: 'Diagnóstico sintético',
      },
      new Date('2026-11-07T08:30:00-06:00')
    ).patient;
    expect(fromEloisa).toMatchObject({ rut: 'K', documentType: 'Pasaporte' });
    const onRequestExams = vi.fn();
    renderAccess({
      patient: { ...fromEloisa, bedId: 'R2', patientName: 'Paciente de prueba' },
      onRequestExams,
    });

    fireEvent.click(await access('Laboratorio'));

    expect(onRequestExams).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Visualizador de laboratorio' })).toBeNull();
  });

  it('moves by arrow towards each topic, opens with Enter and closes with Escape', async () => {
    renderAccess();
    await access('Explorador clínico');
    const menu = screen.getByRole('menu');

    fireEvent.keyDown(menu, { key: 'ArrowRight' });
    expect(await access('Laboratorio')).toHaveFocus();
    // The same arrow again goes back to the centre.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(await access('Explorador clínico')).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(await access('Documentos')).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(await access('Ficha clínica')).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(accessButton()).toHaveFocus();

    await access('Explorador clínico');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(await screen.findByRole('dialog', { name: 'Ficha clínica' })).toBeVisible();
  });

  it('closes on an outside click without opening anything', async () => {
    renderAccess();

    fireEvent.click(accessButton());
    const menu = await screen.findByTestId('clinical-access-menu');
    fireEvent.click(menu.previousElementSibling!);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(accessButton()).toHaveFocus();
    expect(openClinicalExplorer).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('follows its access button while the page scrolls and closes once it leaves the screen', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      renderAccess();
      const button = accessButton();
      const place = (top: number) =>
        vi
          .spyOn(button, 'getBoundingClientRect')
          .mockReturnValue(DOMRect.fromRect({ x: 400, y: top, width: 30, height: 30 }));
      place(300);
      fireEvent.click(button);
      const menu = await screen.findByTestId('clinical-access-menu');
      expect(menu.style.top).toBe(`${315 - 92}px`);

      // A scroll still running when the ring opens moves it along instead of closing it.
      place(250);
      fireEvent.scroll(window);
      act(() => vi.advanceTimersToNextFrame());
      expect(screen.getByRole('menu')).toBeInTheDocument();
      expect(menu.style.top).toBe(`${265 - 92}px`);

      place(-40);
      fireEvent.scroll(window);
      act(() => vi.advanceTimersToNextFrame());
      expect(screen.queryByRole('menu')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('still closes with Escape when nothing in the ring can be opened', async () => {
    renderAccess({
      patient: DataFactory.createMockPatient('R2', {
        patientName: 'RN de prueba',
        rut: '',
        clinicalEpisodeId: '',
      }),
      isSubRow: true,
    });

    fireEvent.click(accessButton('RN de prueba'));
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(accessButton('RN de prueba')).toHaveFocus();
  });

  it('gives a crib only its own ficha', async () => {
    const crib = DataFactory.createMockPatient('R2', {
      patientName: 'RN de prueba',
      rut: '',
      clinicalEpisodeId: '141399',
    });
    render(
      <table>
        <tbody>
          <tr>
            <td>
              <PatientClinicalAccess
                patient={crib}
                isSubRow
                censusDate="2026-09-03"
                onRequestExams={vi.fn()}
                onViewClinicalDocuments={vi.fn()}
              />
            </td>
          </tr>
        </tbody>
      </table>
    );

    for (const topic of ['Laboratorio', 'Imágenes', 'Documentos', 'Explorador clínico']) {
      expect(await access(topic, 'RN de prueba')).toHaveAttribute('aria-disabled', 'true');
    }
    fireEvent.click(await access('Ficha clínica', 'RN de prueba'));
    expect(await screen.findByRole('dialog', { name: 'Ficha clínica' })).toHaveTextContent(
      'Panel de RN de prueba'
    );
  });

  it('shows a resting document count badge on the trigger without adding extra buttons', () => {
    const { rerender } = renderAccess({ clinicalDocumentCount: 0 });
    expect(screen.queryByTestId('clinical-access-doc-badge-R2')).toBeNull();

    rerender(
      <table>
        <tbody>
          <tr>
            <td>
              <PatientClinicalAccess
                patient={patient}
                censusDate="2026-09-03"
                clinicalDocumentCount={3}
              />
            </td>
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByTestId('clinical-access-doc-badge-R2')).toHaveTextContent('3');

    rerender(
      <table>
        <tbody>
          <tr>
            <td>
              <PatientClinicalAccess
                patient={patient}
                censusDate="2026-09-03"
                clinicalDocumentCount={12}
              />
            </td>
          </tr>
        </tbody>
      </table>
    );
    expect(screen.getByTestId('clinical-access-doc-badge-R2')).toHaveTextContent('9+');
  });
});
