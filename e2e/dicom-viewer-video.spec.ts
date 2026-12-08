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
  sampleVideoFrames,
  setup,
} from './fixtures/dicomViewer';
import {
  syntheticDicom,
  SYNTHETIC_PATIENT_ID,
  SYNTHETIC_STUDY_UID,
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
});
