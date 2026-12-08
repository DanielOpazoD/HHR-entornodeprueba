import fs from 'node:fs';
import { Input, BufferSource, MP4 } from 'mediabunny';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { fetchDicomWorker } from './dicomWorkerFetch';
import { buildCanonicalE2ERecord, bootstrapSeededRecord } from './auth';
import { installPreviewFirebaseRuntime } from './previewFirebase';
import {
  syntheticDicom,
  SYNTHETIC_PATIENT_ID,
  SYNTHETIC_SERIES_UID,
  SYNTHETIC_STUDY_UID,
  syntheticSopUid,
} from '../../src/tests/fixtures/syntheticDicom';
import { syntheticJpeg2000Base64 } from '../../src/tests/fixtures/syntheticJpeg2000';

export const DATE = '2026-10-16';
export const link = 'https://ris.mmrad.cl/exam/synthetic';
export const exam = {
  nombre_examen: 'TAC SINTÉTICO',
  fecha_examen: '16/10/2026',
  fecha_asignacion: '',
  mod: 'CT',
  estado: 'Validado',
  pdf_url: null,
  dicom_url: link,
  informe_html_url: null,
  report: null,
};
export const viewerTrigger = (page: Page) =>
  page.getByRole('button', { name: 'Ver imágenes', exact: true });
export const localViewer = (page: Page) =>
  page.getByRole('button', { name: 'Visualizador local', exact: true });
export const openLocalViewer = async (page: Page, trigger = viewerTrigger(page)) => {
  await trigger.click();
  await localViewer(page).click();
};
export const study = {
  uid: SYNTHETIC_STUDY_UID,
  patientId: SYNTHETIC_PATIENT_ID,
  date: '20261016',
  series: [
    {
      uid: SYNTHETIC_SERIES_UID,
      number: 1,
      description: 'Volumen sintético',
      modality: 'CT',
      rows: 64,
      columns: 64,
      instances: Array.from({ length: 24 }, (_, i) => ({
        uid: syntheticSopUid(i),
        number: i + 1,
        frames: 1,
        ticket: `synthetic-${i}`,
      })),
    },
  ],
};

export const setup = async (page: Page) => {
  const headers = fs.readFileSync('netlify.toml', 'utf8');
  const shellPolicy = headers.match(/for = "\/\*"[\s\S]*?Content-Security-Policy = "([^"]+)"/)?.[1];
  const workerPolicy = headers.match(
    /for = "\/assets\/decodeImageFrameWorker-\*\.js"[\s\S]*?Content-Security-Policy = "([^"]+)"/
  )?.[1];
  if (!shellPolicy || !workerPolicy) throw new Error('Missing production CSP');
  await page.route('**/?date=*', async route => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': shellPolicy },
    });
  });
  await installPreviewFirebaseRuntime(page);
  const base = buildCanonicalE2ERecord(DATE) as Record<string, unknown>;
  const beds = base.beds as Record<string, Record<string, unknown>>;
  const record = buildCanonicalE2ERecord(DATE, {
    beds: {
      ...beds,
      R1: {
        ...beds.R1,
        patientName: 'PACIENTE SINTÉTICO',
        rut: '11.111.111-1',
        documentType: 'RUT',
        identityStatus: 'official',
        admissionDate: '2026-10-13',
      },
    },
  });
  await bootstrapSeededRecord(page, { date: DATE, record: record as Record<string, unknown> });
  await page.addInitScript(() =>
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true })
  );
  await page.route('**/mmradSearchSantiago*', route =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ rut: '11111111-1', examenes: [exam] }),
    })
  );
  await page.route('**/mmradDicomSantiago', route => {
    const body = route.request().postDataJSON();
    if (body.action === 'metadata')
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(study) });
    const index = Number(String(body.ticket).split('-')[1]);
    return route.fulfill({
      contentType: 'application/dicom',
      body: Buffer.from(
        syntheticDicom(
          index,
          24,
          SYNTHETIC_PATIENT_ID,
          index === 12 ? new Uint8Array(Buffer.from(syntheticJpeg2000Base64, 'base64')) : undefined
        )
      ),
    });
  });
  // Exercise the production worker's restricted CSP, including real WASM decoding.
  await page.route('**/assets/decodeImageFrameWorker-*.js', async route => {
    const response = await fetchDicomWorker(route);
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'content-security-policy': workerPolicy,
      },
    });
  });
  await page.goto(`/?date=${DATE}`);
  await expect(
    page.locator('[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]')
  ).toHaveValue('PACIENTE SINTÉTICO', { timeout: 25000 });
};

