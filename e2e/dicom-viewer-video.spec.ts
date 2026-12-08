import fs from 'node:fs';
import { Input, BufferSource, MP4 } from 'mediabunny';
import { test, expect, type Locator } from '@playwright/test';
import {
  downloadReviewedMp4,
  expectNoMp4Dates,
  openLocalViewer,
  openSalvador,
  openStable3DVideo,
  openViewer,
  paneTools,
  recordCameras,
  routeUniformCt,
  study,
  sampleVideoFrames,
  setup,
} from './fixtures/dicomViewer';
import {
  syntheticDicom,
  SYNTHETIC_PATIENT_ID,
  SYNTHETIC_STUDY_UID,
  syntheticSopUid,
} from '../src/tests/fixtures/syntheticDicom';

test.describe('DICOM viewer MP4 exports', () => {
  test.setTimeout(150000);
  test.use({ viewport: { width: 1440, height: 1000 } });
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
  test('cine exports an ordered inclusive MP4 with direct download and cancellation', async ({
    page,
  }) => {
    await setup(page);
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'instance') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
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
            undefined,
            { slope: '1', intercept: '0', unit: 'HU', pixelValue: 20 + index * 15 }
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
    await viewer.locator('.dicom-cine summary').click();
    await viewer.getByLabel('Corte inicial', { exact: true }).fill('3');
    await viewer.getByLabel('Corte final', { exact: true }).fill('8');
    await viewer.getByLabel('Velocidad cine', { exact: true }).selectOption('5');
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeDisabled();
    await viewer.getByRole('button', { name: 'Cancelar cine / MP4', exact: true }).click();
    await expect(viewer.getByText('Operación cancelada. No se guardó ningún video.')).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Generar MP4', exact: true })).toBeEnabled();
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    const video = viewer.getByLabel('Vista previa MP4', { exact: true });
    await expect(video).toBeVisible({ timeout: 90000 });
    await expect
      .poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(2);
    const info = await video.evaluate(node => {
      const video = node as HTMLVideoElement;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(video, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      return {
        duration: video.duration,
        width: video.videoWidth,
        height: video.videoHeight,
        nonblack: pixels.some((value, i) => i % 4 !== 3 && value > 20),
      };
    });
    expect(info.duration).toBeCloseTo(1.2, 2);
    expect(info.width % 2).toBe(0);
    expect(info.height % 2).toBe(0);
    expect(info.nonblack).toBe(true);
    const intensities = await video.evaluate(async node => {
      const movie = node as HTMLVideoElement;
      const canvas = document.createElement('canvas');
      canvas.width = movie.videoWidth;
      canvas.height = movie.videoHeight;
      const ctx = canvas.getContext('2d')!;
      const values: number[] = [];
      const seekToFrame = async (index: number) => {
        let callbackId = 0;
        let timer = 0;
        let observedTime: number | undefined;
        const seeked = new Promise<void>(resolve => {
          movie.addEventListener('seeked', () => resolve(), { once: true });
        });
        const presented = new Promise<void>(resolve => {
          callbackId = movie.requestVideoFrameCallback(function onFrame(_now, metadata) {
            observedTime = metadata.mediaTime;
            if (Math.round(metadata.mediaTime * 5) === index) resolve();
            else callbackId = movie.requestVideoFrameCallback(onFrame);
          });
        });
        const deadline = new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () =>
              reject(
                new Error(`Frame ${index} not presented; last mediaTime=${observedTime ?? 'none'}`)
              ),
            5000
          );
        });
        try {
          movie.currentTime = index / 5 + 0.05;
          await Promise.race([Promise.all([seeked, presented]), deadline]);
        } finally {
          window.clearTimeout(timer);
          movie.cancelVideoFrameCallback(callbackId);
        }
      };
      // Start elsewhere so sampling frame zero also waits for a new presentation.
      await seekToFrame(5);
      for (let i = 0; i < 6; i++) {
        await seekToFrame(i);
        ctx.drawImage(movie, 0, 0);
        values.push(
          ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1)
            .data[0]
        );
      }
      return values;
    });
    await expect(viewer.getByRole('link', { name: 'Descargar MP4', exact: true })).toBeVisible();
    const downloading = page.waitForEvent('download');
    await viewer.getByRole('link', { name: 'Descargar MP4', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('secuencia-dicom.mp4');
    const bytes = fs.readFileSync((await download.path())!);
    await test.info().attach('synthetic-dicom-cine.mp4', { body: bytes, contentType: 'video/mp4' });
    for (let i = 1; i < intensities.length; i++)
      expect(intensities[i]).toBeGreaterThan(intensities[i - 1] + 3);
    const input = new Input({ source: new BufferSource(bytes), formats: [MP4] });
    try {
      const track = await input.getPrimaryVideoTrack();
      expect(track?.codec).toBe('avc');
      expect((await track!.computePacketStats()).packetCount).toBe(6);
      expect(await input.computeDuration()).toBeCloseTo(1.2, 2);
      expect(await input.getAudioTracks()).toHaveLength(0);
    } finally {
      input.dispose();
    }
    expect(bytes.includes(Buffer.from(SYNTHETIC_PATIENT_ID))).toBe(false);
    expect(bytes.includes(Buffer.from(SYNTHETIC_STUDY_UID))).toBe(false);
    expectNoMp4Dates(bytes);
    await viewer.getByRole('button', { name: 'Descartar video', exact: true }).click();
    await expect(video).toHaveCount(0);
    await viewer.getByLabel('Corte final', { exact: true }).fill('24');
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    await viewer.getByRole('button', { name: 'Cancelar cine / MP4', exact: true }).click();
    await expect(viewer.getByText('Operación cancelada. No se guardó ningún video.')).toBeVisible();
    await expect(video).toHaveCount(0);
    await expect(viewer.getByRole('link', { name: 'Descargar MP4', exact: true })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled();
    await viewer.getByRole('button', { name: 'Reproducir', exact: true }).click();
    await viewer.getByRole('button', { name: 'Cerrar modal', exact: true }).click();
    await expect(viewer).toHaveCount(0);
    await openLocalViewer(page);
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    await expect(viewer.getByLabel('Vista previa MP4', { exact: true })).toHaveCount(0);
    await viewer.locator('.dicom-cine summary').click();
    await expect(viewer.getByLabel('Corte inicial', { exact: true })).toHaveValue('1');
    await expect(viewer.getByLabel('Corte final', { exact: true })).toHaveValue('24');
  });
  test('sweeps an MPR plane with its MIP slab into a back-and-forth MP4 and restores the view', async ({
    page,
  }) => {
    await setup(page);
    // One uniform value per axial cut, rising with the cut and inside the W400/L40 window.
    await page.route('**/mmradDicomSantiago', route => {
      const body = route.request().postDataJSON();
      if (body.action !== 'instance') return route.fallback();
      const index = Number(String(body.ticket).split('-')[1]);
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
            undefined,
            { slope: '1', intercept: '0', unit: 'HU', pixelValue: 20 + index * 8 }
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
    await viewer.getByLabel('Reconstrucción MPR', { exact: true }).click();
    await viewer.getByLabel('Espesor MPR en milímetros').fill('10');
    await viewer.getByLabel('Proyección MPR').selectOption('mip');
    await expect(viewer.getByLabel('Reconstrucción Axial', { exact: true })).toHaveText(
      'MIP · 10 mm'
    );
    await viewer.getByLabel('Reconstrucción MPR', { exact: true }).click();
    const coordinates = viewer.getByLabel('Coordenadas del punto LPS');
    await expect(coordinates).toContainText('mm');
    const centered = await coordinates.textContent();
    // Snap the axial plane to a whole cut, the way the sweep renders each cut, and give
    // Cornerstone two animation frames to draw it before reading the canvas.
    await viewer.getByRole('button', { name: 'Corte anterior Axial', exact: true }).click();
    await expect(coordinates).not.toHaveText(centered!);
    await page.evaluate(
      () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    );
    const axial = viewer.locator('.dicom-canvas canvas').first();
    const sample = () =>
      axial.evaluate(node => {
        const canvas = node as HTMLCanvasElement;
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const ctx = copy.getContext('2d')!;
        ctx.drawImage(canvas, 0, 0);
        const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
        let hash = 2166136261;
        for (let i = 0; i < data.length; i += 4) hash = Math.imul(hash ^ data[i], 16777619);
        const middle = (Math.floor(copy.height / 2) * copy.width + Math.floor(copy.width / 2)) * 4;
        return { hash, center: data[middle] };
      });
    const before = await sample();
    const point = await coordinates.textContent();
    await viewer.getByLabel('Video MP4', { exact: true }).click();
    const plane = viewer.getByLabel('Plano del barrido', { exact: true });
    await expect(plane).toContainText('Axial · MIP · 10 mm · corte actual');
    const [current, total] = (await plane.textContent())!
      .match(/corte actual (\d+) de (\d+)/)!
      .slice(1)
      .map(Number);
    expect(total).toBe(24);
    await expect(viewer.getByLabel('Corte final', { exact: true })).toHaveValue('24');
    await expect(viewer.getByLabel('Perfil anónimo', { exact: true })).toBeChecked();
    await viewer.getByLabel('Corte inicial', { exact: true }).fill(String(current));
    await viewer.getByLabel('Corte final', { exact: true }).fill(String(current + 3));
    await viewer.getByLabel('Velocidad del video', { exact: true }).selectOption('5');
    await viewer.getByLabel('Secuencia del video', { exact: true }).selectOption('pingpong');
    await expect(viewer.getByLabel('Duración del video', { exact: true })).toHaveText(
      '6 cuadros · 1,2 s'
    );
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    const video = viewer.getByLabel('Vista previa MP4', { exact: true });
    await expect(video).toBeVisible({ timeout: 90000 });
    await expect
      .poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(2);
    expect(await video.evaluate(node => (node as HTMLVideoElement).duration)).toBeCloseTo(1.2, 2);
    const frames = (await sampleVideoFrames(video, 6, 5)).map(frame => frame.center);
    // The first frame is the cut shown before, with the same MIP slab; a thin cut would
    // be two ramp steps away (about 10 grey levels).
    expect(Math.abs(frames[0] - before.center)).toBeLessThanOrEqual(3);
    const direction = Math.sign(frames[3] - frames[0]);
    expect(direction).not.toBe(0);
    for (let i = 1; i < 4; i++) expect((frames[i] - frames[i - 1]) * direction).toBeGreaterThan(2);
    expect(Math.abs(frames[4] - frames[2])).toBeLessThanOrEqual(2);
    expect(Math.abs(frames[5] - frames[1])).toBeLessThanOrEqual(2);
    await expect(viewer.getByText(/^\d+×\d+ · 6 cuadros · 1,2 s$/)).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'Descargar MP4', exact: true })).toBeVisible();
    const mp4 = await downloadReviewedMp4(page, viewer, 'barrido-mpr-dicom.mp4');
    expect(mp4).toEqual({ codec: 'avc', packets: 6, duration: expect.closeTo(1.2, 2), audio: 0 });
    await viewer.getByRole('button', { name: 'Descartar video', exact: true }).click();
    await expect(video).toHaveCount(0);
    await expect(coordinates).toHaveText(point!);
    await expect.poll(async () => (await sample()).hash).toBe(before.hash);
    await expect(plane).toContainText(`corte actual ${current} de 24`);
    await expect(viewer.getByLabel('Reconstrucción Axial', { exact: true })).toHaveText(
      'MIP · 10 mm'
    );
  });

  test('cancels a 3D MP4 and restores the camera', async ({ page }) => {
    const { viewer, hash, initial } = await openStable3DVideo(page);
    await viewer.getByLabel('Cuadros del giro 3D', { exact: true }).fill('24');
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeDisabled();
    const progress = viewer.getByRole('progressbar', { name: 'Progreso MP4' });
    // Cancel once the camera has turned, so restoring it is observable. Software WebGL
    // renders and encodes slowly, hence the generous waits.
    await expect
      .poll(() => progress.evaluate(node => (node as HTMLProgressElement).value), {
        timeout: 90000,
      })
      .toBeGreaterThan(1);
    await viewer.getByRole('button', { name: 'Cancelar MP4', exact: true }).click();
    await expect(viewer.getByText('Operación cancelada. No se guardó ningún video.')).toBeVisible();
    await expect(viewer.getByLabel('Vista previa MP4', { exact: true })).toHaveCount(0);
    await expect.poll(hash, { timeout: 30000 }).toBe(initial);
    await expect(viewer.getByRole('button', { name: 'MPR', exact: true })).toBeEnabled();
  });

  test('turns the 3D view into a downloadable MP4 about a chosen axis and restores the camera', async ({
    page,
  }) => {
    const { viewer, hash, initial, initialCenter } = await openStable3DVideo(page);
    await viewer.getByLabel('Eje de giro 3D', { exact: true }).selectOption('horizontal');
    await viewer.getByLabel('Cuadros del giro 3D', { exact: true }).fill('4');
    await viewer.getByLabel('Velocidad del video', { exact: true }).selectOption('5');
    await expect(viewer.getByLabel('Duración del video', { exact: true })).toHaveText(
      '4 cuadros · 0,8 s'
    );
    await viewer.getByLabel('Perfil anónimo', { exact: true }).uncheck();
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    const video = viewer.getByLabel('Vista previa MP4', { exact: true });
    await expect(video).toBeVisible({ timeout: 90000 });
    await expect
      .poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState), { timeout: 30000 })
      .toBeGreaterThanOrEqual(2);
    const frames = await sampleVideoFrames(video, 4, 5);
    // 0°, 90°, 180° and 270° about the screen's horizontal axis. The first frame is the
    // view itself; seen from either side, the synthetic volume is taller than from above
    // or below.
    expect(Math.abs(frames[0].center - initialCenter)).toBeLessThanOrEqual(8);
    expect(frames[1].height).toBeGreaterThan(frames[0].height * 1.08);
    expect(frames[3].height).toBeGreaterThan(frames[2].height * 1.08);
    await expect(viewer.getByRole('link', { name: 'Descargar MP4', exact: true })).toBeVisible();
    const mp4 = await downloadReviewedMp4(page, viewer, 'giro-3d-dicom.mp4');
    expect(mp4).toEqual({ codec: 'avc', packets: 4, duration: expect.closeTo(0.8, 2), audio: 0 });
    await viewer.getByRole('button', { name: 'Descartar video', exact: true }).click();
    await expect.poll(hash, { timeout: 30000 }).toBe(initial);
  });

  const expectMeasurementOnlyInSecondFrame = async (viewer: Locator) => {
    const video = viewer.getByLabel('Vista previa MP4', { exact: true });
    await expect(video).toBeVisible({ timeout: 90000 });
    await expect
      .poll(() => video.evaluate(node => (node as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(2);
    const [before, measured, ...after] = (await sampleVideoFrames(video, 4, 5)).map(
      frame => frame.coloured
    );
    expect(measured).toBeGreaterThan(200);
    // H.264 leaves a faint trace of the line in the next frames; a measurement drawn on the
    // wrong slice would be whole there.
    for (const count of [before, ...after]) expect(count).toBeLessThan(measured / 4);
  };

  test('draws an Original measurement into the MP4 frame of its own slice only', async ({
    page,
  }) => {
    await setup(page);
    await recordCameras(page);
    const viewer = await openViewer(page);
    const { drag, drawn } = paneTools(page, viewer);
    await expect(viewer.getByLabel('Estado del corte')).toHaveText('13/24');
    await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
    await drag(0, [-12, -8], [6, 10]);
    await expect.poll(async () => (await drawn(0)).lines).toBe(1);
    await viewer.locator('.dicom-cine summary').click();
    await viewer.getByLabel('Corte inicial', { exact: true }).fill('12');
    await viewer.getByLabel('Corte final', { exact: true }).fill('15');
    await viewer.getByLabel('Velocidad cine', { exact: true }).selectOption('5');
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    await expectMeasurementOnlyInSecondFrame(viewer);
  });

  test('draws an MPR measurement into the sweep frame of its own slice only', async ({ page }) => {
    await setup(page);
    const viewer = await openViewer(page);
    await viewer.getByRole('button', { name: 'MPR', exact: true }).click();
    await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
      timeout: 60000,
    });
    // Snap the axial plane to a whole cut, where the sweep renders each frame.
    await viewer.getByRole('button', { name: 'Corte anterior Axial', exact: true }).click();
    const axial = viewer.locator('.dicom-canvas').first();
    await viewer.getByRole('button', { name: 'Distancia', exact: true }).click();
    const box = (await axial.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.6, { steps: 12 });
    await page.mouse.up();
    await expect(axial.locator('svg.svg-layer')).toContainText(/\d mm/);
    await viewer.getByLabel('Video MP4', { exact: true }).click();
    const plane = viewer.getByLabel('Plano del barrido', { exact: true });
    await expect(plane).toContainText('Axial');
    const current = Number((await plane.textContent())!.match(/corte actual (\d+) de/)![1]);
    await viewer.getByLabel('Corte inicial', { exact: true }).fill(String(current - 1));
    await viewer.getByLabel('Corte final', { exact: true }).fill(String(current + 2));
    await viewer.getByLabel('Velocidad del video', { exact: true }).selectOption('5');
    await expect(viewer.getByLabel('Duración del video', { exact: true })).toHaveText(
      '4 cuadros · 0,8 s'
    );
    await viewer.getByRole('button', { name: 'Generar MP4', exact: true }).click();
    await expectMeasurementOnlyInSecondFrame(viewer);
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
