import { updateClinicalDiagnosis } from './fixtures/clinicalBlockEditor';
import { readFile } from 'node:fs/promises';
import PizZip from 'pizzip';
import { checkCensusToolbarRefresh } from './fixtures/censusToolbarRefresh';
import { test, expect, type Page } from '@playwright/test';
import { bootstrapSeededRecord, buildCanonicalE2ERecord } from './fixtures/auth';
import { installPreviewFirebaseRuntime } from './fixtures/previewFirebase';
import {
  PREVIEW_BOOTSTRAP_DATE,
  SEEDED_PATIENT_NAME,
  assertPreviewBootCompleted,
  createPreviewRuntimeFailureCollector,
  expectSeededPatientVisible,
  seedPersistedSessionAndRecord,
} from './fixtures/previewBootstrap';

const buildViewportDischarges = () =>
  Array.from({ length: 12 }, (_, index) => ({
    id: `preview-discharge-${index + 1}`,
    movementDate: PREVIEW_BOOTSTRAP_DATE,
    admissionDate: PREVIEW_BOOTSTRAP_DATE,
    bedName: `R${index + 1}`,
    bedId: `R${index + 1}`,
    bedType: 'Adulto',
    patientName: `ALTA SINTETICA ${index + 1}`,
    rut: '',
    diagnosis: 'DIAGNOSTICO SINTETICO',
    time: '12:00',
    status: 'Vivo',
    dischargeType: 'Domicilio (Habitual)',
  }));