export const openSalvador = async (page: Page, manual = false) => {
  await page.getByTestId('clinical-library-quick-action').click({ timeout: 20000 });
  const drawer = page.getByTestId('clinical-library-drawer');
  await drawer
    .getByTestId('library-document-informe-traslado-hospital-salvador')
    .getByRole('button', { name: /^Completar/ })
    .click();
  const editor = drawer.getByTestId('library-tool-clinical-form');
  if (manual) {
    await editor.getByLabel('RUT', { exact: true }).fill('11.111.111-1');
    await editor.getByLabel('Nombre y apellidos').fill('PACIENTE MANUAL SINTÉTICO');
    return editor;
  }
  const source = editor.getByLabel('Origen de los datos');
  const key = await source
    .locator('option')
    .filter({ hasText: 'PACIENTE SINTÉTICO' })
    .getAttribute('value');
  await source.selectOption(key!);
  return editor;
};

/** Seeks each frame of the preview and waits until that exact frame is presented. */
export const sampleVideoFrames = (video: Locator, count: number, fps: number) =>
  video.evaluate(
    async (node, { count, fps }) => {
      const movie = node as HTMLVideoElement;
      const canvas = document.createElement('canvas');
      canvas.width = movie.videoWidth;
      canvas.height = movie.videoHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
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
            if (Math.round(metadata.mediaTime * fps) === index) resolve();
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
          movie.currentTime = index / fps + 0.05;
          await Promise.race([Promise.all([seeked, presented]), deadline]);
        } finally {
          window.clearTimeout(timer);
          movie.cancelVideoFrameCallback(callbackId);
        }
      };
      const frames: Array<{ center: number; width: number; height: number; coloured: number }> = [];
      // Start elsewhere so sampling frame zero also waits for a new presentation.
      await seekToFrame(count - 1);
      for (let i = 0; i < count; i++) {
        await seekToFrame(i);
        ctx.drawImage(movie, 0, 0);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let [left, top, right, bottom] = [canvas.width, canvas.height, -1, -1];
        // The bright extent skips a margin that holds the burned labels and edge letters.
        for (let y = 40; y < canvas.height - 40; y++)
          for (let x = 40; x < canvas.width - 40; x++)
            if (data[(y * canvas.width + x) * 4] > 40) {
              left = Math.min(left, x);
              right = Math.max(right, x);
              top = Math.min(top, y);
              bottom = Math.max(bottom, y);
            }
        const middle =
          (Math.floor(canvas.height / 2) * canvas.width + Math.floor(canvas.width / 2)) * 4;
        // Grayscale CT with white labels: strongly coloured pixels can only be overlays.
        let coloured = 0;
        for (let i = 0; i < data.length; i += 4)
          if (
            Math.max(data[i], data[i + 1], data[i + 2]) -
              Math.min(data[i], data[i + 1], data[i + 2]) >
            80
          )
            coloured++;
        frames.push({
          center: data[middle],
          width: right - left + 1,
          height: bottom - top + 1,
          coloured,
        });
      }
      return frames;
    },
    { count, fps }
  );

/** Movie, track and media headers carry zero as creation and modification time. */
export const expectNoMp4Dates = (bytes: Buffer) => {
  for (const type of ['mvhd', 'tkhd', 'mdhd']) {
    const at = bytes.indexOf(type);
    expect(at, type).toBeGreaterThan(0);
    const width = bytes[at + 4] === 1 ? 8 : 4;
    expect([...bytes.subarray(at + 8, at + 8 + width * 2)], type).toEqual(
      new Array(width * 2).fill(0)
    );
  }
};

