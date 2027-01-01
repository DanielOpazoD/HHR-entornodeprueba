/**
 * Smoke de la biblioteca clínica sobre el build de preview.
 *
 * Reutiliza la semilla del arnés de preview del censo (sesión E2E + registro
 * persistido) y recorre el botón «Documentos», la búsqueda, un documento y las
 * tres herramientas. Guarda capturas en `CLINICAL_LIBRARY_SHOTS_DIR` (o en el
 * directorio de salida del test) para revisión visual.
 *
 *   PLAYWRIGHT_SKIP_PREVIEW_BUILD=1 npx playwright test -c playwright.preview.config.ts \
 *     e2e/clinical-library-smoke.spec.ts --project=chromium
 */

import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import {
  installSavedSicSignature,
  assertSavedSicSignatureExports,
  logoutDuringSignedSicExport,
} from './fixtures/sicSavedSignature';
import { openPatientClinicalTopic } from './fixtures/patientClinicalTopics';
import { PatientStatus } from '../src/types/domain/patientClassification';
import { buildCanonicalE2ERecord, MOCK_USERS } from './fixtures/auth';
import {
  installPreviewFirebaseRuntime,
  type FirebasePreviewConfig,
} from './fixtures/previewFirebase';

const PREVIEW_DATE = process.env.E2E_FIXED_DATE ?? '2026-04-03';
const SEEDED_PATIENT_NAME = 'PACIENTE VALIDACION PREVIEW';

const seedPersistedSession = async (
  page: Page,
  { uid = MOCK_USERS.admin.uid, withSavedSignature = false, withExtraNurse = false } = {}
) => {
  const bootstrapUser = { ...MOCK_USERS.admin, uid };
  const firebaseConfig = await installPreviewFirebaseRuntime(page);
  const baseRecord = buildCanonicalE2ERecord(PREVIEW_DATE) as Record<string, unknown>;
  const baseBeds = baseRecord.beds as Record<string, Record<string, unknown>>;
  const record = buildCanonicalE2ERecord(PREVIEW_DATE, {
    ...(withExtraNurse && {
      nursesNightShift: ['Titular', ''],
      staffingDetailsV1: {
        day: { nurses: [], tens: [] },
        night: {
          nurses: [
            {
              id: 'test-extra',
              name: 'Refuerzo',
              role: 'nurse',
              slotType: 'extra',
              startTime: '21:00',
              endTime: '23:00',
            },
          ],
          tens: [],
        },
      },
    }),
    beds: {
      ...baseBeds,
      R1: {
        ...baseBeds.R1,
        patientName: SEEDED_PATIENT_NAME,
        biologicalSex: 'Femenino',
        rut: '12345678-5',
        // The shared forms only propose a RUT when this synthetic identity declares its type.
        documentType: 'RUT',
        identityStatus: 'official',
        pathology: 'DIAGNOSTICO PREVIEW',
        age: '44',
        admissionDate: '2026-03-29',
        status: PatientStatus.ESTABLE,
      },
    },
  });

  await page.addInitScript(
    ({
      bootstrapUser,
      date,
      seededRecord,
      runtimeConfig,
    }: {
      bootstrapUser: unknown;
      date: string;
      seededRecord: unknown;
      runtimeConfig: FirebasePreviewConfig;
    }) => {
      // Seed the app, not the isolated PDF frames created by printable documents.
      if (window !== window.top || !/^https?:$/.test(location.protocol)) return;
      const runtimeWindow = window as Window & { __HHR_E2E_OVERRIDE__?: Record<string, unknown> };
      runtimeWindow.__HHR_E2E_OVERRIDE__ = {
        ...(runtimeWindow.__HHR_E2E_OVERRIDE__ || {}),
        [date]: seededRecord,
      };
      localStorage.setItem('hhr_e2e_bootstrap_user', JSON.stringify(bootstrapUser));
      sessionStorage.setItem(
        'firebase:authUser:test:[DEFAULT]',
        JSON.stringify({ uid: 'preview' })
      );
      localStorage.setItem('hhr_firebase_config', JSON.stringify(runtimeConfig));
      const existing = JSON.parse(localStorage.getItem('hanga_roa_hospital_data') || '{}');
      existing[date] = seededRecord;
      localStorage.setItem('hanga_roa_hospital_data', JSON.stringify(existing));
    },
    {
      bootstrapUser,
      date: PREVIEW_DATE,
      seededRecord: record,
      runtimeConfig: firebaseConfig,
    }
  );
  return installSavedSicSignature(page, withSavedSignature ? uid : null);
};