test.describe('Production Preview Bootstrap', () => {
  test.describe.configure({ timeout: 60_000 });
  test.beforeEach(async ({ page }) => {
    // Existing regression tests exercise the bundled fallback, independent of network/content releases.
    await page.route('**/moa-library/**', route => route.fulfill({ status: 503, body: 'offline' }));
  });

  test('aligns newborn identity with normal beds and preserves the new chrome on reload', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1672, height: 941 });
    const base = buildCanonicalE2ERecord(PREVIEW_BOOTSTRAP_DATE);
    const beds = base.beds as Record<string, Record<string, unknown>>;
    const newborn = {
      ...beds.R1,
      bedId: 'R1',
      patientName: 'Rn DE PACIENTE VALIDACION',
      firstName: '',
      lastName: '',
      secondLastName: '',
      age: '1d',
      rut: '',
      identityStatus: 'provisional',
      clinicalEpisodeId: 'synthetic-newborn-episode',
      admissionDate: PREVIEW_BOOTSTRAP_DATE,
      specialty: 'Pediatría',
      bedMode: 'Cuna',
    };
    await seedPersistedSessionAndRecord(page, {
      beds: {
        ...beds,
        R1: {
          ...beds.R1,
          patientName: SEEDED_PATIENT_NAME,
          firstName: '',
          lastName: '',
          secondLastName: '',
          age: '28',
          clinicalEpisodeId: 'synthetic-mother-episode',
          admissionDate: PREVIEW_BOOTSTRAP_DATE,
          specialty: 'Ginecobstetricia',
          clinicalCrib: newborn,
        },
        R2: {
          ...beds.R2,
          patientName:
            'Paciente normal con un nombre largo y dos apellidos para comprobar su alineación',
          age: '68',
          clinicalEpisodeId: 'synthetic-wrapped-mother',
          clinicalCrib: {
            ...newborn,
            bedId: 'R2',
            patientName: 'rn de Madre',
            clinicalEpisodeId: 'synthetic-second-newborn',
          },
        },
      },
    });
    let releaseApp!: () => void;
    const appReady = new Promise<void>(resolve => {
      releaseApp = resolve;
    });
    await page.route(/\/assets\/index-[^/]+\.js$/, async route => {
      await appReady;
      await route.continue();
    });
    try {
      await page.goto(`/census?date=${PREVIEW_BOOTSTRAP_DATE}`, { waitUntil: 'commit' });
      await expect(page.locator('html')).toHaveAttribute('data-preboot-surface', 'app');
      const background = await page.locator('html').evaluate(element => {
        const style = getComputedStyle(element);
        return { image: style.backgroundImage, size: style.backgroundSize };
      });
      expect(background.image).not.toContain('url(');
      expect(background.image).toContain('linear-gradient(112deg');
      expect(background.image).toContain('rgb(23, 62, 92)');
      expect(background.size).toContain('44px');
      // Capture the actual preboot paint while the app chunk is held. Playwright's
      // screenshot waits for document.fonts.ready, which depends on releasing it.
      const cdp = await page.context().newCDPSession(page);
      const preboot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await cdp.detach();
      await test.info().attach('new-navbar-preboot', {
        body: Buffer.from(preboot.data, 'base64'),
        contentType: 'image/png',
      });
    } finally {
      releaseApp();
    }
    await expectSeededPatientVisible(page);
    await page.evaluate(() => document.fonts.ready);
    const parent = page.locator('[data-bed-id="R1"][data-testid="patient-row"]');
    const crib = page.locator('tr[data-testid="patient-row"]').filter({ hasText: 'C-R1' });
    await expect(crib.getByTestId('clinical-access-R1-clinical-crib')).toBeVisible();
    await expect(crib.locator('input[name="patientName"]')).toHaveValue(
      'RN DE PACIENTE VALIDACION'
    );
    await expect(crib.locator('.lucide-arrow-right')).toHaveCount(0);
    await expect(crib.locator('[data-testid^="patient-laboratory-trigger"]')).toHaveCount(0);
    await expect(crib.locator('[data-testid^="patient-radiology-trigger"]')).toHaveCount(0);
    const geometry = async (row: ReturnType<Page['locator']>) =>
      row.evaluate(element => {
        const cell = element.querySelector('.census-identity-cell')!;
        const name = cell.querySelector('.census-identity-name')!;
        const age = cell.querySelector(
          '[aria-label="Edad del paciente, abre datos demográficos"]'
        )!;
        // Mother and crib open their ficha from the same «Accesos» button.
        const clinical = element.querySelector('[data-clinical-access="menu"]')!;
        const origin = element.getBoundingClientRect();
        const relative = (node: Element) => {
          const box = node.getBoundingClientRect();
          return { x: box.x - origin.x, y: box.y - origin.y };
        };
        return {
          name: relative(name),
          age: relative(age),
          clinical: relative(clinical),
        };
      });
    const motherGeometry = await geometry(parent);
    const newbornGeometry = await geometry(crib);
    for (const part of ['name', 'age', 'clinical'] as const) {
      expect(Math.abs(newbornGeometry[part].y - motherGeometry[part].y), part).toBeLessThanOrEqual(
        1
      );
    }
    expect(newbornGeometry.age.x).toBeLessThan(newbornGeometry.clinical.x);
    expect(Math.abs(newbornGeometry.clinical.x - motherGeometry.clinical.x)).toBeLessThanOrEqual(1);
    const wrappedParent = page.locator('[data-bed-id="R2"][data-testid="patient-row"]');
    const secondCrib = page.locator('tr[data-testid="patient-row"]').filter({ hasText: 'C-R2' });
    expect(
      (await wrappedParent.locator('.census-identity-name').boundingBox())!.height
    ).toBeGreaterThan(28);
    const wrappedGeometry = await geometry(wrappedParent);
    const secondCribGeometry = await geometry(secondCrib);
    expect(Math.abs(wrappedGeometry.name.x - secondCribGeometry.name.x)).toBeLessThanOrEqual(1);
    await expect(secondCrib.locator('input[name="patientName"]')).toHaveValue('RN de Madre');
    const nav = page.getByRole('navigation', { name: 'Navegación principal HHR' });
    await expect(nav).toHaveCSS('background-color', 'rgb(32, 87, 119)');
    await expect(nav).toHaveCSS('background-image', /linear-gradient/);
    await expect(nav.locator('.hhr-navbar-landscape')).toHaveCount(0);
    await test.info().attach('new-navbar-and-newborn', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.reload();
    await expectSeededPatientVisible(page);
    await expect(nav).toHaveCSS('background-color', 'rgb(32, 87, 119)');
    await expect(nav).toHaveCSS('background-image', /linear-gradient/);
    await expect(crib.getByTestId('clinical-access-R1-clinical-crib')).toBeVisible();
    await test.info().attach('new-navbar-after-reload', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  for (const width of [768, 1440]) {
    test(`preserves toolbar controls and geometry during refresh at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await seedPersistedSessionAndRecord(page);
      await page.addInitScript(() => {
        localStorage.setItem(
          'hhr_feature_flags',
          JSON.stringify({ SPECIALTY_JEV_CONSULTATION: true })
        );
      });
      await checkCensusToolbarRefresh(page, PREVIEW_BOOTSTRAP_DATE);
    });
  }

  test('keeps quiet fields, hover admission, floating menus and the header usable', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    const runtimeCollector = createPreviewRuntimeFailureCollector(page);
    await seedPersistedSessionAndRecord(page, {
      discharges: buildViewportDischarges(),
      nursesDayShift: ['Ana María Soto Rojas', ''],
      tensDayShift: ['Carolina Valenzuela Riquelme', '', ''],
    });
    // The pilot is enabled on the developer's machine, but not in standard CI builds.
    // Seed the UI feature explicitly; this test never consults Jev or writes clinical data.
    await page.addInitScript(() => {
      localStorage.setItem(
        'hhr_feature_flags',
        JSON.stringify({ SPECIALTY_JEV_CONSULTATION: true })
      );
    });
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await assertPreviewBootCompleted(page, runtimeCollector.failures);

    const nurse = page.getByRole('combobox', { name: 'Enfermería · turno largo · puesto 1' });
    await nurse.focus();
    await expect(
      page.getByRole('tooltip').filter({ hasText: 'Ana María Soto Rojas' })
    ).toBeVisible();
    const tens = page.getByRole('combobox', { name: 'TENS · turno largo · puesto 1' });
    await tens.focus();
    await expect(
      page.getByRole('tooltip').filter({ hasText: 'Carolina Valenzuela Riquelme' })
    ).toBeVisible();

    const name = page.locator('.census-identity-name').first();
    const diagnosis = page.getByRole('button', { name: /^Editar diagnóstico/ }).first();
    await expect(name).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(diagnosis).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await diagnosis.hover();
    await expect(diagnosis).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(diagnosis).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expect(diagnosis).toHaveCSS('box-shadow', 'none');
    await page.mouse.move(1, 1);
    await diagnosis.focus();
    await expect(diagnosis).toHaveCSS('outline-style', 'solid');
    await expect(diagnosis).toHaveCSS('outline-width', '2px');

    const admission = page.getByRole('button', { name: 'Agregar paciente', exact: true }).first();
    await expect(admission).toHaveCSS('opacity', '0');
    await admission.focus();
    await expect(admission).toHaveCSS('opacity', '1');
    await page.mouse.move(1, 1);
    await admission.blur();
    await expect(admission).toHaveCSS('opacity', '0');

    await page
      .locator('[data-testid="patient-row"][data-bed-id="R1"]')
      .getByTitle('Asignar especialidad', { exact: true })
      .click();
    const specialty = page.getByTestId('specialty-actions').locator('summary');
    await specialty.click();
    const rules = page.getByRole('button', { name: 'Reglas automáticas', exact: true });
    await expect(rules).toBeInViewport({ ratio: 1 });
    const hitTest = await rules.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      );
    });
    expect(hitTest).toBe(true);
    await specialty.click();
    await page.getByRole('button', { name: 'Cerrar selector de especialidad' }).click();

    await page.evaluate(() => window.scrollTo(0, 360));
    const header = page.getByTestId('census-table').locator('thead');
    // The header sticks under the date strip, or under the stale-day banner when it is shown.
    const chromeHeight = await page.evaluate(() =>
      Math.max(
        ...[
          ...document.querySelectorAll(
            '.hhr-date-strip, [data-app-top-bar][data-stale-day-banner]'
          ),
        ].map(element => element.getBoundingClientRect().bottom)
      )
    );
    await expect.poll(async () => (await header.boundingBox())?.y).toBeCloseTo(chromeHeight, 0);
    await expect(header).toBeInViewport({ ratio: 1 });
    await assertPreviewBootCompleted(page, runtimeCollector.failures);
    runtimeCollector.detach();
  });

  for (const width of [375, 768, 1440]) {
    test(`keeps navigation above usable census actions at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const runtimeCollector = createPreviewRuntimeFailureCollector(page);
      await seedPersistedSessionAndRecord(page);
      await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
      await expectSeededPatientVisible(page);

      const topBar = page.getByRole('navigation');
      await expect(topBar).toBeVisible();
      const geometry = await topBar.evaluate(element => ({
        height: element.getBoundingClientRect().height,
        bottom: element.getBoundingClientRect().bottom,
        scrollHeight: element.scrollHeight,
      }));
      const expectedHeight = 44;
      expect(geometry.height).toBe(expectedHeight);
      expect(geometry.scrollHeight).toBeLessThanOrEqual(expectedHeight);
      for (const name of ['Censo Diario', 'Entrega Turno Enfermería']) {
        const tab = topBar.getByRole('button', { name, exact: true });
        if (width === 768) {
          // A full-label tab can exceed its scrollport on Linux. Assert that
          // scrolling exposes a usable button, not platform-specific padding.
          await tab.scrollIntoViewIfNeeded();
          await tab.click({ trial: true });
        } else {
          // Phone icons and desktop labels must fit without scrolling.
          await expect(tab).toBeInViewport({ ratio: 1 });
        }
        const bounds = await tab.boundingBox();
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(geometry.bottom);
      }

      // Full hit targets must remain usable: the unified Administración tab fits cleanly in the top bar.
      const adminTab = topBar.getByRole('button', { name: 'Administración', exact: true });
      await expect(adminTab).toBeInViewport({ ratio: 1 });
      const adminBounds = await adminTab.boundingBox();
      expect(adminBounds!.y + adminBounds!.height).toBeLessThanOrEqual(geometry.bottom);

      if (width >= 768) {
        const save = page.getByTitle('Descargar Excel');
        await save.click({ trial: true });
        const email = page.getByTitle('Enviar censo');
        await email.click();
        // The synthetic session has no configured recipients. Validate the menu
        // placement without enabling or sending a real census email.
        const sendItem = page.getByRole('button', { name: /Enviar Archivo Excel/ });
        await expect(sendItem).toBeInViewport({ ratio: 1 });
        expect(
          await sendItem.evaluate(element => {
            const rect = element.getBoundingClientRect();
            return element.contains(
              document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            );
          })
        ).toBe(true);
        await email.click();
        const year = page.getByRole('button', { name: '2026', exact: true });
        await year.click();
        await page.getByRole('button', { name: '2025', exact: true }).click({ trial: true });
        await year.first().click();
      }

      const moaToggle = topBar.locator('[data-moa-toggle]');
      await expect(moaToggle).toBeInViewport({ ratio: 1 });
      await moaToggle.click();
      await expect(page.getByRole('region', { name: 'Moa', exact: true })).toBeVisible();
      await expect(moaToggle).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('region', { name: 'Moa', exact: true })).toBeHidden();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('region', { name: 'Moa', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Moa · Ayuda de HHR' })).toHaveCount(0);
      await expectSeededPatientVisible(page);

      const options = page.getByRole('button', { name: 'Más opciones del censo' });
      const bounds = await options.boundingBox();
      expect(bounds!.y).toBeGreaterThanOrEqual(geometry.bottom);
      await options.click();
      await expect(page.getByRole('group', { name: 'Opciones del censo' })).toBeVisible();
      await options.click();
      await test.info().attach(`navigation-${width}px`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await page.getByTestId('clinical-library-quick-action').click();
      await expect(page.getByTestId('clinical-library-drawer')).toBeVisible();
      await assertPreviewBootCompleted(page, runtimeCollector.failures);
      runtimeCollector.detach();
    });
  }

  test('keeps the census and visibility control usable without the optional mascot image', async ({
    page,
  }) => {
    await page.route('**/images/moa/**', route => route.fulfill({ status: 404, body: '' }));
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await page.locator('[data-moa-toggle]').click();
    const companion = page.getByRole('region', { name: 'Moa', exact: true });
    await expect(companion.getByTestId('moa-mascot')).toHaveCount(0);
    await companion.getByRole('button', { name: 'Ocultar Moa' }).click();
    await expect(page.locator('[data-moa-toggle]')).toBeFocused();
    await expectSeededPatientVisible(page);
  });

  test('keeps Firestore listeners healthy through repeated persisted reloads', async ({ page }) => {
    const runtimeCollector = createPreviewRuntimeFailureCollector(page);
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);

    // Same browser context and IndexedDB across reloads: exercise target teardown/recreation
    // without clearing persistence or suppressing the SDK errors (firebase-js-sdk#9842).
    for (let visit = 0; visit < 4; visit += 1) {
      await expectSeededPatientVisible(page);
      await assertPreviewBootCompleted(page, runtimeCollector.failures);
      await expect(page.getByTestId('empty-day-prompt')).toHaveCount(0);
      if (visit < 3) await page.reload();
    }
    runtimeCollector.detach();
  });

  test('fits the census and compact toolbar in a 1280px viewport', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const runtimeCollector = createPreviewRuntimeFailureCollector(page);
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await assertPreviewBootCompleted(page, runtimeCollector.failures);

    const layout = await page.evaluate(() => {
      const table = document.querySelector('[aria-label="Censo de pacientes, tabla desplazable"]');
      const toolbar = document.querySelector('[data-testid="census-staff-and-sync"]');
      const rootStyle = getComputedStyle(document.documentElement);
      if (!table || !toolbar) return null;
      const surfaces = Array.from(
        toolbar.querySelectorAll('.census-toolbar-card, [data-testid="rayen-operations-bar"]')
      ).map(element => element.getBoundingClientRect());
      const rootElement = document.getElementById('root');
      const overflowingWidth = document.documentElement.clientWidth;
      let nonOverflowingWidth = overflowingWidth;
      if (rootElement) {
        const previousDisplay = rootElement.style.display;
        try {
          rootElement.style.display = 'none';
          nonOverflowingWidth = document.documentElement.clientWidth;
        } finally {
          rootElement.style.display = previousDisplay;
        }
      }
      return {
        tableWidth: table.clientWidth,
        tableScrollWidth: table.scrollWidth,
        toolbarHeight: toolbar.getBoundingClientRect().height,
        toolbarTopSpread:
          Math.max(...surfaces.map(rect => rect.top)) - Math.min(...surfaces.map(rect => rect.top)),
        toolbarHeightSpread:
          Math.max(...surfaces.map(rect => rect.height)) -
          Math.min(...surfaces.map(rect => rect.height)),
        pageWidth: overflowingWidth,
        nonOverflowingPageWidth: nonOverflowingWidth,
        pageScrollWidth: document.documentElement.scrollWidth,
        rootOverflowY: rootStyle.overflowY,
        rootScrollbarGutter: rootStyle.scrollbarGutter,
      };
    });

    expect(layout).not.toBeNull();
    if (layout) {
      expect(layout.tableScrollWidth).toBeLessThanOrEqual(layout.tableWidth);
      expect(layout.pageScrollWidth).toBeLessThanOrEqual(layout.pageWidth);
      expect(layout.rootOverflowY).toBe('scroll');
      expect(layout.rootScrollbarGutter).toBe('stable');
      expect(layout.pageWidth).toBe(layout.nonOverflowingPageWidth);
      expect(layout.toolbarHeight).toBeLessThanOrEqual(92);
      expect(layout.toolbarTopSpread).toBeLessThanOrEqual(1);
      expect(layout.toolbarHeightSpread).toBeLessThanOrEqual(1);
    }
    const statusHeader = page.getByRole('columnheader', { name: 'Estado clínico' });
    await expect(statusHeader).toBeEmpty();
    expect(await statusHeader.evaluate(element => element.clientWidth)).toBeLessThanOrEqual(40);
    const selectedDateLabel = new Intl.DateTimeFormat('es-CL', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${PREVIEW_BOOTSTRAP_DATE}T12:00:00Z`));
    await expect(page.getByRole('button', { name: selectedDateLabel })).toBeVisible();
    await expect(page.getByTitle('Descargar Excel')).toHaveClass(/bg-white/);
    await expect(page.getByTitle('Enviar censo')).toHaveClass(/bg-teal-700/);
    runtimeCollector.detach();
  });

  for (const width of [375, 768, 1440]) {
    test(`keeps the final movement menu inside the initial viewport at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 768 });
      const runtimeCollector = createPreviewRuntimeFailureCollector(page);
      await seedPersistedSessionAndRecord(page, { discharges: buildViewportDischarges() });

      await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
      await expectSeededPatientVisible(page);
      await assertPreviewBootCompleted(page, runtimeCollector.failures);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );
      });

      const trigger = page.getByTitle('Abrir menú de acciones').last();
      await trigger.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => ({
        scrollHeight: document.documentElement.scrollHeight,
        scrollY: window.scrollY,
      }));

      await trigger.click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await expect(menu).toBeInViewport({ ratio: 1 });
      const after = await menu.evaluate(element => ({
        top: element.getBoundingClientRect().top,
        bottom: element.getBoundingClientRect().bottom,
        viewportHeight: window.innerHeight,
        scrollHeight: document.documentElement.scrollHeight,
        scrollY: window.scrollY,
      }));

      expect(after.top).toBeGreaterThanOrEqual(8);
      expect(after.bottom).toBeLessThanOrEqual(after.viewportHeight - 8);
      expect(Math.abs(after.scrollHeight - before.scrollHeight)).toBeLessThanOrEqual(1);
      expect(after.scrollY).toBe(before.scrollY);
      await assertPreviewBootCompleted(page, runtimeCollector.failures);
      runtimeCollector.detach();
    });
  }
  test('keeps the census usable after an unavailable companion chunk and recovers by confirmed reload', async ({
    page,
  }) => {
    const companionChunk = /\/assets\/MoaCompanion-[^/]+\.js$/;
    await page.route(companionChunk, route => route.abort());
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await page.locator('[data-moa-toggle]').click();
    await expect(page.locator('#census-moa').getByRole('alert')).toHaveText(
      'No se pudo mostrar Moa.'
    );
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByRole('button', { name: 'Recargar aplicación', exact: true }).click();
    await expectSeededPatientVisible(page);
    await page.getByRole('button', { name: 'Ocultar Moa', exact: true }).last().click();
    await expect(page.locator('[data-moa-toggle]')).toBeFocused();
    await page.locator('[data-moa-toggle]').click();
    await expect(page.locator('#census-moa').getByRole('alert')).toBeVisible();
    await page.unroute(companionChunk);
    page.once('dialog', dialog => dialog.accept());
    await Promise.all([
      page.waitForEvent('domcontentloaded'),
      page.getByRole('button', { name: 'Recargar aplicación', exact: true }).click(),
    ]);
    await expectSeededPatientVisible(page);
    await expect(page.getByRole('region', { name: 'Moa', exact: true })).toBeVisible();
  });
});