/** Downloads the reviewed preview; checks identifiers and dates, and reads its track. */
export const downloadReviewedMp4 = async (page: Page, viewer: Locator, filename: string) => {
  const downloading = page.waitForEvent('download');
  await viewer.getByRole('link', { name: 'Descargar MP4', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(filename);
  const bytes = fs.readFileSync((await download.path())!);
  await test.info().attach(filename, { body: bytes, contentType: 'video/mp4' });
  expect(bytes.includes(Buffer.from(SYNTHETIC_PATIENT_ID))).toBe(false);
  expect(bytes.includes(Buffer.from(SYNTHETIC_STUDY_UID))).toBe(false);
  expectNoMp4Dates(bytes);
  const input = new Input({ source: new BufferSource(bytes), formats: [MP4] });
  try {
    const track = await input.getPrimaryVideoTrack();
    return {
      codec: track?.codec,
      packets: (await track!.computePacketStats()).packetCount,
      duration: await input.computeDuration(),
      audio: (await input.getAudioTracks()).length,
    };
  } finally {
    input.dispose();
  }
};

export const nativePdfTest = test.extend({ channel: 'chromium' });

export const openStable3DVideo = async (page: Page) => {
  await setup(page);
  const editor = await openSalvador(page);
  await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
  await openLocalViewer(page);
  const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
  await expect(viewer.getByRole('button', { name: '3D', exact: true })).toBeEnabled({
    timeout: 60000,
  });
  await viewer.getByRole('button', { name: '3D', exact: true }).click();
  await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
    timeout: 60000,
  });
  const volume = viewer.locator('.dicom-canvas canvas').first();
  await expect
    .poll(() =>
      volume.evaluate(canvas => {
        const image = canvas as HTMLCanvasElement;
        const bounds = image.getBoundingClientRect();
        return (
          Math.abs(image.width - bounds.width * devicePixelRatio) <= 1 &&
          Math.abs(image.height - bounds.height * devicePixelRatio) <= 1
        );
      })
    )
    .toBe(true);
  const hash = () =>
    volume.evaluate(node => {
      const copy = document.createElement('canvas');
      copy.width = 64;
      copy.height = 64;
      const ctx = copy.getContext('2d')!;
      ctx.drawImage(node as HTMLCanvasElement, 0, 0, 64, 64);
      const data = ctx.getImageData(0, 0, 64, 64).data;
      let value = 2166136261;
      for (let i = 0; i < data.length; i++) value = Math.imul(value ^ data[i], 16777619);
      return value;
    });
  // Two animation frames give any pending Cornerstone render time to reach the canvas.
  const settled = async () => {
    let previous: number | undefined;
    for (let attempt = 0; attempt < 20; attempt++) {
      await page.evaluate(
        () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      );
      const value = await hash();
      if (value === previous) return value;
      previous = value;
    }
    throw new Error('The synthetic 3D view did not settle');
  };
  const initial = await settled();
  const initialCenter = await volume.evaluate(node => {
    const canvas = node as HTMLCanvasElement;
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const ctx = copy.getContext('2d')!;
    ctx.drawImage(canvas, 0, 0);
    return ctx.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1)
      .data[0];
  });
  await viewer.getByLabel('Video MP4', { exact: true }).click();
  return { viewer, hash, initial, initialCenter };
};

export const calibration = (calibrated: boolean) => ({
  slope: '2',
  intercept: '-1024',
  unit: calibrated ? 'HU' : 'US',
  pixelValue: 533,
});
// Uniform synthetic CT: 533 × 2 − 1024 = 42 HU wherever the mapping is validated.
export const routeUniformCt = (page: Page, calibrated: boolean) =>
  page.route('**/mmradDicomSantiago', async route => {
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
          calibration(calibrated)
        )
      ),
    });
  });

