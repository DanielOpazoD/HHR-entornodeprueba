import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import {
  openLocalViewer,
  openSalvador,
  openViewer,
  paneTools,
  recordCameras,
  routeUniformCt,
  setup,
  study,
} from './fixtures/dicomViewer';
import {
  syntheticDicom,
  SYNTHETIC_PATIENT_ID,
  syntheticSopUid,
} from '../src/tests/fixtures/syntheticDicom';

test.describe('DICOM viewer MPR, 3D geometry and measurements', () => {
  test.setTimeout(150000);
  test.use({ viewport: { width: 1440, height: 1000 } });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  for (const calibrated of [true, false])
    test(`quantitative MPR ${calibrated ? 'measures calibrated HU and ROI' : 'blocks uncalibrated intensities'}`, async ({
      page,
    }) => {
      await setup(page);
      await page.route('**/mmradDicomSantiago', async route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'instance') return route.fallback();
        const index = Number(String(body.ticket).split('-')[1]);
        await route.fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              index,
              24,
              SYNTHETIC_PATIENT_ID,
              undefined,
              undefined,
              undefined,
              undefined,
              { slope: '2', intercept: '-1024', unit: calibrated ? 'HU' : 'US', pixelValue: 533 }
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
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      const contrast = viewer.getByRole('button', {
        name: 'Contraste (ventana y nivel)',
        exact: true,
      });
      await expect(contrast).toContainText('Contraste');
      await contrast.click();
      await expect(contrast).toHaveAttribute('aria-pressed', 'true');
      const probe = viewer.getByRole('button', { name: 'Lectura HU', exact: true });
      const roi = viewer.getByRole('button', { name: 'ROI elíptica', exact: true });
      if (!calibrated) {
        await expect(probe).toBeDisabled();
        await expect(roi).toBeDisabled();
        return;
      }
      await expect(probe).toBeEnabled();
      await viewer.getByLabel('Planos vinculados').uncheck();
      const canvas = viewer.locator('.dicom-canvas').first();
      const box = (await canvas.boundingBox())!;
      await probe.click();
      await canvas.click({ position: { x: box.width * 0.5, y: box.height * 0.5 } });
      await expect(canvas.locator('svg')).toContainText('42.0 HU');
      await viewer.getByRole('button', { name: 'Borrar medidas' }).click();
      await expect(canvas.locator('svg')).not.toContainText('42.0 HU');
      await roi.click();
      await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.58, { steps: 8 });
      await page.mouse.up();
      await expect(canvas.locator('svg')).toContainText('Promedio: 42.0 HU');
      await expect(canvas.locator('svg')).toContainText('DE: 0.0 HU');
      await expect(canvas.locator('svg')).toContainText(/Área: [1-9][0-9.]* mm²/);
      await viewer.getByRole('button', { name: 'Borrar medidas' }).click();
      await expect(canvas.locator('svg')).not.toContainText('Promedio');
    });

  test('rotates MPR about a shared physical point and projects full-width slabs safely', async ({
    page,
  }) => {
    await setup(page);
    await page.evaluate(() => {
      const cameras: Record<string, { focalPoint: number[]; viewPlaneNormal: number[] }> = {};
      Object.assign(window, { syntheticMprCameras: cameras });
      document.addEventListener(
        'CORNERSTONE_CAMERA_MODIFIED',
        event => {
          const detail = (event as CustomEvent).detail;
          if (detail.viewportId.includes('-mpr-'))
            cameras[detail.viewportId.slice(-1)] = structuredClone(detail.camera);
        },
        true
      );
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    const coordinates = viewer.getByLabel('Coordenadas del punto LPS');
    const initialPoint = await coordinates.textContent();
    const hash = () =>
      viewer
        .locator('.dicom-canvas canvas')
        .first()
        .evaluate(node => {
          let value = 2166136261;
          for (const char of (node as HTMLCanvasElement).toDataURL())
            value = Math.imul(value ^ char.charCodeAt(0), 16777619);
          return value;
        });
    const initialHash = await hash();
    await viewer.getByLabel('Reconstrucción MPR', { exact: true }).click();
    await viewer.getByLabel('Espesor MPR en milímetros').fill('12');
    await expect(viewer.getByLabel('Reconstrucción Axial', { exact: true })).toHaveText(
      'Promedio · 12 mm'
    );
    await expect(viewer.getByRole('button', { name: 'Lectura HU', exact: true })).toBeDisabled();
    await expect.poll(hash).not.toBe(initialHash);
    const average = await hash();
    await viewer.getByLabel('Proyección MPR').selectOption('mip');
    await expect.poll(hash).not.toBe(average);
    const mip = await hash();
    await viewer.getByLabel('Proyección MPR').selectOption('minip');
    await expect.poll(hash).not.toBe(mip);
    await viewer.getByRole('button', { name: 'Restablecer MPR', exact: true }).click();
    await expect(viewer.getByLabel('Espesor MPR en milímetros')).toHaveValue('0');
    await expect(coordinates).toHaveText(initialPoint!);
    await expect.poll(hash).toBe(initialHash);
    await viewer.getByLabel('Marcador de referencia').selectOption('point');
    await viewer.getByLabel('Rotar planos', { exact: true }).check();
    await expect(viewer.getByLabel('Marcador de referencia')).toHaveValue('lines');
    await viewer.getByLabel('Reconstrucción MPR', { exact: true }).click();
    const axial = viewer.locator('.dicom-canvas').first();
    const box = (await axial.boundingBox())!;
    const handle = await axial.locator('svg line').evaluateAll(lines => {
      const line = lines
        .map(item => ({
          x1: Number(item.getAttribute('x1')),
          y1: Number(item.getAttribute('y1')),
          x2: Number(item.getAttribute('x2')),
          y2: Number(item.getAttribute('y2')),
        }))
        .find(item => Math.hypot(item.x2 - item.x1, item.y2 - item.y1) > 60);
      if (!line) throw new Error('Missing synthetic reference line');
      return { x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 };
    });
    await page.mouse.move(box.x + handle.x, box.y + handle.y);
    await page.mouse.down();
    await page.mouse.move(box.x + handle.x + 45, box.y + handle.y + 55, { steps: 15 });
    await page.mouse.up();
    await expect(viewer.getByLabel('Reconstrucción Coronal', { exact: true })).toContainText(
      'Oblicuo'
    );
    await expect(coordinates).toHaveText(initialPoint!);
    await viewer.screenshot({ path: test.info().outputPath('synthetic-oblique-mpr.png') });
    const cameras = await page.evaluate(
      () =>
        (
          window as unknown as {
            syntheticMprCameras: Record<
              string,
              { focalPoint: number[]; viewPlaneNormal: number[] }
            >;
          }
        ).syntheticMprCameras
    );
    const point = initialPoint!.match(/-?\d+\.\d+/g)!.map(Number);
    const normals = Object.values(cameras).map(camera => camera.viewPlaneNormal);
    expect(normals).toHaveLength(3);
    Object.values(cameras).forEach(camera => {
      expect(
        Math.abs(
          camera.viewPlaneNormal.reduce(
            (sum, n, i) => sum + n * (point[i] - camera.focalPoint[i]),
            0
          )
        )
      ).toBeLessThan(0.1);
      expect(camera.viewPlaneNormal.reduce((sum, n) => sum + n * n, 0)).toBeCloseTo(1, 5);
    });
    expect(Math.abs(normals[0].reduce((sum, n, i) => sum + n * normals[1][i], 0))).toBeLessThan(
      1e-5
    );
    await viewer.getByRole('button', { name: 'Contraste (ventana y nivel)', exact: true }).click();
    await viewer.getByRole('button', { name: 'Corte siguiente Axial', exact: true }).click();
    await expect(coordinates).not.toHaveText(initialPoint!);
    await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
    await axial.click({ position: { x: box.width * 0.4, y: box.height * 0.4 } });
    await axial.click({ position: { x: box.width * 0.6, y: box.height * 0.6 } });
    await expect(axial.locator('svg')).toContainText('mm');
    await viewer.getByLabel('Reconstrucción MPR', { exact: true }).click();
    await viewer.getByRole('button', { name: 'Restablecer MPR', exact: true }).click();
    await expect(viewer.getByLabel('Reconstrucción Coronal', { exact: true })).toHaveText(
      'Corte fino'
    );
    await expect(viewer.getByRole('button', { name: 'Lectura HU', exact: true })).toBeEnabled();
  });

  test.describe('on a high-density display', () => {
    test.use({ deviceScaleFactor: 2 });
    test('draws the measurements, but not the crosshairs, into the PNG capture', async ({
      page,
    }) => {
      await setup(page);
      const editor = await openSalvador(page);
      await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
      await openLocalViewer(page);
      const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
      const ready = () =>
        expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
          timeout: 60000,
        });
      await ready();
      // Grayscale CT with white labels: strongly coloured pixels can only be overlays.
      const colouredPixels = async () => {
        const download = page.waitForEvent('download');
        await viewer.getByRole('button', { name: 'PNG', exact: true }).click();
        const bytes = fs.readFileSync((await (await download).path())!);
        return page.evaluate(async base64 => {
          // The app's CSP blocks fetching data: URLs; decode the bytes directly.
          const blob = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], {
            type: 'image/png',
          });
          const bitmap = await createImageBitmap(blob);
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
          const context = canvas.getContext('2d')!;
          context.drawImage(bitmap, 0, 0);
          const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
          let count = 0;
          for (let i = 0; i < data.length; i += 4)
            if (
              Math.max(data[i], data[i + 1], data[i + 2]) -
                Math.min(data[i], data[i + 1], data[i + 2]) >
              80
            )
              count++;
          return count;
        }, bytes.toString('base64'));
      };
      const pane = viewer.locator('.dicom-canvas').first();
      const measureDistance = async () => {
        await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
        const box = (await pane.boundingBox())!;
        await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.35);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.6, { steps: 12 });
        await page.mouse.up();
        await expect(pane.locator('svg.svg-layer')).toContainText(/\d mm/);
      };
      // Original.
      expect(await colouredPixels()).toBe(0);
      await measureDistance();
      expect(await colouredPixels()).toBeGreaterThan(40);
      // MPR: the coloured crosshairs are on screen, yet stay out of the capture.
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await ready();
      await expect(pane.locator('svg.svg-layer line').first()).toBeAttached();
      expect(await colouredPixels()).toBe(0);
      await measureDistance();
      expect(await colouredPixels()).toBeGreaterThan(40);
    });

    test('measures the dragged MPR distance even after a click left a pending line', async ({
      page,
    }) => {
      await setup(page);
      await page.evaluate(() => {
        const cameras: Record<string, { parallelScale: number }> = {};
        Object.assign(window, { syntheticMprCameras: cameras, syntheticToolClicks: 0 });
        document.addEventListener(
          'CORNERSTONE_CAMERA_MODIFIED',
          event => {
            const detail = (event as CustomEvent).detail;
            if (detail.viewportId.includes('-mpr-'))
              cameras[detail.viewportId.slice(-1)] = structuredClone(detail.camera);
          },
          true
        );
        document.addEventListener(
          'CORNERSTONE_TOOLS_MOUSE_CLICK',
          () => {
            (window as unknown as { syntheticToolClicks: number }).syntheticToolClicks++;
          },
          true
        );
      });
      const editor = await openSalvador(page);
      await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
      await openLocalViewer(page);
      const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
      const ready = () =>
        expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
          timeout: 60000,
        });
      await ready();
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await ready();
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      const panes = viewer.locator('.dicom-canvas');
      // Millimetre offsets (right, up) from a plane's centre, mapped with the plane's camera.
      const at = async (plane: number, [right, up]: [number, number]) => {
        const box = (await panes.nth(plane).boundingBox())!;
        const scale = await page.evaluate(
          index =>
            (
              window as unknown as {
                syntheticMprCameras: Record<string, { parallelScale: number }>;
              }
            ).syntheticMprCameras[index].parallelScale,
          String(plane)
        );
        const mmPerPixel = (2 * scale) / box.height;
        return {
          x: Math.round(box.x + box.width / 2 + right / mmPerPixel),
          y: Math.round(box.y + box.height / 2 - up / mmPerPixel),
        };
      };
      // Cornerstone holds a click for 400 ms to tell it from a double click.
      const click = async (plane: number, offset: [number, number]) => {
        const clicks = () =>
          page.evaluate(
            () => (window as unknown as { syntheticToolClicks: number }).syntheticToolClicks
          );
        const before = await clicks();
        const point = await at(plane, offset);
        await page.mouse.click(point.x, point.y);
        await expect.poll(clicks).toBe(before + 1);
        return point;
      };
      const drag = async (plane: number, from: [number, number], to: [number, number]) => {
        const [a, b] = [await at(plane, from), await at(plane, to)];
        await page.mouse.move(a.x, a.y);
        await page.mouse.down();
        await page.mouse.move(b.x, b.y, { steps: 12 });
        await page.mouse.up();
        return [a, b] as const;
      };
      // The distance line, without the reference lines or the dashed link to its label.
      const drawn = (plane: number) =>
        panes.nth(plane).evaluate(element => {
          const svg = element.querySelector('svg.svg-layer')!;
          const origin = svg.getBoundingClientRect();
          const lines = [...svg.querySelectorAll('line')].filter(
            line =>
              !line.getAttribute('stroke-dasharray') &&
              !['#fb7185', '#4ade80', '#60a5fa'].includes(line.getAttribute('stroke') ?? '')
          );
          const value = (name: string) => Number(lines[0].getAttribute(name));
          return {
            lines: lines.length,
            start: lines[0] && { x: origin.left + value('x1'), y: origin.top + value('y1') },
            end: lines[0] && { x: origin.left + value('x2'), y: origin.top + value('y2') },
            mm: Number(svg.textContent?.match(/(\d+(?:\.\d+)?) mm/)?.[1]),
          };
        });
      const expectMeasured = async (
        plane: number,
        [a, b]: readonly [{ x: number; y: number }, { x: number; y: number }],
        millimetres: number
      ) => {
        await expect.poll(async () => (await drawn(plane)).lines).toBe(1);
        // Cornerstone throttles the label, so it can show an intermediate length for 100 ms.
        await expect
          .poll(async () => Math.abs((await drawn(plane)).mm - millimetres))
          .toBeLessThan(0.3);
        const line = await drawn(plane);
        expect(Math.hypot(line.start.x - a.x, line.start.y - a.y)).toBeLessThanOrEqual(2);
        expect(Math.hypot(line.end.x - b.x, line.end.y - b.y)).toBeLessThanOrEqual(2);
      };
      const clear = async () => {
        await viewer.getByRole('button', { name: 'Borrar medidas' }).click();
        for (const plane of [0, 1, 2])
          await expect.poll(async () => (await drawn(plane)).lines).toBe(0);
      };

      // Offsets are physical, so each distance is the hypotenuse of its millimetre offsets.
      await expectMeasured(0, await drag(0, [-12, -8], [6, 10]), Math.hypot(18, 18));
      await clear();
      // A click on a plane leaves Cornerstone's two-click line pending. The next drag must
      // still measure from where it was pressed, on its own plane, and leave no other line.
      await click(0, [-18, 14]);
      await expectMeasured(0, await drag(0, [-10, 6], [14, -10]), Math.hypot(24, 16));
      await clear();
      await click(0, [16, 12]);
      await expectMeasured(1, await drag(1, [-12, 8], [10, -6]), Math.hypot(22, 14));
      expect((await drawn(0)).lines).toBe(0);
      await clear();
      // Two clicks still measure between them.
      const first = await click(0, [-14, -12]);
      const second = await click(0, [10, 4]);
      await expectMeasured(0, [first, second], Math.hypot(24, 16));
      await clear();
      await viewer.getByRole('button', { name: 'Ampliar Sagital', exact: true }).click();
      await expect
        .poll(() =>
          panes.nth(2).evaluate(element => {
            const canvas = element.querySelector('canvas')!;
            return Math.abs(canvas.width - canvas.clientWidth * devicePixelRatio) <= 1;
          })
        )
        .toBe(true);
      await click(2, [-20, 12]);
      await expectMeasured(2, await drag(2, [-16, 10], [18, -8]), Math.hypot(34, 18));
      await viewer.screenshot({ path: test.info().outputPath('synthetic-mpr-distance.png') });
    });
  });

  test('links MPR coordinates and renders reversible 3D tissue controls', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setup(page);
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    const ready = () =>
      expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
    const hashes = () =>
      viewer.locator('.dicom-canvas canvas').evaluateAll(nodes =>
        nodes.map(node => {
          const canvas = node as HTMLCanvasElement;
          const copy = document.createElement('canvas');
          copy.width = 64;
          copy.height = 64;
          const ctx = copy.getContext('2d')!;
          ctx.drawImage(canvas, 0, 0, 64, 64);
          const data = ctx.getImageData(0, 0, 64, 64).data;
          let hash = 2166136261;
          for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data[i], 16777619);
          return hash;
        })
      );
    await ready();
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await ready();
    // The imaging area dominates the desktop workspace without clipping its footer.
    const workspace = (await viewer.boundingBox())!;
    const imageArea = (await viewer.locator('.dicom-grid').boundingBox())!;
    expect(imageArea.height / workspace.height).toBeGreaterThan(0.72);
    expect(imageArea.y + imageArea.height).toBeLessThanOrEqual(workspace.y + workspace.height);
    await viewer.getByLabel('Información de medidas').click();
    await expect(viewer.getByText('Medidas temporales:', { exact: false })).toBeVisible();
    await viewer.locator('.dicom-canvas').first().focus();
    await page.keyboard.press('Escape');
    await expect(viewer.getByText('Medidas temporales:', { exact: false })).not.toBeVisible();
    await expect(viewer).toBeVisible();
    await viewer.screenshot({ path: test.info().outputPath('synthetic-compact-mpr.png') });
    const coordinates = viewer.getByLabel('Coordenadas del punto LPS');
    await expect(coordinates).toContainText('mm');
    const initial = await coordinates.textContent();
    const originalPlanes = await hashes();
    await viewer.getByRole('button', { name: 'Ampliar Coronal', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).not.toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Coronal', exact: true })).toBeVisible();
    const expandedBox = (await viewer.locator('.dicom-pane[data-expanded="true"]').boundingBox())!;
    expect(expandedBox.width).toBeGreaterThan(imageArea.width * 0.95);
    await expect(coordinates).toHaveText(initial!);
    await viewer.getByRole('button', { name: 'Volver a los tres planos' }).click();
    await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).toBeVisible();
    await viewer.getByRole('button', { name: 'Pantalla completa', exact: true }).click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true);
    await viewer.getByRole('button', { name: 'Salir de pantalla completa' }).click();
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false);
    await expect(viewer).toBeVisible();

    const axial = viewer.locator('.dicom-canvas').nth(0);
    const box = (await axial.boundingBox())!;
    await axial.click({ position: { x: box.width * 0.58, y: box.height * 0.56 } });
    await expect(coordinates).not.toHaveText(initial!);
    await expect
      .poll(async () =>
        (await hashes()).slice(1).every((value, i) => value !== originalPlanes[i + 1])
      )
      .toBe(true);
    const beforeDrag = await coordinates.textContent();
    await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.56);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.6, { steps: 5 });
    await page.mouse.up();
    await expect(coordinates).not.toHaveText(beforeDrag!);
    await viewer.getByRole('button', { name: 'Zoom', exact: true }).click();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.65, { steps: 5 });
    await page.mouse.up();
    await viewer.getByRole('button', { name: 'Restablecer vista', exact: true }).click();
    await expect(coordinates).toHaveText(initial!);
    await expect.poll(hashes).toEqual(originalPlanes);
    const beforeScroll = await coordinates.textContent();
    await viewer.getByRole('button', { name: 'Corte siguiente Axial' }).click();
    await expect(coordinates).not.toHaveText(beforeScroll!);
    await viewer.getByLabel('Marcador de referencia').selectOption('point');
    await viewer.getByLabel('Planos vinculados').uncheck();
    await expect(coordinates).toContainText('desactivada');
    await viewer.getByLabel('Planos vinculados').check();
    await expect(coordinates).toContainText('mm');
    await viewer.getByRole('button', { name: 'Punto de referencia', exact: true }).click();
    const beforeInvert = await hashes();
    await viewer.getByRole('button', { name: 'Invertir grises' }).click();
    await expect.poll(async () => (await hashes())[0] !== beforeInvert[0]).toBe(true);
    await viewer.getByRole('button', { name: 'Invertir grises' }).click();
    await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
    await axial.click({ position: { x: box.width * 0.45, y: box.height * 0.45 } });
    await axial.click({ position: { x: box.width * 0.6, y: box.height * 0.6 } });
    await expect(viewer.locator('.dicom-canvas svg').first()).toContainText('mm');
    await axial.focus();
    await page.keyboard.press('Control+z');
    await expect(viewer.locator('.dicom-canvas svg').first()).not.toContainText('mm');
    await viewer.getByRole('button', { name: 'Ángulo', exact: true }).click();
    for (const [x, y] of [
      [0.45, 0.45],
      [0.55, 0.55],
      [0.45, 0.65],
    ])
      await axial.click({ position: { x: box.width * x, y: box.height * y } });
    await expect(viewer.locator('.dicom-canvas svg').first()).toContainText('°');
    await viewer.getByRole('button', { name: 'Borrar medidas' }).click();
    await expect(viewer.locator('.dicom-canvas svg').first()).not.toContainText('°');
    await viewer.getByRole('button', { name: '3D', exact: true }).click();
    await ready();
    // Wait for the canvas backing size to match its final CSS size before taking a
    // pixel baseline. A layout-triggered resize must not masquerade as a preset change.
    await expect
      .poll(() =>
        viewer
          .locator('.dicom-canvas canvas')
          .first()
          .evaluate(canvas => {
            const image = canvas as HTMLCanvasElement;
            const bounds = image.getBoundingClientRect();
            return (
              Math.abs(image.width - bounds.width * devicePixelRatio) <= 1 &&
              Math.abs(image.height - bounds.height * devicePixelRatio) <= 1
            );
          })
      )
      .toBe(true);
    const bone = await hashes();
    await viewer.getByText('Ajustes 3D', { exact: true }).click();
    const settingsBox = (await viewer
      .locator('.dicom-volume-settings .dicom-popover-body')
      .boundingBox())!;
    expect(settingsBox.y).toBeGreaterThan(workspace.y);
    expect(settingsBox.y + settingsBox.height).toBeLessThan(workspace.y + workspace.height);
    await viewer.getByLabel('Tejido 3D').selectOption('CT-Soft-Tissue');
    await expect.poll(async () => (await hashes())[0] !== bone[0]).toBe(true);
    await viewer.getByLabel('Tejido 3D').selectOption('CT-Bone');
    await expect.poll(async () => (await hashes())[0], { timeout: 30000 }).toBe(bone[0]);
    const beforeClip = await hashes();
    await viewer.getByLabel('Eje de recorte 3D').selectOption('x');
    await viewer.getByLabel('Profundidad de recorte 3D').fill('50');
    await expect
      .poll(async () => (await hashes())[0] !== beforeClip[0], { timeout: 30000 })
      .toBe(true);
    await viewer.getByLabel('Opacidad 3D').fill('40');
    await viewer.getByLabel('Desplazamiento del umbral 3D').fill('100');
    await viewer.getByLabel('Iluminación 3D').uncheck();
    await viewer.getByRole('button', { name: 'Restablecer 3D' }).click();
    await expect(viewer.getByLabel('Eje de recorte 3D')).toHaveValue('none');
    await expect(viewer.getByLabel('Opacidad 3D')).toHaveValue('100');
    await expect.poll(async () => (await hashes())[0], { timeout: 30000 }).toBe(bone[0]);
    await viewer.getByRole('button', { name: 'Original', exact: true }).first().click();
    await ready();
    await expect(viewer.getByRole('alert')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await ready();
    expect(await viewer.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await viewer.getByRole('button', { name: 'Sagital', exact: true }).scrollIntoViewIfNeeded();
    await expect(viewer.getByRole('button', { name: 'Sagital', exact: true })).toBeInViewport();
  });
  for (const scenario of ['localizer', 'unmarked', 'gap'] as const)
    test(`handles ${scenario} sources without losing Original or hiding selection`, async ({
      page,
    }) => {
      const marked = scenario !== 'unmarked';
      const valid = scenario === 'localizer';
      const localizerIndex = scenario === 'gap' ? 12 : 0;
      await setup(page);
      await page.route('**/mmradDicomSantiago', async route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'instance') return route.fallback();
        const index = Number(String(body.ticket).split('-')[1]);
        await route.fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              index,
              24,
              SYNTHETIC_PATIENT_ID,
              undefined,
              undefined,
              index === localizerIndex
                ? { rows: 32, columns: 16, spacing: [2, 4], position: [0, 0], padding: true }
                : undefined,
              index === localizerIndex
                ? {
                    imageType: marked ? 'ORIGINAL\\PRIMARY\\LOCALIZER' : 'ORIGINAL\\PRIMARY\\AXIAL',
                    orientation: [1, 0, 0, 0, 0, 1],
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
      const ready = () =>
        expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
          timeout: 60000,
        });
      await ready();
      for (const mode of ['MPR', '3D']) {
        await viewer.getByRole('button', { name: mode, exact: true }).click();
        if (valid) {
          await ready();
          await expect(viewer.getByRole('alert')).toHaveCount(0);
          await expect(viewer.getByText(/Los localizadores de planificación/)).toHaveCount(0);
          const brightPixels = await viewer.locator('.dicom-canvas canvas').evaluateAll(canvases =>
            canvases.map(node => {
              const canvas = node as HTMLCanvasElement;
              const copy = document.createElement('canvas');
              copy.width = canvas.width;
              copy.height = canvas.height;
              const ctx = copy.getContext('2d')!;
              ctx.drawImage(canvas, 0, 0);
              const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
              let bright = 0;
              for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 20) bright++;
              return bright;
            })
          );
          expect(brightPixels).toHaveLength(mode === 'MPR' ? 3 : 1);
          brightPixels.forEach(count => expect(count).toBeGreaterThan(500));
        } else {
          await expect(viewer.getByRole('alert')).toContainText(
            marked ? 'espaciado uniforme' : 'orientaciones'
          );
          await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
          await expect(viewer.getByText(/Los localizadores de planificación/)).toHaveCount(0);
        }
        await viewer
          .getByRole('button', { name: valid ? 'Original' : 'Volver a original', exact: true })
          .first()
          .click();
        await ready();
        await expect(viewer.getByRole('alert')).toHaveCount(0);
        await expect(viewer.getByText(/Los localizadores de planificación/)).toHaveCount(0);
        await viewer.getByRole('button', { name: 'Corte siguiente Original', exact: true }).click();
        await viewer.getByRole('button', { name: 'Corte anterior Original', exact: true }).click();
      }
    });

  test('explains incompatible reference frames in MPR and 3D and preserves the original view', async ({
    page,
  }) => {
    await setup(page);
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'instance') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
      await route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(
            index,
            24,
            SYNTHETIC_PATIENT_ID,
            undefined,
            index === 1 ? '1.2.826.0.1.3680043.10.543.999' : undefined
          )
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    for (const mode of ['MPR', '3D']) {
      await viewer.getByRole('button', { name: mode, exact: true }).click();
      await expect(viewer.getByRole('alert')).toContainText('distintos marcos de referencia');
      await expect(viewer.getByRole('alert')).not.toContainText('1.2.826');
      await expect(viewer.getByLabel('Reconstrucción MPR', { exact: true })).toHaveCount(0);
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
      await viewer.getByRole('button', { name: 'Volver a original', exact: true }).click();
      await expect(viewer.getByRole('alert')).toHaveCount(0);
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled();
      await expect(viewer.locator('.dicom-canvas canvas')).toBeVisible();
    }
  });

  test('reconstructs heterogeneous physical matrices with calibrated intensities and preserves originals', async ({
    page,
  }) => {
    await setup(page);
    await page.route('**/mmradDicomSantiago', async route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'instance') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
      await route.fulfill({
        contentType: 'application/dicom',
        body: Buffer.from(
          syntheticDicom(
            index,
            24,
            SYNTHETIC_PATIENT_ID,
            undefined,
            undefined,
            index % 2 ? { rows: 32, columns: 16, spacing: [2, 4], position: [1.5, 0.5] } : undefined
          )
        ),
      });
    });
    const editor = await openSalvador(page);
    await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
    await openLocalViewer(page);
    const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
    const ready = () =>
      expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
    await ready();
    for (const mode of ['MPR', '3D', 'Original', 'MPR']) {
      await viewer.getByRole('button', { name: mode, exact: true }).click();
      await ready();
      await expect(viewer.getByRole('alert')).toHaveCount(0);
      await expect(viewer.getByText(/Volumen remuestreado/)).toHaveCount(
        mode === 'Original' ? 0 : 1
      );
      if (mode === 'MPR') await viewer.getByLabel('Ventana predefinida').selectOption('400,40');
      const signatures = await viewer.locator('.dicom-canvas canvas').evaluateAll(canvases =>
        canvases.map(node => {
          const canvas = node as HTMLCanvasElement;
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          const ctx = copy.getContext('2d')!;
          ctx.drawImage(canvas, 0, 0);
          const pixels = ctx.getImageData(0, 0, copy.width, copy.height).data;
          let bright = 0;
          const gray = new Uint32Array(256);
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] > 20) bright++;
            if (pixels[i] > 40 && pixels[i] < 220) gray[pixels[i]]++;
          }
          return { bright, peak: gray.indexOf(Math.max(...gray)) };
        })
      );
      expect(signatures).toHaveLength(mode === 'MPR' ? 3 : 1);
      signatures.forEach(signature => {
        expect(signature.bright).toBeGreaterThan(500);
        if (mode === 'MPR') {
          expect(signature.peak).toBeGreaterThan(120);
          expect(signature.peak).toBeLessThan(165);
        }
      });
    }
  });

  for (const failure of ['coverage', 'padding'] as const)
    test(`rejects unsafe heterogeneous ${failure} and recovers original`, async ({ page }) => {
      await setup(page);
      await page.route('**/mmradDicomSantiago', async route => {
        const body = route.request().postDataJSON();
        if (body.action !== 'instance') return route.fallback();
        const index = Number(String(body.ticket).split('-')[1]);
        await route.fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              index,
              24,
              SYNTHETIC_PATIENT_ID,
              undefined,
              undefined,
              index % 2
                ? {
                    rows: 32,
                    columns: failure === 'coverage' ? 33 : 32,
                    spacing: [2, 2],
                    position: [0.5, 0.5],
                    padding: failure === 'padding',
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
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      for (const mode of ['MPR', '3D']) {
        await viewer.getByRole('button', { name: mode, exact: true }).click();
        await expect(viewer.getByRole('alert')).toContainText(
          failure === 'coverage' ? 'campos físicos diferentes' : 'relleno'
        );
        await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeDisabled();
        await viewer.getByRole('button', { name: 'Volver a original', exact: true }).click();
        await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled();
        await expect(viewer.getByRole('alert')).toHaveCount(0);
      }
    });

  test.describe('measurements in Original and Comparar', () => {
    test('measures dragged millimetres in Original and keeps them across views', async ({
      page,
    }) => {
      await setup(page);
      await recordCameras(page);
      const viewer = await openViewer(page);
      const { at, drag, click, drawn, expectLength, panes } = paneTools(page, viewer);
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      const [a, b] = await drag(0, [-12, -8], [6, 10]);
      await expectLength(0, Math.hypot(18, 18));
      const line = await drawn(0);
      expect(line.lines).toBe(1);
      expect(Math.hypot(line.start.x - a.x, line.start.y - a.y)).toBeLessThanOrEqual(2);
      expect(Math.hypot(line.end.x - b.x, line.end.y - b.y)).toBeLessThanOrEqual(2);
      // CT has no projection calibration: the distance is plain millimetres.
      expect(line.text).not.toMatch(/detector|paciente|sin calibrar/);
      await viewer.getByRole('button', { name: 'Borrar medidas', exact: true }).click();
      await expect.poll(async () => (await drawn(0)).lines).toBe(0);

      // #1190 in Original: a click leaves a pending line; the next drag still measures itself.
      await click(0, [-18, 14]);
      await drag(0, [-10, 6], [14, -10]);
      await expectLength(0, Math.hypot(24, 16));
      await expect.poll(async () => (await drawn(0)).lines).toBe(1);

      await expect(viewer.getByRole('button', { name: 'Ángulo de Cobb', exact: true })).toHaveCount(
        0
      );
      await viewer.getByRole('button', { name: 'Ángulo', exact: true }).click();
      await drag(0, [-14, 12], [14, 12]);
      await click(0, [14, -12]);
      await expect.poll(async () => (await drawn(0)).text).toContain('90.0°');

      // Measurements outlive a view change while the viewer stays open.
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).toBeVisible({
        timeout: 60000,
      });
      await viewer.getByRole('button', { name: 'Original', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'Distancia', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await expectLength(0, Math.hypot(24, 16));
      await expect(viewer.getByLabel('Medidas (2)', { exact: true })).toBeVisible();
      // Ctrl/⌘ Z removes the newest one in this view: the angle.
      await panes.first().focus();
      await page.keyboard.press('ControlOrMeta+z');
      await expect(viewer.getByLabel('Medidas (1)', { exact: true })).toBeVisible();
      await expect.poll(async () => (await drawn(0)).text).not.toContain('90.0°');
      await expectLength(0, Math.hypot(24, 16));
      // With a half-drawn line, undo drops only that line.
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      await click(0, [10, -14]);
      const follow = await at(0, [16, -10]);
      await page.mouse.move(follow.x, follow.y, { steps: 4 });
      await expect.poll(async () => (await drawn(0)).lines).toBe(2);
      await panes.first().focus();
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(async () => (await drawn(0)).lines).toBe(1);
      await expect(viewer.getByLabel('Medidas (1)', { exact: true })).toBeVisible();
      await expectLength(0, Math.hypot(24, 16));

      // An MPR distance also survives a trip to Original and back.
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).toBeVisible({
        timeout: 60000,
      });
      await viewer.getByLabel('Planos vinculados').uncheck();
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      await drag(0, [-8, 4], [8, 4]);
      await expectLength(0, 16);
      await viewer.getByRole('button', { name: 'Original', exact: true }).click();
      await expect(viewer.getByLabel('Medidas (2)', { exact: true })).toBeVisible({
        timeout: 60000,
      });
      await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'Axial', exact: true })).toBeVisible({
        timeout: 60000,
      });
      await expectLength(0, 16);
      await viewer.getByLabel('Medidas (2)', { exact: true }).click();
      await expect(viewer.getByRole('list', { name: 'Lista de medidas' })).toContainText(
        /serie 1, MPR axial, corte \d+: distancia (15,9|16,0|16,1) mm/
      );
    });

    for (const calibrated of [true, false])
      test(`Original ${calibrated ? 'reports HU on validated CT' : 'never shows HU on unvalidated CT'}`, async ({
        page,
      }) => {
        await setup(page);
        await routeUniformCt(page, calibrated);
        await recordCameras(page);
        const viewer = await openViewer(page);
        const { at, drag, drawn } = paneTools(page, viewer);
        const centre = await at(0, [0, 0]);
        await page.mouse.move(centre.x - 20, centre.y);
        await page.mouse.move(centre.x, centre.y, { steps: 5 });
        const cursor = viewer.getByLabel('HU bajo el cursor', { exact: true });
        if (calibrated) await expect(cursor).toHaveText('Cursor: 42 HU');
        else await expect(cursor).toHaveText('');

        await viewer.getByRole('button', { name: 'ROI elíptica', exact: true }).click();
        await drag(0, [0, 0], [10, -8]);
        const svg = viewer.locator('.dicom-canvas').first().locator('svg');
        await expect(svg).toContainText(/Área: [1-9][0-9.]* mm²/);
        if (calibrated) {
          await expect(svg).toContainText('Promedio: 42.0 HU');
          await expect(svg).toContainText('DE: 0.0 HU');
        } else {
          await expect(svg).toContainText('HU no disponible');
          await expect(svg).not.toContainText('Promedio');
        }
        await viewer.getByRole('button', { name: 'Borrar medidas', exact: true }).click();
        await expect.poll(async () => (await drawn(0)).text).toBe('');
        await viewer.getByRole('button', { name: 'ROI rectangular', exact: true }).click();
        await drag(0, [-10, 8], [8, -6]);
        if (calibrated) await expect(svg).toContainText('Mín/Máx: 42 / 42 HU');
        else await expect(svg).not.toContainText(/42(\.0)? HU/);
        await viewer.getByRole('button', { name: 'ROI circular', exact: true }).click();
        await drag(0, [14, 14], [18, 14]);
        await viewer.getByRole('button', { name: 'Densidad puntual', exact: true }).click();
        const probe = await at(0, [-16, -16]);
        await page.mouse.click(probe.x, probe.y);
        if (calibrated) await expect(svg).toContainText('42.0 HU');
        await expect(viewer.getByLabel('Medidas (3)', { exact: true })).toBeVisible();
        await viewer.getByLabel('Medidas (3)', { exact: true }).click();
        const list = viewer.getByRole('list', { name: 'Lista de medidas' });
        if (calibrated) {
          await expect(list).toContainText('ROI rectangular 42 UH (DE 0)');
          await expect(list).toContainText('densidad 42 UH');
        } else {
          await expect(list).not.toContainText('UH (DE');
          await expect(list).toContainText('densidad: UH no disponible');
        }
      });

    test('lists measurements by slice, jumps to them and copies plain text', async ({
      page,
      context,
    }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await setup(page);
      await routeUniformCt(page, true);
      await recordCameras(page);
      const viewer = await openViewer(page);
      const { drag, drawn, expectLength, panes } = paneTools(page, viewer);
      const slice = viewer.getByLabel('Corte solicitado', { exact: true });
      await expect(slice).toHaveValue('13');
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      await drag(0, [-10, 0], [14, 0]);
      await expectLength(0, 24);
      await panes.first().focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(slice).toHaveValue('15');
      await expect.poll(async () => (await drawn(0)).lines).toBe(0);
      await viewer.getByRole('button', { name: 'ROI elíptica', exact: true }).click();
      await drag(0, [0, 0], [10, -8]);
      await expect(panes.first().locator('svg')).toContainText('Promedio: 42.0 HU');

      await viewer.getByLabel('Medidas (2)', { exact: true }).click();
      const items = viewer.getByRole('list', { name: 'Lista de medidas' }).getByRole('listitem');
      await expect(items).toHaveCount(2);
      await expect(items.nth(0)).toContainText('serie 1, corte 13');
      // 24 mm dragged; the pointer lands on whole pixels, so allow the last decimal to move.
      await expect(items.nth(0)).toContainText(/distancia (23,9|24,0|24,1) mm/);
      await expect(items.nth(1)).toContainText('serie 1, corte 15');
      await expect(items.nth(1)).toContainText(/ROI 42 UH \(DE 0\), área \d+,\d (mm|cm)²/);
      await items
        .nth(0)
        .getByRole('button', { name: /corte 13/ })
        .click();
      await expect(slice).toHaveValue('13');
      await expectLength(0, 24);

      await viewer.getByRole('button', { name: 'Copiar medidas', exact: true }).click();
      await expect(viewer.getByText('Medidas copiadas. Pégalas en la nota clínica.')).toBeVisible();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toMatch(
        /^TAC SINTÉTICO, serie 1, corte 13: distancia (23,9|24,0|24,1) mm\nTAC SINTÉTICO, serie 1, corte 15: ROI 42 UH \(DE 0\), área \d+,\d (mm|cm)²$/
      );
      // Plain clinical text: no patient name, RUT or synthetic patient ID.
      expect(copied).not.toMatch(/PACIENTE|11\.111\.111|111111111/);
      await viewer.getByText('Volumen estimado', { exact: true }).click();
      await viewer
        .getByLabel('A, diámetro mayor (mm): tomar de una distancia', { exact: true })
        .selectOption({ index: 1 });
      await viewer
        .getByLabel('B, perpendicular a A en el mismo corte (mm)', { exact: true })
        .fill('20');
      await viewer.getByLabel('Cortes con hemorragia', { exact: true }).fill('5');
      // Slice interval from the synthetic positions: 2 mm apart. C = 5 × 2 = 10 mm.
      await expect(viewer.getByLabel('Intervalo entre cortes (mm)', { exact: true })).toHaveValue(
        '2,0'
      );
      await expect(viewer.getByLabel('Resultado ABC/2', { exact: true })).toContainText(
        /C = 5 × 2,0 mm = 10,0 mm\. ABC\/2 = (23,9|24,0|24,1) × 20,0 × 10,0 \/ 2 = 2,4 mL \(estimado\)/
      );
      await viewer.screenshot({ path: test.info().outputPath('synthetic-measurements-panel.png') });

      await items.nth(1).getByRole('button', { name: 'Borrar medida 2', exact: true }).click();
      await expect(items).toHaveCount(1);
      await panes.first().focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await expect(slice).toHaveValue('15');
      await expect.poll(async () => (await drawn(0)).text).toBe('');

      // Comparar draws the same measurement in its panel and adds its own to the list.
      await viewer.getByRole('button', { name: 'Comparar', exact: true }).click();
      await expect(viewer.getByText('Posición vinculada', { exact: true })).toBeVisible();
      await viewer.getByLabel('Medidas (1)', { exact: true }).click();
      await viewer.getByRole('button', { name: /corte 13/ }).click();
      await expect(viewer.getByLabel('Corte panel 1', { exact: true })).toHaveValue('13');
      await expectLength(0, 24);
      await viewer.getByLabel('Medidas (1)', { exact: true }).click();
      // Both panels show this series; a slice without drawings keeps the new line alone.
      await viewer.getByLabel('Corte panel 2', { exact: true }).fill('10');
      await expect(viewer.getByLabel('Corte panel 1', { exact: true })).toHaveValue('10');
      await viewer.getByRole('button', { name: 'Restablecer panel', exact: true }).click();
      await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
      await drag(1, [-6, 6], [6, 6]);
      await expectLength(1, 12);
      await expect(viewer.getByLabel('Medidas (2)', { exact: true })).toBeVisible();
      await viewer.getByRole('button', { name: 'Volver', exact: true }).click();
      await expect(viewer.getByRole('button', { name: 'Distancia', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await expect(viewer.getByLabel('Medidas (2)', { exact: true })).toBeVisible();

      // Closing the viewer drops every measurement.
      await viewer.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
      await openLocalViewer(page);
      await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
        timeout: 60000,
      });
      await expect(viewer.getByLabel('Medidas (0)', { exact: true })).toBeVisible();
    });

    test('labels radiograph distances by where they were calibrated', async ({ page }) => {
      await setup(page);
      const DX = '1.2.840.10008.5.1.4.1.1.1.1';
      const kinds = {
        detector: { imagerSpacing: [0.2, 0.2] as [number, number], omitPixelSpacing: true },
        patient: {
          imagerSpacing: [0.2, 0.2] as [number, number],
          magnification: '1.25',
          omitPixelSpacing: true,
        },
        none: { omitPixelSpacing: true },
      };
      const radiographs = Object.keys(kinds).map((kind, i) => ({
        uid: `1.2.826.0.1.3680043.10.543.7${i}`,
        number: i + 2,
        description: `Radiografía sintética ${kind}`,
        modality: 'DX',
        rows: 64,
        columns: 64,
        instances: [{ uid: syntheticSopUid(0), number: 1, frames: 1, ticket: `rx-${kind}-0` }],
      }));
      await page.route('**/mmradDicomSantiago', route => {
        const body = route.request().postDataJSON();
        if (body.action === 'metadata')
          return route.fulfill({
            contentType: 'application/json',
            body: JSON.stringify({ ...study, series: radiographs }),
          });
        const kind = String(body.ticket).split('-')[1] as keyof typeof kinds;
        const series = radiographs[Object.keys(kinds).indexOf(kind)];
        return route.fulfill({
          contentType: 'application/dicom',
          body: Buffer.from(
            syntheticDicom(
              0,
              1,
              SYNTHETIC_PATIENT_ID,
              undefined,
              undefined,
              undefined,
              { modality: 'DX', sopClass: DX, seriesUid: series.uid },
              undefined,
              kinds[kind]
            )
          ),
        });
      });
      await recordCameras(page);
      const viewer = await openViewer(page);
      const { drawn } = paneTools(page, viewer);
      const measure = async () => {
        await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
        // The same fraction of each 64 × 64 radiograph, whatever its spacing.
        const box = (await viewer.locator('.dicom-canvas').first().boundingBox())!;
        const side = Math.min(box.width, box.height);
        await page.mouse.move(box.x + box.width / 2 - side / 4, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + side / 4, box.y + box.height / 2, {
          steps: 12,
        });
        await page.mouse.up();
        // Cornerstone throttles the label: wait until two reads 300 ms apart agree.
        let settled = '';
        await expect
          .poll(async () => {
            const before = (await drawn(0)).text;
            await page.waitForTimeout(300);
            settled = (await drawn(0)).text;
            return /\d/.test(settled) && settled === before;
          })
          .toBe(true);
        return settled;
      };
      const select = async (kind: keyof typeof kinds) => {
        await viewer
          .getByLabel('Serie DICOM')
          .selectOption(radiographs[Object.keys(kinds).indexOf(kind)].uid);
        await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
          timeout: 60000,
        });
      };
      const value = (text: string) => Number(text.match(/(\d+(?:\.\d+)?) (mm|px)/)![1]);
      const detector = await measure();
      expect(detector).toMatch(/^\d+\.\d mm \(en detector\)$/);
      await select('patient');
      const patient = await measure();
      expect(patient).toMatch(/^\d+\.\d mm \(en paciente, ERMF\)$/);
      await select('none');
      const pixels = await measure();
      expect(pixels).toMatch(/^\d+\.\d px \(sin calibrar\)$/);
      expect(pixels).not.toContain('mm');
      // Imager Pixel Spacing 0.2 mm, corrected by ERMF 1.25 to 0.16 mm at the patient.
      expect(value(patient) / value(detector)).toBeCloseTo(0.8, 1);
      expect(value(detector) / value(pixels)).toBeCloseTo(0.2, 1);
      // The first radiograph's distance returns with its series.
      await select('detector');
      await expect.poll(async () => (await drawn(0)).text).toBe(detector);
      await viewer.getByLabel('Medidas (3)', { exact: true }).click();
      await expect(viewer.getByRole('list', { name: 'Lista de medidas' })).toContainText(
        /serie 4, corte 1.*px \(sin calibrar\)/
      );
    });
  });
});