const shotsDir = (): string => {
  const dir = process.env.CLINICAL_LIBRARY_SHOTS_DIR || test.info().outputDir;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const capture = async (page: Page, name: string) => {
  const screenshotPath = path.join(shotsDir(), `${name}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: false });
  await test.info().attach(name, { path: screenshotPath, contentType: 'image/png' });
};

test.describe('Clinical library (preview build)', () => {
  test.describe.configure({ timeout: 90_000 });
  test.use({ viewport: { width: 1440, height: 900 } });

  test('opens the Documentos panel from the census and drives every tool', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    await seedPersistedSession(page);
    await page.goto(`/?date=${PREVIEW_DATE}`);
    await expect(
      page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
    ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });

    // The feature quick actions mount after the startup delay and a lazy chunk.
    const trigger = page.getByTestId('clinical-library-quick-action');
    await expect(trigger).toBeVisible({ timeout: 15_000 });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await capture(page, '01-census-with-documents-button');

    // Shared controls must not wrap the four census cards at the supported laptop width.
    await page.setViewportSize({ width: 1024, height: 768 });
    const toolbarCards = page
      .getByTestId('census-staff-and-sync')
      .locator(
        '.census-toolbar-staff > .census-toolbar-card, [data-testid="rayen-operations-bar"], [data-testid="census-summary-switcher"]'
      );
    await expect(toolbarCards).toHaveCount(4);
    const bounds = await toolbarCards.evaluateAll(elements =>
      elements.map(element => {
        const box = element.getBoundingClientRect();
        return { top: box.top, left: box.left, right: box.right };
      })
    );
    const firstCard = bounds[0];
    expect(firstCard).toBeDefined();
    for (const box of bounds) {
      expect(Math.abs(box.top - firstCard!.top)).toBeLessThanOrEqual(1);
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(1024);
    }
    await capture(page, '01b-census-four-cards-1024');
    await page.setViewportSize({ width: 1440, height: 900 });

    await trigger.click();
    const drawer = page.getByTestId('clinical-library-drawer');
    await expect(drawer).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('dialog', { name: 'Documentos y herramientas' })).toBeVisible();
    await expect(page.getByRole('searchbox')).toBeFocused();
    await expect(drawer.getByTestId('library-document-consentimiento-informado')).toBeVisible();
    await expect(drawer.getByTestId('library-tool-clinical-checklists')).toHaveCount(0);
    await expect(drawer.getByText('Aún no hay protocolos publicados')).toHaveCount(0);
    await expect(drawer.getByRole('button', { name: 'Protocolos' })).toHaveCount(0);
    // Las categorías se ajustan en varias líneas sin barra de desplazamiento horizontal.
    const categoryGroup = drawer.getByRole('group', { name: 'Categorías' });
    expect(
      await categoryGroup.evaluate(element => element.scrollWidth <= element.clientWidth)
    ).toBe(true);
    await drawer.getByTestId('library-favorite-consentimiento-informado').click();
    await drawer.getByRole('button', { name: /^Favoritos/ }).click();
    await expect(drawer.getByTestId('library-document-consentimiento-informado')).toBeVisible();
    await drawer.getByTestId('library-favorite-consentimiento-informado').click();
    await drawer.getByRole('button', { name: 'Todo' }).click();
    const searchField = page.getByRole('searchbox');
    await expect(searchField).toHaveClass(/hhr-field/);
    await searchField.focus();
    await expect(searchField).toHaveCSS('outline-style', 'solid');
    await expect(searchField).toHaveCSS('outline-width', '2px');
    await expect(
      drawer.getByRole('button', { name: 'Cerrar documentos', exact: true })
    ).toHaveClass(/hhr-button--icon/);
    await capture(page, '02-documents-panel');

    await page.getByRole('searchbox').fill('imagenologia');
    await expect(drawer.getByTestId('library-document-solicitud-imagenologia')).toBeVisible();
    await expect(drawer.getByTestId('library-document-consentimiento-informado')).toHaveCount(0);
    await capture(page, '03-search-imagenologia');
    await page.getByRole('button', { name: 'Limpiar búsqueda' }).click();

    // El preview debe servir el PDF real que imprime la fila.
    await expect(
      drawer
        .getByTestId('library-document-solicitud-tuberculosis')
        .getByRole('button', { name: /^Imprimir/ })
    ).toBeVisible();
    const pdfResponse = await page.request.get(
      '/docs/biblioteca/solicitud-tuberculosis-minsal.pdf'
    );
    expect(pdfResponse.status()).toBe(200);
    expect(pdfResponse.headers()['content-type']).toContain('pdf');

    // Carátula de traslado permanece en Documentos y se prellena con el paciente del censo.
    await expect(drawer.getByTestId('library-tool-infusion')).toHaveCount(0);
    await drawer.getByTestId('library-tool-transfer-cover').click();
    await page.evaluate(() => {
      const runtimeWindow = window as Window & { __hhrPrintedHtml?: string };
      runtimeWindow.open = (() => ({
        document: {
          open: () => undefined,
          write: (html: string) => {
            runtimeWindow.__hhrPrintedHtml = html;
          },
          close: () => undefined,
          readyState: 'complete',
        },
        focus: () => undefined,
        print: () => undefined,
        setTimeout: (callback: () => void) => callback(),
        addEventListener: () => undefined,
      })) as unknown as typeof window.open;
    });
    await drawer.getByLabel('Desde el censo').selectOption('R1');
    await expect(drawer.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);
    await expect(drawer.getByLabel('Fecha de ingreso a Hospital Hanga Roa')).toHaveValue(
      '2026-03-29'
    );
    await capture(page, '08-transfer-cover');
    await drawer.getByTestId('transfer-cover-print').click();
    const printedHtml = await page.evaluate(
      () => (window as Window & { __hhrPrintedHtml?: string }).__hhrPrintedHtml ?? ''
    );
    expect(printedHtml).toContain('legal landscape');
    expect(printedHtml).toContain(SEEDED_PATIENT_NAME);
    expect(printedHtml).toContain('12345678-5');
    expect(printedHtml).toContain('Fecha de ingreso a Hospital Hanga Roa');
    expect(printedHtml).toContain('29-03-2026');

    // Minimizar la carátula y abrir UCI desde «⋯» debe dejar clickeable el dock flotante sobre el panel UCI.
    await drawer.getByTestId('clinical-library-minimize').click();
    const dock = page.getByTestId('clinical-library-minimized-dock');
    await expect(dock).toBeVisible();
    const optionsTrigger = page.getByRole('button', { name: 'Más opciones del censo' });
    await optionsTrigger.click();
    await page.getByRole('button', { name: 'Calculadoras y apoyo UCI' }).click();
    const icuDrawer = page.getByTestId('clinical-icu-drawer');
    await expect(icuDrawer).toBeVisible();
    await dock.getByRole('button', { name: /Restaurar/i }).click();
    await expect(icuDrawer).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await expect(drawer.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);

    await drawer.getByRole('button', { name: 'Volver a la biblioteca' }).click();
    await drawer.getByRole('button', { name: 'Salir y descartar' }).click();
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Calculadoras y apoyo UCI se abren de forma independiente desde el menú «⋯» del censo.
    await optionsTrigger.click();
    await page.getByRole('button', { name: 'Calculadoras y apoyo UCI' }).click();
    await expect(icuDrawer).toBeVisible();
    await expect(icuDrawer.getByRole('searchbox')).toHaveCount(0);

    await icuDrawer.getByTestId('library-tool-infusion').click();
    await expect(icuDrawer.getByTestId('library-tool-infusion')).toBeVisible();
    await expect(icuDrawer.locator('label').filter({ hasText: /^Peso$/ })).toHaveCSS(
      'font-size',
      '12px'
    );
    await icuDrawer.getByLabel('Peso').fill('70');
    await icuDrawer.getByLabel('Dosis indicada').fill('0,1');
    await expect(icuDrawer.getByTestId('infusion-result')).toContainText('26,3');
    await expect(icuDrawer.getByTestId('infusion-range')).toHaveAttribute(
      'data-assessment',
      'within'
    );
    await capture(page, '04-infusion-noradrenalina');

    await icuDrawer.getByRole('button', { name: 'Volver a calculadoras' }).click();
    await icuDrawer.getByTestId('library-tool-dosing').click();
    await icuDrawer.getByLabel('Edad').fill('60');
    await icuDrawer.getByLabel('Peso real').fill('70');
    await icuDrawer.getByLabel('Talla').fill('170');
    await icuDrawer.getByLabel('Creatinina').fill('1');
    await icuDrawer.getByLabel('Dosis por kilo').fill('1,5');
    await expect(icuDrawer.getByTestId('dosing-clearance')).toContainText('78');
    await expect(icuDrawer.getByTestId('dosing-total')).toContainText('105');
    await capture(page, '05-dosing');

    await icuDrawer.getByRole('button', { name: 'Volver a calculadoras' }).click();
    await icuDrawer.getByTestId('library-tool-critical-medications').click();
    await expect(icuDrawer.getByTestId('critical-medication-dopamina')).toContainText(
      '250 mg/5 mL'
    );
    await capture(page, '09-critical-medications');

    await icuDrawer.getByRole('button', { name: 'Volver a calculadoras' }).click();
    await icuDrawer.getByTestId('library-tool-scores').click();
    await icuDrawer.getByRole('button', { name: 'Glasgow' }).click();
    await icuDrawer.getByLabel(/^Espontánea/).check();
    await icuDrawer.getByLabel(/^Orientado/).check();
    await icuDrawer.getByLabel(/^Obedece órdenes/).check();
    await expect(icuDrawer.getByTestId('score-result')).toHaveAttribute('data-band', 'Leve');
    await capture(page, '06-scores-glasgow');

    // Dentro de una calculadora UCI, Escape vuelve a la lista; en la lista, cierra el panel y devuelve el foco.
    await page.keyboard.press('Escape');
    await expect(icuDrawer.getByTestId('library-tool-scores')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(icuDrawer).toHaveCount(0);
    await expect(optionsTrigger).toBeFocused();

    // Pantalla angosta: el botón conserva su nombre y el panel ocupa el ancho útil.
    await page.setViewportSize({ width: 375, height: 812 });
    const mobileTrigger = page.getByTestId('clinical-library-quick-action');
    await expect(mobileTrigger).toBeVisible();
    await mobileTrigger.click();
    await expect(page.getByTestId('clinical-library-drawer')).toBeVisible();
    const box = await page.getByTestId('clinical-library-drawer').boundingBox();
    // El overlay inset-0 mide el área de posicionamiento fijo, descontando el gutter.
    // clientWidth puede incluirlo cuando el scroll está bloqueado al abrir el modal.
    const overlayBox = await page.getByTestId('clinical-library-overlay').boundingBox();
    expect(overlayBox).not.toBeNull();
    expect(box?.width).toBe(overlayBox!.width);
    expect(box?.x).toBe(0);
    await capture(page, '07-mobile-panel');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('clinical-library-drawer')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });
});

test('prints the nursing guide and CNAF from both document entry points', async ({ page }) => {
  page.setDefaultTimeout(12000);
  test.setTimeout(90_000);
  await seedPersistedSession(page, { withExtraNurse: true });
  await page.goto(`/?date=${PREVIEW_DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });

  const checkPrint = async (title: string) => {
    const frame = page.getByTitle(title, { exact: true });
    await expect(frame.contentFrame().locator('img')).toHaveJSProperty('complete', true);
    expect(
      await frame
        .contentFrame()
        .locator('img')
        .evaluate(img => (img as HTMLImageElement).naturalWidth)
    ).toBeGreaterThan(0);
    const html = await frame.getAttribute('srcdoc');
    const paper = await page.context().newPage();
    try {
      await paper.setContent(html!.replace('<head>', `<head><base href="${page.url()}">`));
      const pdf = await PDFDocument.load(await paper.pdf({ preferCSSPageSize: true }));
      expect(pdf.getPageCount()).toBe(1);
      expect(pdf.getPage(0).getSize()).toEqual({ width: 612, height: 792 });
    } finally {
      await paper.close();
    }
    await frame.evaluate(element => {
      const target = (element as HTMLIFrameElement).contentWindow!;
      target.print = () => element.setAttribute('data-printed', 'true');
    });
    await page.getByRole('button', { name: 'Imprimir', exact: true }).click();
    await expect(frame).toHaveAttribute('data-printed', 'true');
  };
  await capture(page, 'nursing-corner');
  await page.getByRole('button', { name: 'Guía de trabajo diario de enfermería' }).click();
  const guide = page.getByTestId('nursing-work-sheet');
  await guide.getByRole('combobox').selectOption('night');
  await expect(guide.getByLabel('Enfermería del turno')).toHaveValue('Titular · Refuerzo');
  await guide.getByLabel('Enfermería del turno').fill('Equipo de prueba');
  const sheet = guide.frameLocator('iframe');
  await expect(sheet.locator('.staff')).toHaveText('Equipo de prueba');
  await expect(sheet.locator('.shift')).toContainText('Noche');
  await expect(sheet.locator('tbody tr')).toHaveCount(22);
  await expect(sheet.locator('tbody tr').first()).toContainText(SEEDED_PATIENT_NAME);
  await expect(sheet.locator('tbody tr').nth(17)).toContainText('H6C2');
  await expect(sheet.locator('body')).not.toContainText('12345678-5');
  await capture(page, 'nursing-guide');
  await checkPrint('Vista previa de la guía de trabajo diario');
  await guide.getByRole('button', { name: 'Cerrar modal' }).click();

  await page.getByTestId('clinical-library-quick-action').click();
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer.getByRole('button', { name: 'Cuidados' }).click();
  const card = drawer.getByTestId('library-document-registro-cnaf');
  const blank = await page.request.get('/docs/biblioteca/registro-cnaf.pdf');
  expect((await PDFDocument.load(await blank.body())).getPageCount()).toBe(1);
  await card.getByRole('button', { name: /^Completar/ }).click();
  const selector = drawer.getByLabel('Desde el censo');
  const option = selector.locator('option').filter({ hasText: SEEDED_PATIENT_NAME });
  await selector.selectOption((await option.getAttribute('value'))!);
  const cnaf = drawer.frameLocator('iframe');
  await expect(cnaf.locator('.identity')).toContainText(SEEDED_PATIENT_NAME);
  await expect(cnaf.locator('.identity')).toContainText('12345678-5');
  await expect(cnaf.locator('.identity')).toContainText('44 años');
  await expect(cnaf.locator('.controls tr')).toHaveCount(15);
  await expect(cnaf.locator('.controls td')).toHaveCount(15 * 13);
  await drawer
    .getByLabel('Diagnóstico para impresión')
    .fill('Prueba de texto extenso. '.repeat(120));
  await expect(drawer.getByText(/Abrevia el diagnóstico/)).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Imprimir', exact: true })).toBeDisabled();
  await drawer.getByLabel('Diagnóstico para impresión').fill('Ejemplo para imprimir');
  await expect(cnaf.locator('.diagnosis')).toContainText('Ejemplo para imprimir');
  await expect(cnaf.locator('.cabrini input')).toHaveCount(13);
  await expect(cnaf.locator('.cabrini input:checked')).toHaveCount(0);
  await expect(cnaf.locator('.risk')).toContainText('2 h ROX < 2,85');
  await expect(cnaf.locator('.risk')).toContainText('6 h ROX < 3,47');
  await expect(cnaf.locator('.risk')).toContainText('12 h ROX < 3,85');
  await expect(cnaf.locator('.rox cite')).toContainText('10.1164/rccm.201803-0589OC');
  await cnaf.getByRole('checkbox', { name: 'FR · 1 punto' }).check();
  await cnaf.getByRole('checkbox', { name: 'FR · 2 puntos' }).check();
  await expect(cnaf.getByRole('checkbox', { name: 'FR · 1 punto' })).not.toBeChecked();
  await drawer.getByLabel('Diagnóstico para impresión').fill('Ejemplo revisado');
  await expect(cnaf.locator('.diagnosis')).toContainText('Ejemplo revisado');
  await expect(cnaf.getByRole('checkbox', { name: 'FR · 2 puntos' })).toBeChecked();
  await drawer.getByLabel('Incluir Cabrini y ROX').uncheck();
  await expect(cnaf.locator('.controls.expanded')).toBeVisible();
  await expect(cnaf.locator('.cabrini, .rox')).toHaveCount(0);
  await checkPrint('Vista previa de CNAF');
  await drawer.getByLabel('Incluir Cabrini y ROX').check();
  await expect(cnaf.getByRole('checkbox', { name: 'FR · 2 puntos' })).toBeChecked();
  await capture(page, 'cnaf-library');
  await checkPrint('Vista previa de CNAF');
  await drawer.getByRole('button', { name: 'Cerrar documentos', exact: true }).click();

  const warning = drawer.getByRole('alertdialog');
  await expect(warning).toContainText('¿Salir de la planilla CNAF?');
  await warning.getByRole('button', { name: 'Seguir editando' }).click();
  await expect(cnaf.getByRole('checkbox', { name: 'FR · 2 puntos' })).toBeChecked();
  await drawer.getByRole('button', { name: 'Cerrar documentos', exact: true }).click();
  await warning.getByRole('button', { name: 'Salir y descartar' }).click();

  await openPatientClinicalTopic(page, 'R1', 'Documentos');
  await page.getByRole('button', { name: 'Planilla CNAF' }).click();
  const fromPatient = page.getByTitle('Vista previa de CNAF', { exact: true }).contentFrame();
  await expect(fromPatient.locator('.identity')).toContainText(SEEDED_PATIENT_NAME);
  await expect(fromPatient.locator('.diagnosis')).toContainText('DIAGNOSTICO PREVIEW');
  await expect(fromPatient.locator('.cabrini input')).toHaveCount(13);
  await expect(fromPatient.locator('.cabrini input:checked')).toHaveCount(0);
  await capture(page, 'cnaf-patient');
  const criterion = fromPatient.getByRole('checkbox', { name: 'UMA · 1 punto' });
  await criterion.check();
  const closeSheet = page
    .getByRole('dialog')
    .filter({ has: page.getByTitle('Vista previa de CNAF') })
    .last()
    .getByRole('button', { name: 'Cerrar modal' });
  await closeSheet.click();
  const keepEditing = page.getByRole('button', { name: 'Seguir editando' });
  await expect(keepEditing).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Salir y descartar' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(keepEditing).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(closeSheet).toBeFocused();
  await expect(criterion).toBeChecked();
  await criterion.uncheck();
  await closeSheet.click();
  await expect(page.getByTitle('Vista previa de CNAF')).toHaveCount(0);
});