test('aligns equivalent discharge and transfer columns despite different content lengths', async ({
  page,
}, testInfo) => {
  await seedPersistedSessionAndRecord(page, {
    discharges: [
      {
        ...buildViewportDischarges()[0],
        patientName: 'ALTA SINTETICA CON NOMBRE LARGO PARA VALIDACION',
        diagnosis: 'Diagnóstico de prueba',
      },
    ],
    transfers: [
      {
        id: 'synthetic-aligned-transfer',
        bedId: 'R6',
        bedName: 'R6',
        bedType: 'Adulto',
        patientName: 'TRASLADO SINTETICO',
        rut: '',
        diagnosis:
          'Diagnóstico sintético de mucha mayor longitud para comprobar que el texto se ajusta sin desplazar las columnas equivalentes',
        evacuationMethod: 'Ambulancia',
        receivingCenter: 'Hospital de destino sintético con nombre largo',
        movementDate: PREVIEW_BOOTSTRAP_DATE,
        time: '12:00',
      },
    ],
  });
  await page.goto('/?date=' + PREVIEW_BOOTSTRAP_DATE);
  await expectSeededPatientVisible(page);
  const discharges = page.locator('.census-movement-section').filter({
    has: page.getByRole('heading', { name: 'Altas', exact: true }),
  });
  const transfers = page.locator('.census-movement-section').filter({
    has: page.getByRole('heading', { name: 'Traslados', exact: true }),
  });
  for (const width of [1440, 1024, 375]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(transfers.getByRole('row').last()).toBeVisible();
    for (const column of [0, 1, 2, 5, 6]) {
      const a = await discharges.getByRole('columnheader').nth(column).boundingBox();
      const b = await transfers.getByRole('columnheader').nth(column).boundingBox();
      if (!a || !b) throw new Error('Missing equivalent movement column');
      expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
    }
    for (const section of [discharges, transfers]) {
      const menuButton = await section.getByTitle('Abrir menú de acciones').boundingBox();
      const epicrisisButton = await section
        .getByRole('button', { name: /epicrisis/i })
        .boundingBox();
      if (!menuButton || !epicrisisButton) throw new Error('Missing movement actions');
      expect(
        Math.abs(
          menuButton.y + menuButton.height / 2 - epicrisisButton.y - epicrisisButton.height / 2
        )
      ).toBeLessThanOrEqual(1);
      expect(
        await section
          .locator('th')
          .nth(1)
          .evaluate(el => getComputedStyle(el).paddingLeft)
      ).toBe(
        await section
          .locator('td')
          .nth(1)
          .evaluate(el => getComputedStyle(el).paddingLeft)
      );
      await testInfo.attach('movement-' + width + '-' + (await section.locator('h2').innerText()), {
        body: await section.screenshot(),
        contentType: 'image/png',
      });
    }
  }
  const scroll = transfers.getByRole('region', { name: 'Traslados', exact: true });
  await scroll.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => scroll.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.emulateMedia({ media: 'print' });
  for (const section of [discharges, transfers]) {
    expect(await section.locator('table').evaluate(el => getComputedStyle(el).minWidth)).toBe(
      '0px'
    );
    await expect(section.getByTitle('Abrir menú de acciones')).toBeHidden();
  }
});

