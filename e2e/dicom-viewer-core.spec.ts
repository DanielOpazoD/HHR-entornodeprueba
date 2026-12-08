import fs from 'node:fs';
import sharp from 'sharp';
import PizZip from 'pizzip';
import { PDFDocument } from 'pdf-lib';
import { test, expect } from '@playwright/test';
import {
  installDicomGraphicsProbe,
  liveDicomContexts,
  loseDicomGraphics,
} from './fixtures/dicomGraphics';
import {
  exam,
  link,
  localViewer,
  nativePdfTest,
  openLocalViewer,
  openSalvador,
  setup,
  study,
  viewerTrigger,
} from './fixtures/dicomViewer';
import {
  syntheticDicom,
  SYNTHETIC_PATIENT_ID,
  syntheticSopUid,
} from '../src/tests/fixtures/syntheticDicom';

test.describe('DICOM viewer core flows and Salvador annexes', () => {
  test.setTimeout(150000);
  test.use({ viewport: { width: 1440, height: 1000 } });
  // A test may pass while the viewer still loads its worker; closing the page
  // then aborts that route.fetch and would fail an already verified test.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  nativePdfTest.describe('embedded PDF with the native browser viewer', () => {
    // Full Chromium supports the PDF plugin; the default headless shell downloads PDFs.
    for (const width of [1280, 390])
      nativePdfTest(
        `dismisses tool menus outside and previews the report inside the viewer at ${width}px`,
        async ({ page, context }, testInfo) => {
          await page.setViewportSize({ width, height: 900 });
          await setup(page);
          const errors: string[] = [];
          page.on('pageerror', error => errors.push(error.message));
          const externalViewer =
            'https://ris.mmrad.cl/group/hhangaroa/examenes?_spage=%2Fportlet_action%2Fexamen%2Fabrirestudio&idexamen=123';
          await context.route(externalViewer, route =>
            route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: '<title>Universitas sintético</title><p>Visor institucional de prueba</p>',
            })
          );
          const pdf = await PDFDocument.create();
          pdf.addPage().drawText('INFORME SINTETICO');
          const bytes = Buffer.from(await pdf.save());
          await page.route('**/mmradSearchSantiago*', route =>
            route.fulfill({
              contentType: 'application/json',
              body: JSON.stringify({
                rut: '11111111-1',
                examenes: [
                  {
                    ...exam,
                    dicom_url: externalViewer,
                    pdf_url: 'https://ris.mmrad.cl/report/synthetic.pdf',
                    portal_web_receipt_url: 'https://ris.mmrad.cl/comprobante/synthetic',
                    report: {
                      title: 'TC de prueba',
                      findings: 'Hallazgos de prueba.',
                      impression: 'Impresión de prueba.',
                    },
                  },
                ],
              }),
            })
          );
          await page.route('**/mmradSearchSantiago?action=pdf&*', route =>
            route.fulfill({ contentType: 'application/pdf', body: bytes })
          );
          let downloads = 0;
          page.on('download', () => {
            downloads += 1;
          });
          const editor = await openSalvador(page);
          await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
          const radiology = page.getByRole('dialog', { name: 'Radiología / Imagenología' });
          const trigger = viewerTrigger(page);
          await expect(radiology.getByText('TAC SINTÉTICO')).toBeVisible();
          await expect(page).toHaveTitle(/HHR Hospital Tracker/);
          await expect(page.locator('vite-error-overlay')).toHaveCount(0);
          await expect(radiology.getByText('¡Completado!')).toBeHidden();
          await trigger.focus();
          await trigger.press('Enter');
          const options = radiology.getByRole('group', { name: 'Visualizadores de imágenes' });
          const universitas = options.getByRole('link', { name: 'Universitas', exact: true });
          await expect(universitas).toBeInViewport({ ratio: 1 });
          await expect(localViewer(page)).toBeInViewport({ ratio: 1 });
          await expect(universitas).toHaveAttribute('target', '_blank');
          await expect(trigger).toHaveAttribute('aria-expanded', 'true');
          await testInfo.attach('menu-visores-' + width, {
            body: await page.screenshot({ animations: 'disabled' }),
            contentType: 'image/png',
          });
          await page.keyboard.press('Tab');
          await expect(universitas).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(trigger).toBeFocused();
          await expect(options).toBeHidden();
          await trigger.click();
          await radiology.getByText('TAC SINTÉTICO').click();
          await expect(options).toBeHidden();
          await trigger.click();
          const popupPending = page.waitForEvent('popup');
          await universitas.click();
          const popup = await popupPending;
          await expect(popup).toHaveTitle('Universitas sintético');
          await popup.close();
          await expect(options).toBeHidden();
          expect(errors).toEqual([]);
          await openLocalViewer(page);
          const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
          await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
            timeout: 60000,
          });
          await expect(
            viewer.getByRole('button', { name: 'Ángulo de Cobb', exact: true })
          ).toHaveCount(0);
          const cine = viewer.locator('.dicom-cine');
          await cine.locator('summary').click();
          await expect(viewer.getByLabel('Velocidad cine', { exact: true })).toHaveValue('20');
          await viewer.getByLabel('Corte inicial', { exact: true }).fill('2');
          await expect(cine).toHaveAttribute('open', '');
          await viewer.getByLabel('Teclado', { exact: true }).click();
          await expect(cine).not.toHaveAttribute('open');
          const keyboard = viewer.locator('.dicom-keyboard');
          await expect(keyboard).toHaveAttribute('open', '');
          await viewer.locator('.dicom-canvas').first().click();
          await expect(keyboard).not.toHaveAttribute('open');
          if (width === 1280)
            await viewer.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
          await viewer.getByRole('button', { name: 'Ver informe MMRAD' }).click();
          const report = page.getByRole('dialog', { name: 'Informe MMRAD', exact: true });
          await expect(report).toBeVisible();
          await expect(report.locator('iframe')).toHaveAttribute('src', /^blob:/);
          // Wait for a real PDF sheet, not just the empty native plugin background.
          await expect
            .poll(
              async () => {
                const pixels = await sharp(await report.locator('iframe').screenshot()).stats();
                return pixels.channels[0].mean;
              },
              { timeout: 15000 }
            )
            .toBeGreaterThan(100);
          expect(downloads).toBe(0);
          await expect(report.getByRole('link', { name: 'Descargar PDF' })).toHaveAttribute(
            'download',
            'informe-mmrad.pdf'
          );
          await page.screenshot({ path: test.info().outputPath(`report-${width}.png`) });
          await report.getByRole('button', { name: 'Cerrar informe' }).focus();
          await page.keyboard.press('Escape');
          await expect(report).toHaveCount(0);
          await expect(viewer).toBeVisible();
          await expect(viewer.getByRole('button', { name: 'Ver informe MMRAD' })).toBeFocused();
          await viewer.getByRole('button', { name: 'Ver informe MMRAD' }).click();
          await expect(report).toBeVisible();
          await report.getByRole('button', { name: 'Cerrar informe' }).click();
          await expect(viewer).toBeVisible();
        }
      );
  });
  test('measures cold DICOM startup with controlled metadata and module latency', async ({
    page,
  }) => {
    await setup(page);
    const samples: Record<string, number> = {};
    let instances = 0;
    await page.route('**/assets/dicomRuntime-*.js', async route => {
      samples.moduleStart = performance.now();
      await new Promise(resolve => setTimeout(resolve, 1500));
      await route.continue();
    });
    await page.route('**/mmradDicomSantiago', async route => {
      if (route.request().postDataJSON().action === 'metadata') {
        samples.metadataStart = performance.now();
        await new Promise(resolve => setTimeout(resolve, 1500));
        samples.metadataEnd = performance.now();
      } else {
        instances++;
        samples.firstInstance ??= performance.now();
        expect(samples.metadataEnd).toBeDefined();
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await route.fallback();
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    expect(instances).toBe(0);
    const start = performance.now();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    samples.usable = performance.now();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    samples.complete = performance.now();
    expect(instances).toBe(24);
    expect(samples.moduleStart).toBeLessThan(samples.metadataEnd);
    if (process.env.DICOM_LOAD_BENCHMARK === '1')
      await test.info().attach('dicom-load-benchmark', {
        body: JSON.stringify(
          Object.fromEntries(
            Object.entries(samples).map(([key, value]) => [key, Math.round(value - start)])
          )
        ),
        contentType: 'application/json',
      });
  });
  test('compares verified series by physical position and reuses one series for independent windows', async ({
    page,
  }) => {
    await setup(page);
    const secondUid = '1.2.826.0.1.3680043.10.543.23';
    const second = {
      ...study.series[0],
      uid: secondUid,
      number: 2,
      description: 'Espaciado doble sintético',
      instances: Array.from({ length: 12 }, (_, i) => ({
        uid: syntheticSopUid(i * 2),
        number: i + 1,
        frames: 1,
        ticket: `compare-${i * 2}`,
      })),
    };
    const requests: string[] = [];
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata')
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ ...study, series: [...study.series, second] }),
        });
      const ticket = String(body.ticket);
      requests.push(ticket);
      return route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(
            Number(ticket.split('-')[1]),
            24,
            SYNTHETIC_PATIENT_ID,
            undefined,
            undefined,
            undefined,
            ticket.startsWith('compare') ? { seriesUid: secondUid } : undefined
          )
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    const compare = viewer.getByRole('button', { name: 'Comparar', exact: true });
    await expect(compare).toBeEnabled({ timeout: 60000 });
    await compare.click();
    const left = viewer.getByLabel('Corte panel 1', { exact: true });
    const right = viewer.getByLabel('Corte panel 2', { exact: true });
    await expect(viewer.getByText('Posición vinculada', { exact: true })).toBeVisible();
    await expect(left).toHaveValue('13');
    await expect(right).toHaveValue('13');
    const imageHashes = () =>
      viewer.locator('.dicom-canvas canvas').evaluateAll(canvases =>
        canvases.map(node => {
          const source = node as HTMLCanvasElement;
          const canvas = document.createElement('canvas');
          canvas.width = 64;
          canvas.height = 64;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(source, 0, 0, 64, 64);
          return Array.from(ctx.getImageData(0, 0, 64, 64).data).reduce(
            (sum, value, i) => (sum + value * (i % 97)) % 1000000007,
            0
          );
        })
      );
    await expect
      .poll(async () => {
        const hashes = await imageHashes();
        return hashes.length === 2 && hashes[0] !== hashes[1];
      })
      .toBe(true);
    await viewer.getByLabel('Comparación panel 1', { exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(left).toHaveValue('14');
    await expect(right).toHaveValue('14');
    expect(requests.filter(ticket => ticket.startsWith('synthetic'))).toHaveLength(24);
    await viewer.getByLabel('Vincular paneles', { exact: true }).click();
    await viewer.getByRole('checkbox', { name: 'Ventana', exact: true }).check();
    await viewer.getByLabel('Ventana del panel activo').selectOption('2000,500');
    await expect
      .poll(async () => {
        const hashes = await imageHashes();
        return hashes.length === 2 && hashes[0] === hashes[1];
      })
      .toBe(true);
    await viewer.getByRole('checkbox', { name: 'Zoom', exact: true }).check();
    await viewer.getByRole('button', { name: 'Zoom', exact: true }).click();
    const beforeZoom = await imageHashes();
    const firstCanvas = (await viewer
      .getByLabel('Comparación panel 1', { exact: true })
      .boundingBox())!;
    await page.mouse.move(
      firstCanvas.x + firstCanvas.width / 2,
      firstCanvas.y + firstCanvas.height / 2
    );
    await page.mouse.down();
    await page.mouse.move(
      firstCanvas.x + firstCanvas.width / 2,
      firstCanvas.y + firstCanvas.height / 2 + 65,
      { steps: 8 }
    );
    await page.mouse.up();
    await expect
      .poll(async () => {
        const hashes = await imageHashes();
        return hashes.length === 2 && hashes[0] === hashes[1] && hashes[0] !== beforeZoom[0];
      })
      .toBe(true);
    await expect(viewer.locator('.dicom-compare-links')).not.toHaveAttribute('open');
    await viewer.getByLabel('Vincular paneles', { exact: true }).click();
    await viewer.getByRole('checkbox', { name: 'Posición', exact: true }).uncheck();
    await viewer.getByLabel('Vincular paneles', { exact: true }).click();
    await viewer.getByLabel('Comparación panel 1', { exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(left).toHaveValue('15');
    await expect(right).toHaveValue('14');
    await viewer.getByLabel('Segunda serie').selectOption(secondUid);
    await expect(viewer.getByText('Posición vinculada', { exact: true })).toBeVisible({
      timeout: 60000,
    });
    await expect(left).toHaveValue('13');
    await expect(right).toHaveValue('7');
    await viewer.getByLabel('Comparación panel 2', { exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(right).toHaveValue('8');
    await expect(left).toHaveValue('15');
    await viewer.screenshot({ path: test.info().outputPath('synthetic-series-comparison.png') });
    await viewer.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled();
    expect(requests.filter(ticket => ticket.startsWith('synthetic'))).toHaveLength(24);
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'Comparar', exact: true })).toBeEnabled();
    await viewer.getByRole('button', { name: 'Comparar', exact: true }).click();
    await expect(viewer.getByText('Posición vinculada', { exact: true })).toBeVisible();
    await viewer.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).toBeVisible();
    await expect(viewer.locator('.dicom-canvas canvas')).toHaveCount(3);
  });
  for (const scenario of ['foreign frame', 'perpendicular', 'foreign patient'] as const) {
    test(`comparison safely handles ${scenario}`, async ({ page }) => {
      await setup(page);
      const secondUid = '1.2.826.0.1.3680043.10.543.24';
      const second = {
        ...study.series[0],
        uid: secondUid,
        number: 2,
        description: 'Geometría sintética',
        instances: study.series[0].instances
          .slice(0, 4)
          .map((instance, i) => ({ ...instance, ticket: `other-${i}` })),
      };
      await page.route('**/mmradDicomSantiago', route => {
        const body = route.request().postDataJSON();
        if (body.action === 'metadata')
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ ...study, series: [...study.series, second] }),
          });
        const ticket = String(body.ticket),
          other = ticket.startsWith('other');
        return route.fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              Number(ticket.split('-')[1]),
              24,
              other && scenario === 'foreign patient' ? '222222222' : SYNTHETIC_PATIENT_ID,
              undefined,
              other && scenario === 'foreign frame' ? '1.2.3.999' : undefined,
              undefined,
              other
                ? {
                    seriesUid: secondUid,
                    ...(scenario === 'perpendicular' ? { orientation: [1, 0, 0, 0, 0, 1] } : {}),
                  }
                : undefined
            )
          ),
        });
      });
      const editor = await openSalvador(page);
      await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
      await openLocalViewer(page);
      const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
      await expect(viewer.getByRole('button', { name: 'Comparar', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await viewer.getByRole('button', { name: 'Comparar', exact: true }).click();
      await viewer.getByLabel('Segunda serie').selectOption(secondUid);
      if (scenario === 'foreign patient') {
        await expect(viewer.getByRole('alert')).toContainText('No se pudo validar');
        await expect(viewer.getByLabel('Corte panel 2', { exact: true })).toBeDisabled();
        await expect(
          viewer.getByLabel('Comparación panel 2', { exact: true }).locator('canvas')
        ).toBeHidden();
      } else {
        await expect(
          viewer.getByText('Sin correspondencia geométrica', { exact: true })
        ).toBeVisible({ timeout: 60000 });
        const otherCut = await viewer.getByLabel('Corte panel 2', { exact: true }).inputValue();
        await viewer.getByLabel('Comparación panel 1', { exact: true }).focus();
        await page.keyboard.press('ArrowDown');
        await expect(viewer.getByLabel('Corte panel 1', { exact: true })).toHaveValue('14');
        await expect(viewer.getByLabel('Corte panel 2', { exact: true })).toHaveValue(otherCut);
        if (scenario === 'perpendicular')
          await expect(viewer.getByLabel('Línea de referencia')).toHaveCount(2);
        else await expect(viewer.getByLabel('Línea de referencia')).toHaveCount(0);
      }
      await viewer.getByRole('button', { name: 'Volver', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled();
    });
  }
  test('comparison cancels secondary requests when leaving the viewer', async ({ page }) => {
    await setup(page);
    const secondUid = '1.2.826.0.1.3680043.10.543.25';
    const second = {
      ...study.series[0],
      uid: secondUid,
      number: 2,
      description: 'Descarga lenta sintética',
      instances: study.series[0].instances.map((instance, i) => ({
        ...instance,
        ticket: `slow-${i}`,
      })),
    };
    let requested = 0,
      aborted = 0;
    page.on('requestfailed', request => {
      if (
        request.url().includes('/mmradDicomSantiago') &&
        String(request.postData()).includes('slow-')
      )
        aborted++;
    });
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata')
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ ...study, series: [...study.series, second] }),
        });
      const ticket = String(body.ticket),
        slow = ticket.startsWith('slow');
      if (slow) {
        requested++;
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      await route
        .fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              Number(ticket.split('-')[1]),
              24,
              SYNTHETIC_PATIENT_ID,
              undefined,
              undefined,
              undefined,
              slow ? { seriesUid: secondUid } : undefined
            )
          ),
        })
        .catch(() => undefined);
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'Comparar', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    await viewer.getByRole('button', { name: 'Comparar', exact: true }).click();
    await viewer.getByLabel('Segunda serie').selectOption(secondUid);
    await expect.poll(() => requested).toBeGreaterThan(1);
    const started = requested,
      abortedBeforeClose = aborted;
    await viewer.getByRole('button', { name: 'Volver', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 15000,
    });
    await expect.poll(() => aborted).toBeGreaterThan(abortedBeforeClose);
    expect(requested).toBe(started);
  });
  test('compacts controls, exposes keyboard navigation and reuses sequential prefetched series', async ({
    page,
  }) => {
    await setup(page);
    const secondUid = '1.2.826.0.1.3680043.10.543.22';
    const second = {
      ...study.series[0],
      uid: secondUid,
      number: 2,
      description: 'Segunda sintética',
      instances: study.series[0].instances
        .slice(0, 4)
        .map((item, i) => ({ ...item, ticket: `second-${i}` })),
    };
    const requests: string[] = [];
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata')
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ ...study, series: [...study.series, second] }),
        });
      const ticket = String(body.ticket);
      requests.push(ticket);
      const index = Number(ticket.split('-')[1]);
      return route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(
            index,
            24,
            SYNTHETIC_PATIENT_ID,
            undefined,
            undefined,
            undefined,
            ticket.startsWith('second') ? { seriesUid: secondUid } : undefined
          )
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    await expect(viewer.getByText('PACIENTE SINTÉTICO', { exact: true })).toBeVisible();
    await expect(viewer.getByText('16/10/2026', { exact: true })).toBeVisible();
    await expect(viewer.getByText(/ya puedes navegar|Rueda o flechas/)).toHaveCount(0);
    const windowBox = (await viewer.getByLabel('Ventana predefinida').boundingBox())!;
    const invertBox = (await viewer
      .getByRole('button', { name: 'Invertir grises' })
      .boundingBox())!;
    const cineBox = (await viewer.getByLabel('Cine / MP4', { exact: true }).boundingBox())!;
    expect(Math.abs(windowBox.y - invertBox.y)).toBeLessThan(5);
    expect(Math.abs(windowBox.y - cineBox.y)).toBeLessThan(5);
    await viewer.getByLabel('Carga y conexión', { exact: true }).click();
    await expect(viewer.getByText('Velocidad media')).toBeVisible();
    await viewer.getByLabel('Carga y conexión', { exact: true }).click();
    const canvas = viewer.locator('.dicom-canvas').first();
    await canvas.focus();
    const initial = await viewer.getByLabel('Estado del corte').textContent();
    await page.keyboard.press('ArrowDown');
    await expect(viewer.getByLabel('Estado del corte')).not.toHaveText(initial!);
    await expect.poll(() => requests.length).toBe(28);
    expect(requests.slice(24)).toEqual(['second-0', 'second-1', 'second-2', 'second-3']);
    await viewer.getByLabel('Serie DICOM').selectOption(secondUid);
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    expect(requests.length).toBe(28);
    await viewer.screenshot({ path: test.info().outputPath('synthetic-compact-toolbar.png') });
  });
  test('reuses originals across verified studies and releases them when the patient review closes', async ({
    page,
  }) => {
    await setup(page);
    const secondStudy = {
      ...study,
      uid: '1.2.826.0.1.3680043.10.543.101',
      series: study.series.map(series => ({
        ...series,
        instances: series.instances.map((item, i) => ({ ...item, ticket: `other-${i}` })),
      })),
    };
    await page.route('**/mmradSearchSantiago*', route =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          rut: '11111111-1',
          examenes: [
            exam,
            { ...exam, nombre_examen: 'OTRO TAC SINTÉTICO', dicom_url: `${link}-other` },
          ],
        }),
      })
    );
    let downloads = 0,
      metadata = 0;
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata') {
        metadata++;
        return route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify(body.link === link ? study : secondStudy),
        });
      }
      downloads++;
      const ticket = String(body.ticket);
      return route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(
            Number(ticket.split('-')[1]),
            24,
            SYNTHETIC_PATIENT_ID,
            undefined,
            undefined,
            undefined,
            { studyUid: ticket.startsWith('other-') ? secondStudy.uid : study.uid }
          )
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    for (const index of [0, 1, 0]) {
      await openLocalViewer(page, viewerTrigger(page).nth(index));
      await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await viewer.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
    }
    expect(metadata).toBe(3);
    expect(downloads).toBe(48);
    await page
      .getByRole('dialog', { name: 'Radiología / Imagenología' })
      .getByRole('button', { name: 'Cerrar modal', exact: true })
      .click();
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page, viewerTrigger(page).first());
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    expect(downloads).toBe(72);
  });

  test('recovers only failed cuts and plays a bounded available interval while incomplete', async ({
    page,
  }) => {
    await setup(page);
    const requests = new Map<number, number>();
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
      const count = (requests.get(index) ?? 0) + 1;
      requests.set(index, count);
      if (index === 13 && count <= 3)
        return route.fulfill({
          status: 503,
          contentType: 'application/json',
          headers: { 'Retry-After': '1' },
          body: '{"error":"Synthetic temporary failure"}',
        });
      return route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(syntheticDicom(index, 24)),
        headers: { 'Server-Timing': 'upstream;dur=25' },
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'Reintentar cortes fallidos' })).toBeVisible({
      timeout: 60000,
    });
    await expect(viewer.getByLabel('Descarga de la serie')).toHaveAttribute('value', '23', {
      timeout: 60000,
    });
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeDisabled();
    await viewer.locator('.dicom-load-detail > summary').click();
    await viewer.getByLabel('Descargas simultáneas').selectOption('2');
    await expect(viewer.locator('.dicom-load-detail')).toContainText('Preparación');
    await viewer.locator('.dicom-load-detail > summary').click();
    await viewer.locator('.dicom-cine summary').click();
    await expect(viewer.getByRole('button', { name: 'Generar MP4' })).toBeDisabled();
    await viewer.getByLabel('Intervalo cine parcial').selectOption('0,12');
    await expect(viewer.getByLabel('Corte inicial', { exact: true })).toHaveValue('1');
    await expect(viewer.getByLabel('Corte final', { exact: true })).toHaveValue('13');
    await viewer.getByLabel('Velocidad cine', { exact: true }).selectOption('30');
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'Cancelar cine / MP4' })).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Cancelar cine / MP4' })).not.toBeVisible({
      timeout: 30000,
    });
    expect(requests.get(13)).toBe(3);
    await viewer.locator('.dicom-cine summary').click();
    await viewer.getByRole('button', { name: 'Reintentar cortes fallidos' }).click();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    expect(requests.get(13)).toBe(4);
    expect([...requests].filter(([index]) => index !== 13).every(([, count]) => count === 1)).toBe(
      true
    );
  });

  test('renews expired study access silently and completes the series', async ({ page }) => {
    await setup(page);
    let served = 0;
    let expired = false;
    const metadata: string[] = [];
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata') {
        metadata.push(expired ? 'renewal' : 'open');
        if (!expired) return route.fallback();
        const renewed = {
          ...study,
          series: study.series.map(series => ({
            ...series,
            instances: series.instances.map(instance => ({
              ...instance,
              ticket: instance.ticket.replace('synthetic-', 'renewed-'),
            })),
          })),
        };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(renewed) });
      }
      // The share access lapses mid-series: every original ticket now reads as expired.
      if (String(body.ticket).startsWith('synthetic-') && ++served > 8) {
        expired = true;
        return route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'El acceso al estudio no es válido o venció. Vuelve a abrir el visor.',
            code: 'ticket-expired',
          }),
        });
      }
      return route.fallback();
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    await expect(viewer.getByLabel('Descarga de la serie')).toHaveAttribute('value', '24');
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Reintentar cortes fallidos' })).toHaveCount(0);
    expect(expired).toBe(true);
    expect(metadata).toEqual(['open', 'renewal']);
  });

  test('shows verified cuts progressively and prioritizes navigation before the volume is complete', async ({
    page,
  }) => {
    await setup(page);
    const waiting = new Map<number, () => void>();
    const requested: number[] = [];
    let releaseAll = false;
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
      requested.push(index);
      if (index !== 12 && index !== 23 && !releaseAll)
        await new Promise<void>(resolve => waiting.set(index, resolve));
      await route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(syntheticDicom(index, 24)),
      });
    });
    try {
      const editor = await openSalvador(page);
      await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
      await openLocalViewer(page);
      const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await expect(viewer.getByLabel('Estado del corte')).toHaveText('13/24');
      await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeDisabled();
      await expect(viewer.getByRole('button', { name: '3D', exact: true })).toBeDisabled();
      expect(requested.length).toBeLessThan(24);
      await viewer.getByLabel('Corte solicitado').fill('24');
      await expect(viewer.getByLabel('Estado del corte')).toContainText('Cargando 24/24');
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
      await expect(viewer.getByLabel('Ventana predefinida')).toBeDisabled();
      await expect(
        viewer.getByRole('button', { name: 'Restablecer vista', exact: true })
      ).toBeDisabled();
      await expect.poll(() => waiting.has(13)).toBe(true);
      const offset = requested.length;
      waiting.get(13)!();
      await expect(viewer.getByLabel('Estado del corte')).toHaveText('24/24');
      expect(requested[offset]).toBe(23);
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled();
      releaseAll = true;
      waiting.forEach(resolve => resolve());
      await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await expect(viewer.getByLabel('Descarga de la serie')).toHaveAttribute('value', '24');
    } finally {
      releaseAll = true;
      waiting.forEach(resolve => resolve());
    }
  });

  test('loads only on explicit open, renders original/MPR/3D, captures PNG and appends patient-bound Word annexes', async ({
    page,
  }) => {
    const requests: string[] = [];
    const errors: string[] = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    await setup(page);
    const editor = await openSalvador(page);
    const imagingRequests = () =>
      requests.filter(url =>
        /DicomViewer|vendor-dicom|dicomRuntime|decodeImageFrameWorker|computeWorker|\.wasm|mmradDicomSantiago/.test(
          url
        )
      );
    expect(imagingRequests()).toEqual([]);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await expect(viewerTrigger(page)).toBeVisible({
      timeout: 20000,
    });
    expect(imagingRequests()).toEqual([]);
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await Promise.race([
      expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      }),
      viewer
        .getByRole('alert')
        .waitFor({ state: 'visible', timeout: 60000 })
        .then(async () => {
          throw new Error(await viewer.getByRole('alert').innerText());
        }),
    ]);
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    expect(imagingRequests().some(url => /vendor-dicom/.test(url))).toBe(true);
    expect(imagingRequests().some(url => /openjpeg.*\.wasm/.test(url))).toBe(true);
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 30000,
    });
    await expect(viewer.locator('.dicom-canvas')).toHaveCount(3);
    const signatures = await viewer.locator('.dicom-canvas canvas').evaluateAll(canvases =>
      canvases.map(node => {
        const canvas = node as HTMLCanvasElement;
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context = copy.getContext('2d')!;
        context.drawImage(canvas, 0, 0);
        const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
        let bright = 0;
        const gray = new Uint32Array(256);
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] > 20) bright++;
          if (pixels[i] > 40 && pixels[i] < 220) gray[pixels[i]]++;
        }
        const softTissuePeak = gray.indexOf(Math.max(...gray));
        return { bright, png: copy.toDataURL(), softTissuePeak };
      })
    );
    expect(signatures).toHaveLength(3);
    signatures.forEach(image => {
      expect(image.bright).toBeGreaterThan(500);
      // +60 HU at width 400 / center 40 remains gray for signed and JPEG2000 unsigned originals.
      expect(image.softTissuePeak).toBeGreaterThan(120);
      expect(image.softTissuePeak).toBeLessThan(165);
    });
    expect(new Set(signatures.map(image => image.png)).size).toBe(3);
    await page.screenshot({ path: test.info().outputPath('dicom-mpr.png') });
    await viewer.getByRole('button', { name: 'Añadir al informe' }).click();
    // Capture waits up to 15s for IMAGE_RENDERED before encoding. Software WebGL
    // can exceed the default 5s assertion window; retain the actual success check.
    await expect(viewer.getByRole('status').filter({ hasText: 'Captura añadida' })).toContainText(
      'Captura añadida',
      {
        timeout: 20_000,
      }
    );
    const pngDownload = page.waitForEvent('download');
    await viewer.getByRole('button', { name: 'PNG', exact: true }).click();
    const png = await pngDownload;
    expect(png.suggestedFilename()).toBe('captura-dicom.png');
    const bytes = fs.readFileSync((await png.path())!);
    expect(bytes.subarray(1, 4).toString()).toBe('PNG');
    expect(bytes.length).toBeGreaterThan(1000);
    await viewer.getByRole('button', { name: '3D', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 30000,
    });
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    await viewer.locator('.dicom-canvas').hover();
    await page.mouse.wheel(0, 120);
    await page.screenshot({ path: test.info().outputPath('dicom-3d.png') });
    await viewer.getByRole('button', { name: 'Añadir al informe' }).click();
    await expect(viewer.getByRole('status').filter({ hasText: 'Captura añadida' })).toContainText(
      'Captura añadida',
      {
        timeout: 20_000,
      }
    );
    await viewer.getByRole('button', { name: /Cerrar/ }).click();
    await page
      .getByRole('dialog', { name: 'Radiología / Imagenología' })
      .getByRole('button', { name: /Cerrar/ })
      .click();
    await expect(editor.getByLabel('Descripción anexo 1')).toBeVisible();
    await editor.getByLabel('Descripción anexo 2').fill('Volumen 3D sintético');
    const wordDownload = page.waitForEvent('download');
    await editor.getByRole('button', { name: 'Word (.docx)' }).click();
    const word = await wordDownload;
    const zip = new PizZip(fs.readFileSync((await word.path())!));
    expect(zip.file(/word\/media\/dicom-annex-\d+\.png/)).toHaveLength(2);
    expect(zip.file('word/document.xml')!.asText()).toContain('Volumen 3D sintético');
    await word.saveAs(test.info().outputPath('salvador-anexos.docx'));
    await editor
      .getByLabel('Formulario clínico')
      .selectOption('planilla-monitorizacion-ventilatoria');
    await editor
      .getByLabel('Formulario clínico')
      .selectOption('informe-traslado-hospital-salvador');
    await expect(editor.getByLabel('Descripción anexo 1')).toBeVisible();
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const reopened = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(reopened.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 30000,
    });
    await page.keyboard.press('Escape');
    await expect(reopened).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Radiología / Imagenología' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Radiología / Imagenología' })).toHaveCount(0);
    await expect(editor.getByLabel('Descripción anexo 1')).toBeVisible();
    await editor.getByLabel('RUT', { exact: true }).fill('22.222.222-2');
    await expect(editor.getByLabel('Descripción anexo 1')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
  test('supports manual entry at mobile width without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await setup(page);
    const editor = await openSalvador(page, true);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 30000,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      375
    );
    await page.screenshot({ path: test.info().outputPath('dicom-mobile.png') });
    await viewer.getByRole('button', { name: 'Añadir al informe' }).click();
    await expect(viewer.getByRole('status').filter({ hasText: 'Captura añadida' })).toContainText(
      'Captura añadida'
    );
    await viewer.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Radiología / Imagenología' })
      .getByRole('button', { name: 'Cerrar modal', exact: true })
      .click();
    await expect(editor.getByLabel('Descripción anexo 1')).toBeVisible();
    await expect(editor.getByLabel('Origen de los datos')).toHaveValue('');
  });
  test('blocks an original from another patient before rendering or allowing captures', async ({
    page,
  }) => {
    await setup(page);
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action === 'metadata')
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(study) });
      return route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(Number(String(body.ticket).split('-')[1]), 24, '222222222')
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('alert')).toContainText('no corresponde', { timeout: 30000 });
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
    await expect(viewer.getByRole('button', { name: 'Añadir al informe' })).toBeDisabled();
    await expect(viewer.locator('.dicom-canvas canvas')).toHaveCount(0);
  });

  test('recovers Original and MPR graphics after context loss and reports unrecoverable failure', async ({
    page,
  }) => {
    const expectGraphics = expect.configure({ timeout: 30000 });
    await installDicomGraphicsProbe(page);
    await setup(page);
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    const ready = () =>
      expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 30000,
      });
    await expect(viewer.getByRole('button', { name: 'Comparar', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    const countContexts = () => liveDicomContexts(page);
    const initialContexts = await countContexts();

    await viewer.locator('.dicom-canvas').first().focus();
    await page.keyboard.press('ArrowDown');
    await ready();
    await expect(viewer.getByLabel('Estado del corte')).toHaveText('14/24');
    await loseDicomGraphics(page);
    await expectGraphics.poll(countContexts).toBe(initialContexts);
    await ready();
    await expect(viewer.getByLabel('Estado del corte')).toHaveText('14/24');

    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await ready();
    await viewer.getByLabel('Marcador de referencia').selectOption('point');
    const coordinates = viewer.getByLabel('Coordenadas del punto LPS');
    const point = await coordinates.textContent();
    await loseDicomGraphics(page);
    await expectGraphics.poll(countContexts).toBe(initialContexts);
    await ready();
    await expect(coordinates).toHaveText(point!);

    await loseDicomGraphics(page, false);
    await expect(viewer.getByRole('alert')).toHaveText(
      'No se pudo recuperar la imagen. Cierra y vuelve a abrir el visor.'
    );
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
    await viewer.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
    await expectGraphics.poll(countContexts).toBe(0);
  });
});