test('fills the glycemia log from the census and generates a printable one-page sheet', async ({
  page,
}) => {
  await seedPersistedSession(page);
  await page.goto(`/?date=${PREVIEW_DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
  await page.getByTestId('clinical-library-quick-action').click({ timeout: 15_000 });
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer.getByRole('button', { name: 'Cuidados' }).click();
  await drawer.getByRole('searchbox').fill('glicemia');
  const card = drawer.getByTestId('library-document-registro-glicemia');
  await expect(card.getByRole('link', { name: /^Descargar/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Imprimir/ })).toBeVisible();
  const blank = await page.request.get('/docs/biblioteca/registro-glicemia.pdf');
  expect(blank.ok()).toBe(true);
  expect((await PDFDocument.load(await blank.body())).getPageCount()).toBe(1);
  await card.getByRole('button', { name: /^Completar/ }).click();
  const editor = drawer.getByTestId('library-tool-registro-glicemia');
  const selector = editor.getByLabel('Desde el censo');
  const option = selector.locator('option').filter({ hasText: SEEDED_PATIENT_NAME });
  await selector.selectOption((await option.getAttribute('value')) ?? '');
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);
  await expect(editor.getByLabel('RUT')).toHaveValue('12345678-5');
  await editor.getByLabel('Dosis de insulinoterapia').fill('Pauta de prueba');
  await editor.getByLabel('Metas metabólicas').check();
  await editor.getByLabel('Hb glicosilada').fill('Meta individual');
  await editor.getByLabel('Glicemia ayuno, fila 1', { exact: true }).fill('105');
  await capture(page, 'glycemia-log');
  await page.evaluate(() => {
    const runtimeWindow = window as Window & { __hhrPrintedHtml?: string };
    runtimeWindow.open = (() => ({
      document: {
        open: () => undefined,
        write: (html: string) => {
          runtimeWindow.__hhrPrintedHtml = html;
        },
        close: () => undefined,
        readyState: 'complete',
      },
      focus: () => undefined,
      print: () => undefined,
      setTimeout: (callback: () => void) => callback(),
    })) as unknown as typeof window.open;
  });
  await editor.getByRole('button', { name: 'Imprimir', exact: true }).click();
  const printed = await page.evaluate(
    () => (window as Window & { __hhrPrintedHtml?: string }).__hhrPrintedHtml ?? ''
  );
  expect(printed).toContain(SEEDED_PATIENT_NAME);
  expect(printed).toContain('12345678-5');
  const paper = await page.context().newPage();
  try {
    await paper.setContent(printed);
    await expect(paper.getByRole('cell', { name: '105', exact: true })).toBeVisible();
    await expect(paper.locator('tbody tr')).toHaveCount(30);
    const pdf = await paper.pdf({ preferCSSPageSize: true, printBackground: true });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  } finally {
    await paper.close();
  }

  // Reusing the open form for another patient manually blocks printing until prior clinical data is cleared.
  await editor.getByLabel('Filas').fill('31');
  await editor.getByLabel('Glicemia ayuno, fila 31', { exact: true }).fill('118');
  await editor.getByLabel('Nombre y apellidos').fill('OTRO PACIENTE SINTÉTICO');
  await editor.getByLabel('RUT').fill('22.222.222-2');
  const printButton = editor.getByRole('button', { name: 'Imprimir', exact: true });
  await expect(printButton).toBeDisabled();
  await editor.getByRole('button', { name: 'Iniciar ficha sin datos previos' }).click();
  await expect(selector).toHaveValue('');
  await expect(printButton).toBeEnabled();
  await printButton.click();
  const reprinted = await page.evaluate(
    () => (window as Window & { __hhrPrintedHtml?: string }).__hhrPrintedHtml ?? ''
  );
  expect(reprinted).toContain('OTRO PACIENTE SINTÉTICO');
  expect(reprinted).toContain('22.222.222-2');
  expect(reprinted).not.toContain(SEEDED_PATIENT_NAME);
  expect(reprinted).not.toContain('12345678-5');
  expect(reprinted).not.toContain('Pauta de prueba');
  expect(reprinted).not.toContain('Meta individual');
  expect(reprinted).not.toContain('105');
  expect(reprinted).not.toContain('118');
  const reassignedPaper = await page.context().newPage();
  try {
    await reassignedPaper.setContent(reprinted);
    await expect(reassignedPaper.locator('tbody tr')).toHaveCount(31);
    const pdf = await reassignedPaper.pdf({ preferCSSPageSize: true, printBackground: true });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(2);
  } finally {
    await reassignedPaper.close();
  }
});

test('completes and downloads an internal DIAT with no patient context', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await seedPersistedSession(page);
  await page.goto(`/?date=${PREVIEW_DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
  await page.getByTestId('clinical-library-quick-action').click({ timeout: 15_000 });
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer.getByRole('searchbox').fill('DIAT');
  await drawer
    .getByTestId('library-document-denuncia-accidente-trabajo-diat')
    .getByRole('button', { name: /^Completar/ })
    .click();
  await expect(drawer.getByText('Uso interno del personal · Ingreso manual')).toBeVisible();
  await expect(drawer.getByLabel('Origen de los datos')).toHaveCount(0);
  const worker = drawer.getByLabel('Nombres y apellidos del trabajador/a');
  await expect(worker).toHaveValue('');
  await drawer.getByLabel('Nombre o razón social').fill('EMPLEADOR DE PRUEBA');
  await worker.fill('Ángela Ñaña de Prueba');
  await drawer.getByLabel('Fecha de nacimiento').fill('1985-06-21');
  await drawer.getByLabel('Fecha del accidente').fill('2026-04-03');
  await drawer.getByLabel('Hora del accidente', { exact: true }).fill('18:40');
  await drawer.getByLabel('Descripción del accidente').fill('Primera línea.\nSegunda línea.');
  await drawer.getByLabel('Trabajo habitual del trabajador/a').fill('Técnica en mantención');
  await drawer.getByRole('button', { name: '¿Realizaba su trabajo habitual?: No' }).click();
  await drawer.getByLabel('Tipo de accidente', { exact: true }).selectOption('trayecto');
  await drawer.getByLabel('Tipo de trayecto (si corresponde)').selectOption('trabajo_domicilio');
  await drawer.getByRole('checkbox', { name: 'Testigos' }).check();
  await drawer.getByLabel('Firma del denunciante (nombre escrito)').fill('René de Prueba');
  await drawer.getByRole('button', { name: 'Vista previa' }).click();
  const preview = drawer.getByTitle(
    'Denuncia Individual de Accidente del Trabajo (DIAT) · PDF para imprimir'
  );
  await expect(preview).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Imprimir' })).toBeEnabled();
  const pending = page.waitForEvent('download');
  await drawer.getByRole('button', { name: 'PDF imprimible' }).click();
  const pdfPath = test.info().outputPath('diat-imprimible.pdf');
  await (await pending).saveAs(pdfPath);
  const pdf = await PDFDocument.load(new Uint8Array(fs.readFileSync(pdfPath)));
  expect(pdf.getPageCount()).toBe(2);

  await page.setViewportSize({ width: 375, height: 812 });
  await worker.scrollIntoViewIfNeeded();
  await expect(worker).toHaveValue('Ángela Ñaña de Prueba');
  const editor = drawer.getByTestId('library-tool-clinical-form');
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await capture(page, 'diat-editor-mobile');
  expect(pageErrors).toEqual([]);
});

test.describe('MEDIF availability', () => {
  test.use({ serviceWorkers: 'block' });

  test('loads the editor on opening and can discard a dirty form offline', async ({
    page,
    context,
  }) => {
    await seedPersistedSession(page);
    await page.goto(`/?date=${PREVIEW_DATE}`);
    await page.getByTestId('clinical-library-quick-action').click();
    const drawer = page.getByTestId('clinical-library-drawer');
    const medif = drawer
      .getByTestId('library-document-medif-latam')
      .getByRole('button', { name: /Completar/i });
    const passenger = drawer.locator('#medif-p1_nombre_pasajero');
    await expect(medif).toBeVisible();

    // Hold new scripts after the library is usable, irrespective of their filenames.
    let releaseScripts!: () => void;
    const scriptsMayLoad = new Promise<void>(resolve => {
      releaseScripts = resolve;
    });
    await page.route('**/assets/*.js', async route => {
      await scriptsMayLoad;
      await route.continue();
    });
    try {
      await Promise.all([
        page.waitForRequest(request => request.resourceType() === 'script'),
        medif.click(),
      ]);
      await expect(drawer.getByRole('status')).toBeVisible();
      await expect(passenger).toHaveCount(0);
    } finally {
      releaseScripts();
    }
    await passenger.fill('BORRADOR SINTÉTICO');
    await page.unroute('**/assets/*.js');
    await context.setOffline(true);

    const back = drawer.getByRole('button', { name: 'Volver a la biblioteca' });
    const confirmation = drawer.getByRole('alertdialog', { name: '¿Salir del MEDIF?' });
    await back.click();
    await confirmation.getByRole('button', { name: 'Seguir editando' }).click();
    await expect(passenger).toHaveValue('BORRADOR SINTÉTICO');
    await back.click();
    await confirmation.getByRole('button', { name: 'Salir y descartar' }).click();
    await expect(passenger).toHaveCount(0);
    await medif.click();
    await expect(passenger).toHaveValue('');
  });
});

test('fills the compact MEDIF from the census, restores its preset and prints the original PDF', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await seedPersistedSession(page);
  await page.goto(`/?date=${PREVIEW_DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
  await page.getByTestId('clinical-library-quick-action').click({ timeout: 15_000 });
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer
    .getByTestId('library-document-medif-latam')
    .getByRole('button', { name: /Completar/i })
    .click();
  const editor = drawer.getByTestId('library-tool-medif');
  await expect(editor.locator('#medif-p1_nombre_pasajero')).toBeVisible();
  await expect(editor.getByRole('tablist')).toHaveCount(0);
  await expect(editor.locator('#medif-p2_instrucciones_si')).toBeAttached();
  await expect(editor.locator('#medif-p2_nombre_paciente')).toHaveCount(0);
  await expect(editor.locator('#medif-p2_edad')).toHaveCount(0);
  await expect(editor.locator('#medif-p1_seguro_viaje')).toHaveCount(0);
  await expect(editor.locator('#medif-p3_firma_medico_texto')).toHaveCount(0);
  await expect(editor.locator('#medif-p2_prognosis')).toHaveCount(0);
  await expect(
    editor.getByRole('navigation', { name: 'Bloques del formulario MEDIF' })
  ).toHaveCount(0);
  await expect(
    editor.getByRole('textbox', { name: 'Fecha del vuelo', exact: true })
  ).toBeAttached();
  await expect(editor.getByRole('button', { name: /^(Anterior|Siguiente)$/ })).toHaveCount(0);

  const source = editor.getByLabel('Origen de los datos');
  const patientKey = await source
    .locator('option')
    .filter({ hasText: SEEDED_PATIENT_NAME })
    .getAttribute('value');
  expect(patientKey).toBeTruthy();
  await source.selectOption(patientKey!);
  await expect(editor.locator('#medif-p1_nombre_pasajero')).toHaveValue(SEEDED_PATIENT_NAME);
  await expect(editor.locator('#medif-p1_edad')).toHaveValue('44');
  await expect(editor.locator('#medif-p2_diagnostico_actual')).toHaveValue('DIAGNOSTICO PREVIEW');
  await expect(editor.locator('#medif-p2_genero')).toHaveValue('Femenino');
  await expect(editor.locator('#medif-p2_contagiosa_fecha_tipo')).toHaveValue('29/03/2026');
  await expect(editor.locator('#medif-p2_comer_si')).not.toBeChecked();
  await editor.locator('#medif-p2_medicacion_previa_si').check();
  await editor.getByRole('button', { name: 'Respuestas habituales', exact: true }).click();
  await expect(editor.locator('#medif-p2_comer_si')).toBeChecked();
  await expect(editor.locator('#medif-p1_especiales_no')).toBeChecked();
  await expect(editor.locator('#medif-p2_instrucciones_si')).toBeChecked();
  await expect(editor.locator('#medif-p2_medicacion_previa_si')).toBeChecked();
  await expect(editor.locator('#medif-p2_medicacion_previa_no')).not.toBeChecked();
  await expect(editor.locator('#medif-p1_itinerario_1_desde')).toHaveCount(0);
  await expect(editor.locator('#medif-p1_itinerario_1_hacia')).toHaveCount(0);
  await expect(
    editor.getByRole('textbox', { name: 'Nombre del médico tratante', exact: true })
  ).toHaveCount(1);
  await expect(editor.locator('#medif-p1_medico_autorizado')).toHaveCount(0);
  await expect(editor.locator('#medif-p3_medico_declaracion')).toHaveCount(0);
  await editor.locator('#medif-p2_nombre_medico').fill('Dra. PRUEBA MEDIF');
  await editor.locator('#medif-p3_fecha_declaracion').fill('16/10/2026');
  await expect(editor.locator('#medif-p1_declaracion_fecha')).toHaveCount(0);

  await editor.getByRole('button', { name: 'Configurar MEDIF', exact: true }).click();
  await editor.getByRole('tab', { name: 'Preferencias', exact: true }).click();
  await expect(editor.getByText(/46\s+de\s+137\s+casilleros ocultos/)).toBeVisible();
  await editor.getByRole('button', { name: 'Mostrar todos', exact: true }).click();
  await editor.getByRole('tab', { name: 'Formulario', exact: true }).click();
  await editor.locator('#medif-p1_seguro_viaje').fill('DATO OCULTO DE PRUEBA');
  await editor.getByRole('tab', { name: 'Preferencias', exact: true }).click();
  await editor.getByRole('button', { name: 'Restaurar selección MEDIF', exact: true }).click();
  await expect(editor.getByText(/46\s+de\s+137\s+casilleros ocultos/)).toBeVisible();
  const preferencesDownload = page.waitForEvent('download');
  await editor.getByRole('button', { name: 'Exportar preferencias', exact: true }).click();
  const preferencesPath = test.info().outputPath('medif-preferencias.json');
  await (await preferencesDownload).saveAs(preferencesPath);
  const preferences = JSON.parse(fs.readFileSync(preferencesPath, 'utf8'));
  expect(Object.keys(preferences).sort()).toEqual(['hiddenFieldIds', 'version']);
  expect(preferences.version).toBe(4);
  expect(preferences.hiddenFieldIds).toHaveLength(46);
  expect(preferences.hiddenFieldIds).toContain('p1_seguro_viaje');

  await editor.getByRole('tab', { name: 'Formulario', exact: true }).click();
  await expect(editor.locator('#medif-p1_seguro_viaje')).toHaveCount(0);
  await editor.getByRole('button', { name: 'Configurar MEDIF', exact: true }).click();
  await expect(editor.getByRole('tablist')).toHaveCount(0);
  const editableDownload = page.waitForEvent('download');
  await editor.getByRole('button', { name: 'PDF editable', exact: true }).click();
  const editablePath = test.info().outputPath('medif-editable.pdf');
  await (await editableDownload).saveAs(editablePath);
  const editable = await PDFDocument.load(new Uint8Array(fs.readFileSync(editablePath)));
  for (const id of ['p2_nombre_medico', 'p1_medico_autorizado', 'p3_medico_declaracion']) {
    expect(editable.getForm().getTextField(id).getText()).toBe('Dra. PRUEBA MEDIF');
  }
  expect(editable.getForm().getTextField('p1_itinerario_1_desde').getText()).toBe('Isla de Pascua');
  expect(editable.getForm().getTextField('p1_itinerario_1_hacia').getText()).toBe('Santiago');
  expect(editable.getForm().getTextField('p3_fecha_declaracion').getText()).toBe('16/10/2026');
  expect(editable.getForm().getTextField('p1_declaracion_fecha').getText()).toBe('16/10/2026');
  expect(editable.getForm().getTextField('p2_comer_si').getText()).toBe('X');
  expect(editable.getForm().getTextField('p1_especiales_no').getText()).toBe('X');
  expect(editable.getForm().getTextField('p2_instrucciones_si').getText()).toBe('X');
  expect(editable.getForm().getTextField('p2_medicacion_previa_si').getText()).toBe('X');
  expect(editable.getForm().getTextField('p2_medicacion_previa_no').getText() || '').toBe('');
  expect(editable.getForm().getTextField('p2_genero').getText()).toBe('Femenino');
  expect(editable.getForm().getTextField('p2_contagiosa_fecha_tipo').getText()).toBe('29/03/2026');
  const pdfDownload = page.waitForEvent('download');
  await editor.getByRole('button', { name: 'PDF imprimible', exact: true }).click();
  const pdfPath = test.info().outputPath('medif-imprimible.pdf');
  await (await pdfDownload).saveAs(pdfPath);
  const pdf = await PDFDocument.load(new Uint8Array(fs.readFileSync(pdfPath)));
  expect(pdf.getPageCount()).toBe(3);
  expect(pdf.getForm().getFields()).toHaveLength(0);

  await source.selectOption('');
  await editor.getByRole('button', { name: 'Reemplazar todos los datos', exact: true }).click();
  await expect(editor.locator('#medif-p1_nombre_pasajero')).toHaveValue('');
  await expect(editor.locator('#medif-p2_diagnostico_actual')).toHaveValue('');
  await expect(editor.locator('#medif-p2_nombre_medico')).toHaveValue('');
  await expect(editor.locator('#medif-p2_genero')).toHaveValue('');
  await expect(editor.locator('#medif-p2_contagiosa_fecha_tipo')).toHaveValue('');
  await expect(editor.locator('#medif-p2_comer_si')).not.toBeChecked();
  await expect(editor.locator('#medif-p1_seguro_viaje')).toHaveCount(0);
  await capture(page, '10-medif-compact-desktop');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(editor.locator('#medif-p1_nombre_pasajero')).toBeVisible();
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true
  );
  await capture(page, '11-medif-compact-mobile');
  expect(pageErrors).toEqual([]);
});

test('fills shared forms from the census and manually, retaining original print pages', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await seedPersistedSession(page);
  await page.goto(`/?date=${PREVIEW_DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
  await page.getByTestId('clinical-library-quick-action').click({ timeout: 15_000 });
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer
    .getByTestId('library-document-solicitud-laboratorio-policlinico')
    .getByRole('button', { name: /^Completar/ })
    .click();
  const editor = drawer.getByTestId('library-tool-clinical-form');
  const source = editor.getByLabel('Origen de los datos');
  const key = await source
    .locator('option')
    .filter({ hasText: SEEDED_PATIENT_NAME })
    .getAttribute('value');
  await source.selectOption(key!);
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);
  await expect(editor.getByLabel('RUT', { exact: true })).toHaveValue('12345678-5');
  await editor.getByRole('checkbox', { name: 'Hemograma', exact: true }).check();
  const downloadForm = async (name: string, pages: number) => {
    const pending = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'PDF imprimible', exact: true }).click();
    const file = test.info().outputPath(name + '.pdf');
    await (await pending).saveAs(file);
    const pdf = await PDFDocument.load(new Uint8Array(fs.readFileSync(file)));
    expect(pdf.getPageCount()).toBe(pages);
    expect(pdf.getForm().getFields()).toHaveLength(0);
  };
  await downloadForm('laboratorio-censo', 1);
  await editor.getByRole('button', { name: 'Variables y preferencias', exact: true }).click();
  await editor.getByRole('checkbox', { name: 'Mostrar RUT', exact: true }).uncheck();
  const configDownload = page.waitForEvent('download');
  await editor.getByRole('button', { name: 'Exportar preferencias', exact: true }).click();
  const configPath = test.info().outputPath('formularios-preferencias.json');
  await (await configDownload).saveAs(configPath);
  const configuration = fs.readFileSync(configPath, 'utf8');
  expect(configuration).toContain('paciente_rut');
  expect(configuration).not.toContain(SEEDED_PATIENT_NAME);
  expect(configuration).not.toContain('12345678-5');
  await editor.getByRole('button', { name: 'Variables y preferencias', exact: true }).click();
  await expect(editor.getByLabel('RUT', { exact: true })).toHaveCount(0);
  await editor.getByLabel('Formulario clínico').selectOption('encuesta-contraste');
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);
  await editor.getByRole('button', { name: '¿Tiene alguna alergia?: No', exact: true }).click();
  await source.selectOption('');
  await editor.getByRole('button', { name: 'Conservar formulario', exact: true }).click();
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue(SEEDED_PATIENT_NAME);
  await source.selectOption('');
  await editor.getByRole('button', { name: 'Reemplazar datos', exact: true }).click();
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue('');
  await editor.getByLabel('Nombre y apellidos').fill('PACIENTE MANUAL PRUEBA');
  await editor.getByLabel('RUT', { exact: true }).fill('11.111.111-1');
  await editor.getByLabel('Formulario clínico').selectOption('consentimiento-informado');
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue('PACIENTE MANUAL PRUEBA');
  await editor.getByLabel('Fecha', { exact: true }).fill('2026-10-16');
  await editor.getByLabel('Procedimiento (sin siglas)').fill('PROCEDIMIENTO DE PRUEBA');
  await downloadForm('consentimiento-manual', 1);
  await editor
    .getByLabel('Formulario clínico')
    .selectOption('planilla-monitorizacion-ventilatoria');
  await expect(editor.getByLabel('Nombre y apellidos')).toHaveValue('PACIENTE MANUAL PRUEBA');
  await expect(editor.getByRole('table')).toHaveCount(0);
  await expect(editor.getByLabel('Registro 1 · Hora', { exact: true })).toHaveCount(0);
  await editor.getByLabel('Fecha de ingreso', { exact: true }).fill('2026-10-13');
  await downloadForm('vmi-manual', 2);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await editor.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(
    true
  );
  await capture(page, '12-shared-forms-mobile');
  expect(errors).toEqual([]);
});