test('keeps movement context and explicit missing values visible in its action menu', async ({
  page,
}, testInfo) => {
  await seedPersistedSessionAndRecord(page, {
    nursesDayShift: ['Enfermera Dia Demo', ''],
    nursesNightShift: ['Enfermera Noche Nombre Largo', ''],
    transfers: [
      {
        id: 'synthetic-context-transfer',
        bedId: 'R6',
        bedName: 'R6',
        bedType: 'Adulto',
        patientName: 'TRASLADO SINTETICO CON CONTEXTO',
        rut: '',
        diagnosis: '',
        evacuationMethod: '',
        receivingCenter: '',
        movementDate: PREVIEW_BOOTSTRAP_DATE,
        time: '12:00',
      },
    ],
  });
  await page.goto('/?date=' + PREVIEW_BOOTSTRAP_DATE);
  await expectSeededPatientVisible(page);
  const nightNurseSelect = page.locator('#staff-nurse-night-0');
  await nightNurseSelect.hover();
  const nightNurseHint = page.locator('#nurse-night-0-name');
  await expect(nightNurseHint).toBeVisible();
  const headerZ = await page
    .locator('.census-staff-header')
    .evaluate(el => Number(getComputedStyle(el).zIndex));
  const theadZ = await page
    .locator('table thead')
    .first()
    .evaluate(el => Number(getComputedStyle(el).zIndex));
  expect(headerZ).toBeGreaterThan(theadZ);
  await page.mouse.move(0, 0);

  const section = page.locator('.census-movement-section').filter({
    has: page.getByRole('heading', { name: 'Traslados', exact: true }),
  });
  await expect(section.getByText('Sin informar', { exact: true })).toHaveCount(3);
  await expect(
    section.getByRole('button', { name: 'Editar medio de traslado', exact: true })
  ).toHaveText('Sin informar');
  await expect(section.getByRole('button', { name: 'Editar centro destino' })).toHaveText(
    'Sin informar'
  );
  await section.getByRole('button', { name: 'Editar medio de traslado', exact: true }).click();
  const editTransferDialog = page.getByRole('dialog', { name: 'Editar Traslado' });
  await expect(editTransferDialog).toBeVisible();
  await expect(editTransferDialog.getByRole('combobox', { name: 'Centro que Recibe' })).toHaveValue(
    ''
  );
  await expect(
    editTransferDialog.getByRole('combobox', { name: 'Medio de Evacuación' })
  ).toHaveValue('');
  await editTransferDialog.getByRole('button', { name: 'Guardar Cambios' }).click();
  await expect(editTransferDialog.getByText(/Debe seleccionar un centro receptor/i)).toBeVisible();
  await expect(
    editTransferDialog.getByText(/Debe seleccionar un medio de evacuación/i)
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editTransferDialog).toBeHidden();
  const trigger = section.getByTitle('Abrir menú de acciones');
  const epicrisis = section.getByRole('button', { name: /epicrisis/i });
  expect((await trigger.boundingBox())?.height).toBe(28);
  expect((await epicrisis.boundingBox())?.height).toBe(28);
  await trigger.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('R6', { exact: true })).toBeVisible();
  await expect(menu.getByText(/Traslado Sintetico con Contexto/i)).toBeVisible();
  const actions = await menu.getByRole('menuitem').allTextContents();
  expect(actions.at(-2)).toBe('Deshacer (Restaurar a Cama)');
  expect(actions.at(-1)).toBe('Eliminar Registro');
  await expect(menu.getByRole('separator')).toHaveCount(1);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await testInfo.attach('movement-context-menu', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await trigger.click();
  await epicrisis.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(trigger).toBeFocused();
  for (const control of [trigger, epicrisis]) {
    await expect(control).toBeFocused();
    expect(await control.evaluate(el => getComputedStyle(el).outlineStyle)).toBe('solid');
    expect(await control.evaluate(el => getComputedStyle(el).outlineWidth)).toBe('2px');
    await page.keyboard.press('Tab');
  }
});