export const recordCameras = (page: Page) =>
  page.evaluate(() => {
    // Newest last, so a reopened series or a new comparison wins over older viewports.
    const cameras: Array<{ viewportId: string; parallelScale: number }> = [];
    Object.assign(window, { syntheticStackCameras: cameras, syntheticToolClicks: 0 });
    document.addEventListener(
      'CORNERSTONE_CAMERA_MODIFIED',
      event => {
        const detail = (event as CustomEvent).detail;
        cameras.push({
          viewportId: detail.viewportId,
          parallelScale: detail.camera.parallelScale,
        });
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

export const openViewer = async (page: Page) => {
  const editor = await openSalvador(page);
  await editor.getByRole('button', { name: 'Imágenes MMRAD' }).click();
  await openLocalViewer(page);
  const viewer = page.getByRole('dialog', { name: /Visor DICOM/ });
  await expect(viewer.getByRole('button', { name: 'PNG', exact: true })).toBeEnabled({
    timeout: 60000,
  });
  // A stack fits its image without a camera event; a reset reports the fitted camera.
  await viewer.getByRole('button', { name: 'Restablecer vista', exact: true }).click();
  return viewer;
};

/** Physical offsets (mm right, mm up) from a pane's centre, through its own camera. */
export const paneTools = (page: Page, viewer: ReturnType<Page['getByRole']>) => {
  const panes = viewer.locator('.dicom-canvas');
  const at = async (pane: number, [right, up]: [number, number]) => {
    const box = (await panes.nth(pane).boundingBox())!;
    const prefix = ['-original-', 'compare-', '-mpr-'][(await panes.count()) - 1];
    const scale = await page.evaluate(
      ([prefix, suffix]) =>
        (
          window as unknown as {
            syntheticStackCameras: Array<{ viewportId: string; parallelScale: number }>;
          }
        ).syntheticStackCameras
          .slice()
          .reverse()
          .find(camera => camera.viewportId.includes(prefix) && camera.viewportId.endsWith(suffix))
          ?.parallelScale ?? NaN,
      [prefix, `-${pane}`] as const
    );
    const mmPerPixel = (2 * scale) / box.height;
    return {
      x: Math.round(box.x + box.width / 2 + right / mmPerPixel),
      y: Math.round(box.y + box.height / 2 - up / mmPerPixel),
    };
  };
  const drag = async (pane: number, from: [number, number], to: [number, number]) => {
    const [a, b] = [await at(pane, from), await at(pane, to)];
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    return [a, b] as const;
  };
  const click = async (pane: number, offset: [number, number]) => {
    const clicks = () =>
      page.evaluate(
        () => (window as unknown as { syntheticToolClicks: number }).syntheticToolClicks
      );
    const before = await clicks();
    const point = await at(pane, offset);
    await page.mouse.click(point.x, point.y);
    await expect.poll(clicks).toBe(before + 1);
    return point;
  };
  // Solid lines only: Cornerstone links each label to its drawing with a dashed line,
  // and MPR's reference lines use the plane colours.
  const drawn = (pane: number) =>
    panes.nth(pane).evaluate(element => {
      const svg = element.querySelector('svg.svg-layer');
      const origin = svg?.getBoundingClientRect();
      const lines = [...(svg?.querySelectorAll('line') ?? [])].filter(
        line =>
          !line.getAttribute('stroke-dasharray') &&
          !['#fb7185', '#4ade80', '#60a5fa'].includes(line.getAttribute('stroke') ?? '')
      );
      const value = (name: string) => Number(lines[0].getAttribute(name));
      return {
        lines: lines.length,
        start: lines[0] && { x: origin!.left + value('x1'), y: origin!.top + value('y1') },
        end: lines[0] && { x: origin!.left + value('x2'), y: origin!.top + value('y2') },
        text: svg?.textContent ?? '',
        mm: Number(svg?.textContent?.match(/(\d+(?:\.\d+)?) mm/)?.[1]),
      };
    });
  const expectLength = async (pane: number, millimetres: number) =>
    // Cornerstone throttles the label, so it can show an intermediate length for 100 ms.
    expect.poll(async () => Math.abs((await drawn(pane)).mm - millimetres)).toBeLessThan(0.3);
  return { panes, at, drag, click, drawn, expectLength };
};