test('pharmacy act keeps consistent controls and reachable actions on mobile and desktop', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await seedPersistedSession(page);
  await page.goto(`/?date=${PREVIEW_DATE}`);
  const trigger = page.getByTestId('clinical-library-quick-action');
  await expect(trigger).toBeVisible({ timeout: 20_000 });
  await trigger.click();
  const drawer = page.getByTestId('clinical-library-drawer');
  const card = drawer.getByTestId('library-document-acta-devolucion-farmacos');
  await card.getByRole('button', { name: /Completar/ }).click();
  const editor = drawer.getByTestId('library-tool-pharmacy-return');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Preparar vista previa' })).toHaveClass(
    /hhr-button--primary/
  );
  await expect(editor.getByRole('button', { name: 'Agregar fármaco o insumo' })).toHaveClass(
    /hhr-button--secondary/
  );
  await capture(page, 'pharmacy-desktop');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(editor.getByLabel('Nombre del responsable')).toBeVisible();
  const bounds = await editor.evaluate(el => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(bounds.scroll).toBeLessThanOrEqual(bounds.client + 1);
  await capture(page, 'pharmacy-mobile');
  await editor.getByLabel('Nombre del responsable').fill('Profesional sintético');
  await drawer.getByRole('button', { name: 'Volver a la biblioteca' }).click();
  await expect(drawer.getByRole('alertdialog')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Salir y descartar' })).toHaveClass(
    /hhr-button--danger/
  );
  await drawer.getByRole('button', { name: 'Seguir editando' }).click();
  await expect(editor.getByLabel('Nombre del responsable')).toHaveValue('Profesional sintético');
});