test('shows discharge download progress without changing the row and unlocks on failure', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.addEventListener('message', event => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (
        data?.type === 'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_REQUEST' &&
        typeof data.reqId === 'string'
      ) {
        document.documentElement.dataset.syntheticDischargeRequest = data.reqId;
      }
    });
  });
  await seedPersistedSessionAndRecord(page, {
    discharges: [
      {
        ...buildViewportDischarges()[0],
        patientName: 'EGRESO SINTETICO CON RESPALDO',
        clinicalEpisodeId: '900001',
        movementProvenance: {
          source: 'gestion_camas',
          lineageId: 'synthetic-discharge',
          syncRunId: 'synthetic-run',
          classifiedAt: PREVIEW_BOOTSTRAP_DATE + 'T12:00:00.000Z',
        },
      },
    ],
  });
  await page.goto('/?date=' + PREVIEW_BOOTSTRAP_DATE);
  await expectSeededPatientVisible(page);
  const section = page.locator('.census-movement-section').filter({
    has: page.getByRole('heading', { name: 'Altas', exact: true }),
  });
  await section.scrollIntoViewIfNeeded();
  const row = section.locator('tbody tr');
  const before = await row.boundingBox();
  const download = section.getByRole('button', { name: /Descargar PDF del egreso/ });
  const actionBefore = await download.boundingBox();
  await download.click();
  const busy = section.getByRole('button', { name: /Descargando/ });
  await expect(busy).toBeDisabled();
  await expect(busy).toHaveText('Egreso');
  expect(await busy.boundingBox()).toEqual(actionBefore);
  await expect(page.locator('html')).toHaveAttribute('data-synthetic-discharge-request', /.+/);
  expect(await row.boundingBox()).toEqual(before);
  await testInfo.attach('discharge-downloading', {
    body: await section.screenshot(),
    contentType: 'image/png',
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await busy.locator('svg').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await page.evaluate(() => {
    window.postMessage(
      {
        type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_DOWNLOAD_RESULT',
        reqId: document.documentElement.dataset.syntheticDischargeRequest,
        ok: false,
        error: 'Fallo sintético de descarga',
      },
      location.origin
    );
  });
  await expect(section.getByRole('button', { name: /Descargar PDF del egreso/ })).toBeEnabled();
  await expect(section.getByRole('button', { name: /Descargar PDF del egreso/ })).toBeVisible();
});