test.describe('SIC export and saved signature isolation', () => {
  // Network fixtures must reach the SDK and template fetches, not a service-worker cache.
  test.use({ serviceWorkers: 'block' });
  for (const signed of [false, true])
    test(`exports the original SIC from census data and manual clinical answers (${signed ? 'saved signature and session cleanup' : 'unsigned'})`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      const signatureReads = await seedPersistedSession(page, { withSavedSignature: true });
      await page.goto(`/?date=${PREVIEW_DATE}`);
      await expect(
        page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
      ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
      await page.getByTestId('clinical-library-quick-action').click();
      const drawer = page.getByTestId('clinical-library-drawer');
      await drawer
        .getByTestId('library-document-solicitud-interconsulta-hhr')
        .getByRole('button', { name: /^Completar/ })
        .click();
      const editor = drawer.getByTestId('library-tool-clinical-form');
      const source = editor.getByLabel('Origen de los datos');
      const key = await source
        .locator('option')
        .filter({ hasText: SEEDED_PATIENT_NAME })
        .getAttribute('value');
      expect(key).toBeTruthy();
      await source.selectOption(key!);
      await expect(editor.getByLabel('Prioridad')).toHaveCount(0);
      await expect(editor.getByLabel('Dirección')).toHaveCount(0);
      await expect(editor.getByLabel('Buscar campo o examen')).toHaveCount(0);
      await expect(editor.getByLabel('Nombre completo')).toHaveValue(SEEDED_PATIENT_NAME);
      await editor.getByLabel('Especialidad').fill('MEDICINA INTERNA');
      await editor.getByLabel('Establecimiento').fill('HOSPITAL DEL SALVADOR');
      await editor.getByLabel('Tipo de consulta').selectOption('Hospitalización');
      await editor
        .getByLabel('Fundamentos del diagnóstico')
        .fill('Fundamento sintético para validar el formulario.');
      await expect(
        editor.getByRole('img', { name: 'Firma seleccionada para el documento' })
      ).toBeVisible();
      await expect(editor.getByLabel('Adjuntar firma al documento')).toBeChecked();
      expect(
        signatureReads.some(url =>
          url.includes(`/user-signatures/${MOCK_USERS.admin.uid}/signature`)
        )
      ).toBe(true);
      if (!signed) {
        await editor.getByLabel('Adjuntar firma al documento').uncheck();
        await expect(
          editor.getByRole('img', { name: 'Firma seleccionada para el documento' })
        ).toHaveCount(0);
      }
      const pdfDownload = page.waitForEvent(
        'download',
        download => download.suggestedFilename() === 'solicitud-interconsulta-hhr-imprimible.pdf'
      );
      await editor.getByRole('button', { name: 'PDF imprimible', exact: true }).click();
      const pdfPath = test.info().outputPath('sic.pdf');
      await (await pdfDownload).saveAs(pdfPath);
      expect(
        (await PDFDocument.load(new Uint8Array(fs.readFileSync(pdfPath)))).getPageCount()
      ).toBe(1);
      const docxDownload = page.waitForEvent(
        'download',
        download => download.suggestedFilename() === 'solicitud-interconsulta-hhr.docx'
      );
      await editor.getByRole('button', { name: 'Word (.docx)', exact: true }).click();
      const docx = await docxDownload;
      expect(docx.suggestedFilename()).toBe('solicitud-interconsulta-hhr.docx');
      const docxPath = test.info().outputPath('sic.docx');
      await docx.saveAs(docxPath);
      await assertSavedSicSignatureExports(page, pdfPath, docxPath, signed);
      if (signed) {
        await test
          .info()
          .attach('SIC con firma sintética PDF', { path: pdfPath, contentType: 'application/pdf' });
        await test.info().attach('SIC con firma sintética Word', {
          path: docxPath,
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        });
      }
      await page.setViewportSize({ width: 375, height: 812 });
      await expect(editor.getByLabel('Tipo de consulta')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('sic-mobile.png'), fullPage: true });
      if (signed) {
        await logoutDuringSignedSicExport(page, editor);
        const nextPage = await page.context().newPage();
        const nextUid = 'e2e-sic-next-owner';
        const nextReads = await seedPersistedSession(nextPage, { uid: nextUid });
        await nextPage.goto(`/?date=${PREVIEW_DATE}`);
        await expect(
          nextPage.locator(
            '[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]'
          )
        ).toHaveValue(SEEDED_PATIENT_NAME, { timeout: 20_000 });
        await nextPage.getByTestId('clinical-library-quick-action').click();
        await nextPage
          .getByTestId('library-document-solicitud-interconsulta-hhr')
          .getByRole('button', { name: /^Completar/ })
          .click();
        const nextEditor = nextPage.getByTestId('library-tool-clinical-form');
        await expect(nextEditor.getByLabel('Nombre completo')).toHaveValue('');
        await expect(
          nextEditor.getByRole('img', { name: 'Firma seleccionada para el documento' })
        ).toHaveCount(0);
        expect(nextReads.length).toBeGreaterThan(0);
        expect(
          nextReads.every(
            url =>
              url.includes(`/user-signatures/${nextUid}/signature`) ||
              url.includes(`/user-signatures/${nextUid}/stamp`)
          )
        ).toBe(true);
        await nextPage.close();
      }
    });
});