test.describe('movement touch controls', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });
  test('keeps paired controls usable without wrapping on touch devices', async ({
    page,
  }, testInfo) => {
    await seedPersistedSessionAndRecord(page, { discharges: [buildViewportDischarges()[0]] });
    await page.goto('/?date=' + PREVIEW_BOOTSTRAP_DATE);
    await expectSeededPatientVisible(page);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const section = page.locator('.census-movement-section').filter({
      has: page.getByRole('heading', { name: 'Altas', exact: true }),
    });
    const trigger = section.getByTitle('Abrir menú de acciones');
    const epicrisis = section.getByRole('button', { name: /epicrisis/i });
    const a = await trigger.boundingBox();
    const b = await epicrisis.boundingBox();
    if (!a || !b) throw new Error('Missing touch movement controls');
    expect(a.width).toBeGreaterThanOrEqual(44);
    expect(a.height).toBeGreaterThanOrEqual(44);
    expect(b.height).toBe(a.height);
    expect(a.y).toBe(b.y);
    await trigger.click();
    await expect(page.getByRole('menu')).toBeInViewport({ ratio: 1 });
    await testInfo.attach('movement-touch-menu', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
});

test('opens the full user menu without painting a logout-only loading panel', async ({ page }) => {
  let release = () => {};
  const ready = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/UserMenuPanel-*.js', async route => {
    await ready;
    await route.continue();
  });
  try {
    await seedPersistedSessionAndRecord(page);
    await page.goto('/?date=' + PREVIEW_BOOTSTRAP_DATE);
    await expectSeededPatientVisible(page);
    await page.getByTestId('authenticated-user-menu-button').click();
    await expect(page.getByTestId('authenticated-user-menu-button')).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    await expect(page.getByTestId('user-profile-menu-panel')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cerrar sesión', exact: true })).toHaveCount(0);
    release();
    const panel = page.getByTestId('user-profile-menu-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Mi cuenta', exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Cerrar sesión', exact: true })).toBeVisible();
  } finally {
    release();
  }
});

test('shows transfer beds without their type suffixes', async ({ page }, testInfo) => {
  await seedPersistedSessionAndRecord(page, {
    transfers: ['MEDIA', 'INTERMEDIA'].map((bedType, index) => ({
      id: `synthetic-transfer-${index}`,
      bedId: `R${index + 6}`,
      bedName: `R${index + 6}`,
      bedType,
      patientName: `TRASLADO SINTETICO ${index + 1}`,
      rut: '',
      diagnosis: 'VALIDACION VISUAL',
      evacuationMethod: 'Ambulancia',
      receivingCenter: 'Hospital de prueba',
      movementDate: PREVIEW_BOOTSTRAP_DATE,
      time: '12:00',
    })),
  });
  await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
  await expectSeededPatientVisible(page);
  for (const [index, bedType] of ['MEDIA', 'INTERMEDIA'].entries()) {
    const row = page.getByRole('row').filter({ hasText: `TRASLADO SINTETICO ${index + 1}` });
    await expect(row).toBeVisible();
    await expect(row.getByRole('cell').first()).toHaveText(`R${index + 6}`);
    await expect(row).not.toContainText(`(${bedType})`);
    await expect(row.getByTitle('Abrir menú de acciones')).toBeEnabled();
  }
  await testInfo.attach('transfer-rows', {
    body: await page.getByRole('row').filter({ hasText: 'TRASLADO SINTETICO 1' }).screenshot(),
    contentType: 'image/png',
  });
});

test('preserves transfer confirmation and checks paperwork in pilot builds', async ({
  page,
}, testInfo) => {
  await installPreviewFirebaseRuntime(page);
  const date = PREVIEW_BOOTSTRAP_DATE;
  const seeded = buildCanonicalE2ERecord(date);
  const beds = seeded.beds as Record<string, Record<string, unknown>>;
  const patientName = 'PACIENTE SINTÉTICO TRASLADO';
  await bootstrapSeededRecord(page, {
    date,
    record: {
      ...seeded,
      beds: {
        ...beds,
        R1: {
          ...beds.R1,
          patientName,
          rut: '11.111.111-1',
          documentType: 'RUT',
          admissionDate: date,
          pathology: 'DIAGNÓSTICO SINTÉTICO',
          clinicalEpisodeId: 'testing-transfer-episode',
          evaluationScores: {
            braden: {
              code: 'BRADEN',
              name: 'Braden',
              encounterEventId: 1,
              total: 12,
              severity: 'Riesgo alto',
              recordedDate: date,
              recordedAt: `${date} 11:00`,
            },
          },
        },
      },
    },
  });
  await page.goto(`/censo?date=${date}`);
  const bed = page.locator('[data-testid="patient-row"][data-bed-id="R1"]').first();
  const confirm = page.getByRole('dialog', { name: 'Confirmar Traslado' });
  const openTransfer = async () => {
    await expect(bed.locator('input[name="patientName"]')).toHaveValue(patientName);
    await bed.getByTitle('Acciones', { exact: true }).evaluate(element => {
      (element as HTMLButtonElement).click();
    });
    await page.getByText('Trasladar', { exact: true }).click();
    await confirm.getByLabel('Medio de Evacuación').selectOption('Avión comercial');
    await confirm.getByLabel('Acompañante vuelo comercial').selectOption({ label: 'Enfermera' });
    await confirm.getByLabel('Centro que Recibe').selectOption('Hospital Salvador');
  };
  const prepare = confirm.getByRole('button', { name: /Preparar|Continuar|Retomar/ });
  await openTransfer();
  if (process.env.VITE_TRANSFER_PAPERWORK_PILOT !== 'true') {
    await expect(prepare).toHaveCount(0);
    await expect(
      confirm.getByRole('button', { name: 'Confirmar Traslado', exact: true })
    ).toBeEnabled();
    return;
  }

  await prepare.click();
  const paperwork = page.getByRole('dialog', { name: 'Formularios de traslado' });
  const workflowState = (label: string) =>
    paperwork.getByText(label, { exact: true }).locator('..').locator('dd');
  const selectCovid = () => paperwork.getByRole('radio', { name: /Encuesta de COVID/ }).check();
  const selectIaas = () =>
    paperwork.getByRole('radio', { name: /Formulario de traslado IAAS/ }).check();
  const dotOption = (groupLabel: string, option: string) =>
    paperwork
      .getByRole('radiogroup', { name: groupLabel, exact: true })
      .getByRole('radio', { name: option, exact: true });

  for (const [width, height] of [
    [1366, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(paperwork.getByRole('button', { name: 'Descargar XLSX' })).toBeInViewport({
      ratio: 1,
    });
    await expect(paperwork.getByRole('button', { name: 'Guardar preparación' })).toBeInViewport({
      ratio: 1,
    });
  }
  await paperwork
    .getByRole('group', { name: 'Documentos del traslado' })
    .getByRole('button', { name: 'Encuesta de COVID' })
    .click();
  await expect(paperwork.getByRole('radiogroup', { name: 'Tos', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 768 });
  await selectIaas();
  await expect(paperwork.getByText(/12 · Riesgo alto/)).toBeVisible();
  await expect(workflowState('Egreso confirmado')).toHaveText('Por confirmar');
  await expect(paperwork.getByText(/Por aclarar/i)).toHaveCount(0);
  await paperwork.getByRole('tab', { name: /Contactos/ }).click();
  await expect(paperwork.getByLabel('Fecha de emisión del formulario')).not.toHaveValue('');
  await paperwork.getByLabel('Nombre de la persona responsable').fill('Referente de prueba');
  await selectCovid();
  await dotOption('Tos', 'No').click();
  await paperwork.getByLabel('Observación de enfermería al traslado').fill('Observación sintética');
  await paperwork.getByRole('button', { name: 'Guardar preparación' }).click();
  await expect(paperwork.getByText(/Preparación guardada/)).toBeVisible();

  await page.reload();
  await openTransfer();
  await prepare.click();
  await paperwork.getByRole('tab', { name: /Contactos/ }).click();
  await expect(paperwork.getByLabel('Nombre de la persona responsable')).toHaveValue(
    'Referente de prueba'
  );
  await selectCovid();
  await expect(dotOption('Tos', 'No')).toHaveAttribute('aria-checked', 'true');
  await expect(dotOption('Fiebre', 'Sí')).toHaveAttribute('aria-checked', 'false');
  await expect(dotOption('Fiebre', 'No')).toHaveAttribute('aria-checked', 'false');

  const review = () => paperwork.getByRole('button', { name: 'Marcar como revisado' }).click();
  await review();
  await expect(workflowState('Documentación revisada')).toHaveText('1 de 4');
  await paperwork.getByRole('button', { name: 'Registrar envío' }).click();
  await expect(workflowState('Envío registrado')).toHaveText('1 de 4');
  await selectIaas();
  await review();
  await expect(workflowState('Documentación revisada')).toHaveText('2 de 4');
  await selectCovid();
  await paperwork.getByRole('button', { name: 'Reabrir documento' }).click();
  await expect(workflowState('Documentación revisada')).toHaveText('1 de 4');
  await expect(workflowState('Envío registrado')).toHaveText('0 de 4');
  await dotOption('Tos', 'Sí').click();
  await paperwork.getByRole('button', { name: 'Guardar preparación' }).click();
  await expect(paperwork.getByText(/Preparación guardada/)).toBeVisible();

  for (const [option, extension, name] of [
    [/Encuesta de COVID/, 'DOCX', 'salvador-covid.docx'],
    [/Solicitud de ambulancia/, 'DOCX', 'salvador-ambulance.docx'],
    [/Formulario de traslado IAAS/, 'XLSX', 'salvador-iaas.xlsx'],
    [/Solicitud de cama/, 'DOCX', 'salvador-bed.docx'],
  ] as const) {
    await paperwork.getByRole('radio', { name: option }).check();
    const pendingDownload = page.waitForEvent('download');
    await paperwork.getByRole('button', { name: `Descargar ${extension}` }).click();
    const download = await pendingDownload;
    expect(download.suggestedFilename()).toBe(name);
    const outputPath = testInfo.outputPath(name);
    await download.saveAs(outputPath);
    const archive = new PizZip(await readFile(outputPath));
    const part = extension === 'XLSX' ? 'xl/worksheets/sheet1.xml' : 'word/document.xml';
    expect(archive.file(part)?.asText()).toContain('Referente de prueba');
  }
  await testInfo.attach('formulario-traslado', {
    body: await paperwork.screenshot(),
    contentType: 'image/png',
  });

  await paperwork.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
  await confirm.getByRole('button', { name: 'Confirmar Traslado' }).click();

  const row = page.getByRole('row').filter({ hasText: patientName });
  await expect(row.getByRole('button', { name: /epicrisis/i })).toBeVisible();
  await expect(row.getByRole('button', { name: /formularios/i })).toHaveCount(0);
  await row.getByTitle('Abrir menú de acciones').click();
  await expect(page.getByRole('menuitem', { name: 'Formularios de traslado' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test.describe('Laboratory orders in the census', () => {
  test.beforeEach(async ({ page, context }) => {
    // Exercise today's order in regular preview builds, where past edits require confirmation.
    await page.clock.setFixedTime(new Date(`${PREVIEW_BOOTSTRAP_DATE}T16:00:00Z`));
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, route => route.abort());
    const beds = buildCanonicalE2ERecord(PREVIEW_BOOTSTRAP_DATE).beds as Record<
      string,
      Record<string, unknown>
    >;
    await seedPersistedSessionAndRecord(page, {
      beds: {
        ...beds,
        R1: {
          ...beds.R1,
          clinicalEpisodeId: 'synthetic-order',
          patientName: SEEDED_PATIENT_NAME,
          pathology: 'DIAGNOSTICO PREVIEW',
        },
      },
    });
    await page.addInitScript(() => {
      localStorage.setItem('hhr_e2e_force_local_only_sync', 'true');
      localStorage.setItem('hhr_e2e_force_editable_record', 'true');
    });
    await page.goto('/census?date=' + PREVIEW_BOOTSTRAP_DATE);
    await expectSeededPatientVisible(page);
  });

  const openOrder = async (page: Page) => {
    await page
      .locator('[data-bed-id="R1"] [data-exam-order-name]')
      .first()
      .click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Orden de exámenes', exact: true }).click();
  };

  test('opens the first order after an offline reload and returns to the same census', async ({
    page,
    context,
  }) => {
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectSeededPatientVisible(page);
    await openOrder(page);
    const modal = page.getByTestId('exam-request-modal');
    await modal.getByText('GLICEMIA', { exact: true }).first().click();
    await expect(modal.getByText('1 examen', { exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Imprimir', exact: true })).toBeEnabled();
    await expect(modal.getByText(/La línea FIRMA se imprimirá en blanco/)).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    for (const alt of ['Logo HHR', 'Logo SSMO']) {
      const logo = modal.getByAltText(alt);
      await expect(logo).toBeVisible();
      await logo.evaluate((image: HTMLImageElement) => image.decode());
    }
    await page.emulateMedia({ media: 'screen' });
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expectSeededPatientVisible(page);
    await expect(page.getByRole('status', { name: 'Eloísa sin conexión' })).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('rayen-operations-loading')).toBeHidden();
    await expect(page.getByTitle('Enviar censo')).toBeEnabled();
  });

  test.describe('Interrupted download', () => {
    test.use({ serviceWorkers: 'block' });
    test('keeps the row mounted and retries without reloading', async ({ page }) => {
      const patient = page.locator('[data-testid="patient-row"][data-bed-id="R1"]');
      await updateClinicalDiagnosis(page, patient, 'R1', 'EDICIÓN LOCAL');
      const row = await patient.elementHandle();
      await page.evaluate(() => window.scrollTo(0, 60));
      const scrollY = await page.evaluate(() => window.scrollY);
      await page.route('**/ExamRequestModal-*.js', route => route.abort(), { times: 1 });
      await openOrder(page);
      await expect(page.getByText('No se pudo abrir la solicitud de laboratorio.')).toBeVisible();
      await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
      await expect(page.getByTestId('exam-request-modal')).toBeVisible();
      await expect(
        page.getByTestId('exam-request-modal').getByLabel('Diagnóstico', { exact: true })
      ).toHaveValue('EDICIÓN LOCAL');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('exam-request-modal')).toBeHidden();
      expect(await row?.evaluate(element => element.isConnected)).toBe(true);
      await expect(patient.getByTitle('Editar diagnóstico', { exact: true })).toContainText(
        'EDICIÓN LOCAL'
      );
      expect(await page.evaluate(() => window.scrollY)).toBe(scrollY);
    });
  });
});
