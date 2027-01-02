import {
  buildMMRADPortalReceiptPrintHtml,
  buildMMRADReportClipboardText,
  parseMMRADReportSections,
} from '@/domain/radiology/mmradReportSupport';
import { dicomStackShowsHu } from '@/features/radiology/services/dicomCursorValue';
import {
  findDicomImage,
  registerDicomImage,
  releaseDicomImage,
} from '@/features/radiology/services/dicomImageRegistry';
import type { DicomImageInfo } from '@/features/radiology/services/dicomImageRegistry';
import {
  describeDicomStackAnnotation,
  dicomStackTextLines,
  dicomStackToolNames,
} from '@/features/radiology/services/dicomStackMeasurement';
import {
  defaultDicomVideoOptions,
  describeDicomVideoLength,
  dicomVideoBitrate,
  fitDicomVideoSize,
  sequenceDicomPositions,
  sliceDicomPositions,
  turntableDicomAngles,
  turntableDicomCamera,
  validateDicomVideoFrames,
} from '@/features/radiology/services/dicomVideoPlan';
import {
  dicomSegmentAngle,
  dicomSliceInterval,
  estimateAbcHalf,
  estimateEllipsoid,
} from '@/features/radiology/services/dicomVolumeEstimates';
import {
  formatMmradStamp,
  mmradStampSortKey,
  parseMmradStamp,
  sortByMmradStampDesc,
} from '@/features/radiology/services/mmradStamp';
import { readDicomBytes } from '@/features/radiology/services/mmradDicomService';
import type { Types as ToolTypes } from '@cornerstonejs/tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('dicomStackMeasurement', () => {
  const image = (imageId: string, patch: Partial<DicomImageInfo>) =>
    registerDicomImage(imageId, {
      seriesUid: 'synthetic-ct',
      seriesNumber: 3,
      index: 86,
      instanceUid: `${imageId}-sop`,
      modality: 'CT',
      huCalibrated: true,
      color: false,
      spacing: {},
      ...patch,
    });
  const stats = {
    area: 120,
    areaUnit: 'mm²',
    mean: 42,
    stdDev: 0,
    min: 42,
    max: 42,
    modalityUnit: 'HU',
  };
  const roi = (imageId: string) =>
    ({
      annotationUID: `roi-${imageId}`,
      metadata: { toolName: dicomStackToolNames.roi, referencedImageId: imageId },
      data: { handles: { points: [] }, cachedStats: { [`imageId:${imageId}`]: stats } },
    }) as unknown as ToolTypes.Annotation;

  afterEach(() => {
    ['dicomfile:801', 'dicomfile:802', 'dicomfile:803', 'dicomfile:804'].forEach(releaseDicomImage);
  });

  describe('HU in Original and Comparar, image by image', () => {
    it('labels HU only on the validated CT image, never on its uncalibrated neighbour', () => {
      image('dicomfile:801', {});
      image('dicomfile:802', { huCalibrated: false, index: 87 });
      image('dicomfile:803', { modality: 'MR', huCalibrated: false });
      const lines = dicomStackTextLines('ellipse');
      expect(
        lines({ cachedStats: { 'imageId:dicomfile:801': stats } }, 'imageId:dicomfile:801')
      ).toContain('Promedio: 42.0 HU');
      expect(
        lines({ cachedStats: { 'imageId:dicomfile:802': stats } }, 'imageId:dicomfile:802')
      ).toEqual(['Área: 120.0 mm²', 'HU no disponible']);
      expect(
        lines({ cachedStats: { 'imageId:dicomfile:803': stats } }, 'imageId:dicomfile:803').join()
      ).not.toContain('HU');
      // An image this session never verified has no density at all.
      expect(
        lines({ cachedStats: { 'imageId:dicomfile:999': stats } }, 'imageId:dicomfile:999')
      ).toEqual(['Área: 120.0 mm²', 'Valor no disponible']);

      expect(describeDicomStackAnnotation(roi('dicomfile:801'), ['synthetic-ct'])).toMatchObject({
        view: 'original',
        slice: 86,
        seriesNumber: 3,
        value: { density: 'hu', mean: 42 },
      });
      expect(describeDicomStackAnnotation(roi('dicomfile:802'), ['synthetic-ct'])?.value).toEqual({
        kind: 'ellipse',
        area: 120,
        unit: 'mm',
        calibration: '',
        density: 'none',
      });
      // A drawing on a series these panels do not show is not theirs.
      expect(describeDicomStackAnnotation(roi('dicomfile:801'), ['other-series'])).toBeUndefined();
    });

    it('shows the HU under the cursor only on a validated CT image', () => {
      image('dicomfile:801', {});
      image('dicomfile:802', { huCalibrated: false });
      expect(dicomStackShowsHu({ getCurrentImageId: () => 'dicomfile:801' })).toBe(true);
      expect(dicomStackShowsHu({ getCurrentImageId: () => 'dicomfile:802' })).toBe(false);
      expect(dicomStackShowsHu({ getCurrentImageId: () => 'dicomfile:999' })).toBe(false);
    });
  });

  it('finds the newest load of a reopened instance and forgets released images', () => {
    image('dicomfile:803', { instanceUid: 'shared-sop' });
    image('dicomfile:804', { instanceUid: 'shared-sop' });
    expect(findDicomImage('synthetic-ct', 'shared-sop')).toBe('dicomfile:804');
    releaseDicomImage('dicomfile:804');
    expect(findDicomImage('synthetic-ct', 'shared-sop')).toBe('dicomfile:803');
    expect(findDicomImage('other-series', 'shared-sop')).toBeUndefined();
  });
});

describe('dicomVideoPlan', () => {
  describe('video frame sequences', () => {
    it('defaults to an anonymous 720p loop', () => {
      expect(defaultDicomVideoOptions()).toEqual({
        sequence: 'loop',
        resolution: '720p',
        fps: 20,
        anonymous: true,
      });
    });
    it('plays an inclusive slice range once, or back and forth without repeating the turns', () => {
      const forward = sliceDicomPositions(2, 5, 10);
      expect(forward).toEqual([2, 3, 4, 5]);
      expect(sequenceDicomPositions(forward, 'loop')).toEqual([2, 3, 4, 5]);
      expect(sequenceDicomPositions(forward, 'pingpong')).toEqual([2, 3, 4, 5, 4, 3]);
      expect(sequenceDicomPositions([7, 8], 'pingpong')).toEqual([7, 8]);
      expect(sequenceDicomPositions([7], 'pingpong')).toEqual([7]);
      expect(sliceDicomPositions(0, 0, 1)).toEqual([0]);
    });
    it.each([
      [-1, 3, 10],
      [4, 3, 10],
      [0, 10, 10],
      [0.5, 3, 10],
      [0, 3, 0],
    ])('rejects the slice range %s–%s of %s', (start, end, total) => {
      expect(() => sliceDicomPositions(start, end, total)).toThrow('intervalo');
    });
    it('turns 360° in equal steps without repeating the start, or rocks around the view', () => {
      expect(turntableDicomAngles(4, 360)).toEqual([0, 90, 180, 270]);
      expect(turntableDicomAngles(5, 90)).toEqual([-45, -22.5, 0, 22.5, 45]);
      const rocking = sequenceDicomPositions(turntableDicomAngles(48, 360), 'pingpong');
      expect(rocking).toHaveLength(94);
      expect(rocking.at(-1)).toBe(7.5);
      expect(() => turntableDicomAngles(3, 360)).toThrow('cuadros');
      expect(() => turntableDicomAngles(361, 360)).toThrow('cuadros');
      expect(() => turntableDicomAngles(12, 30)).toThrow('giro');
    });
    it('counts frames, bounds them and describes the length', () => {
      expect(validateDicomVideoFrames([1, 2, 3], 5)).toBe(3);
      expect(() => validateDicomVideoFrames([1], 12)).toThrow('velocidad');
      expect(() => validateDicomVideoFrames([], 10)).toThrow('cuadros');
      expect(() => validateDicomVideoFrames([Number.NaN], 10)).toThrow('cuadros');
      expect(() => validateDicomVideoFrames(new Array(2049).fill(0), 10)).toThrow('2048');
      expect(describeDicomVideoLength(6, 5)).toBe('6 cuadros · 1,2 s');
      expect(describeDicomVideoLength(1, 10)).toBe('1 cuadro · 0,1 s');
    });
  });

  describe('video size and level', () => {
    it('keeps even dimensions inside the box, turned for portrait views, never upscaled', () => {
      expect(fitDicomVideoSize(2000, 1200, '720p')).toEqual({ width: 1200, height: 720 });
      expect(fitDicomVideoSize(2000, 1200, '1080p')).toEqual({ width: 1800, height: 1080 });
      expect(fitDicomVideoSize(1000, 1400, '720p')).toEqual({ width: 720, height: 1008 });
      expect(fitDicomVideoSize(901, 601, '1080p')).toEqual({ width: 900, height: 600 });
      expect(fitDicomVideoSize(1, 1, '720p')).toEqual({ width: 2, height: 2 });
      expect(() => fitDicomVideoSize(0, 10, '720p')).toThrow('Imagen');
      for (const [width, height, resolution, macroblocks] of [
        [4000, 2250, '720p', 3600],
        [4000, 2250, '1080p', 8160],
      ] as const) {
        const size = fitDicomVideoSize(width, height, resolution);
        // H.264 level 3.1 allows 3600 macroblocks per frame and level 4 allows 8192.
        expect(Math.ceil(size.width / 16) * Math.ceil(size.height / 16)).toBe(macroblocks);
      }
    });
    it('grows the bitrate with area from 4 to 8 Mbps', () => {
      expect(dicomVideoBitrate(640, 480)).toBe(4_000_000);
      expect(dicomVideoBitrate(1280, 720)).toBe(4_000_000);
      expect(dicomVideoBitrate(1920, 1080)).toBe(8_000_000);
    });
  });

  describe('turntable camera', () => {
    const camera = {
      focalPoint: [10, 20, 30],
      position: [10, 20, 130],
      viewUp: [0, 1, 0],
      viewPlaneNormal: [0, 0, 1],
    };
    const close = (actual: number[], expected: number[]) =>
      actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 9));
    it('orbits the focal point about the screen and patient axes, keeping distance and up', () => {
      const vertical = turntableDicomCamera(camera, 'vertical', 90);
      close(vertical.position, [110, 20, 30]);
      close(vertical.viewUp, [0, 1, 0]);
      expect(vertical.focalPoint).toEqual([10, 20, 30]);
      const horizontal = turntableDicomCamera(camera, 'horizontal', 90);
      close(horizontal.position, [10, -80, 30]);
      close(horizontal.viewUp, [0, 0, 1]);
      const craniocaudal = turntableDicomCamera(camera, 'craniocaudal', 90);
      close(craniocaudal.position, [10, 20, 130]);
      close(craniocaudal.viewUp, [-1, 0, 0]);
    });
    it('starts from the saved camera each time, so a full turn returns the original view', () => {
      close(turntableDicomCamera(camera, 'vertical', 360).position, camera.position);
      close(turntableDicomCamera(camera, 'horizontal', -45).viewUp, [
        0,
        Math.SQRT1_2,
        -Math.SQRT1_2,
      ]);
      expect(() => turntableDicomCamera({ ...camera, viewUp: [0, 0, 0] }, 'vertical', 10)).toThrow(
        'giro'
      );
    });
  });
});

describe('dicomVolumeEstimates', () => {
  describe('ABC/2', () => {
    it('multiplies the diameters by the haemorrhage extent and halves it', () => {
      // 5 cm × 4 cm × (10 slices × 5 mm) / 2 = 50 mL.
      expect(estimateAbcHalf({ a: 50, b: 40, slices: 10, thickness: 5 })).toEqual({
        c: 50,
        cubicMm: 50_000,
        ml: 50,
      });
      expect(estimateAbcHalf({ a: 24, b: 20, slices: 5, thickness: 2 })?.ml).toBeCloseTo(2.4);
    });

    it.each([
      { a: 0, b: 40, slices: 10, thickness: 5 },
      { a: 50, b: -1, slices: 10, thickness: 5 },
      { a: 50, b: 40, slices: 0, thickness: 5 },
      { a: 50, b: 40, slices: 2.5, thickness: 5 },
      { a: 50, b: 40, slices: 10, thickness: Number.NaN },
    ])('gives no estimate for incomplete input %o', input => {
      expect(estimateAbcHalf(input)).toBeUndefined();
    });
  });

  describe('ellipsoid', () => {
    it('is π/6 times the three diameters', () => {
      const result = estimateEllipsoid({ a: 30, b: 20, c: 10 });
      expect(result?.cubicMm).toBeCloseTo((Math.PI / 6) * 6000);
      expect(result?.ml).toBeCloseTo(3.1416, 3);
      // A sphere of 20 mm diameter: 4/3·π·10³ mm³.
      expect(estimateEllipsoid({ a: 20, b: 20, c: 20 })?.cubicMm).toBeCloseTo(
        (4 / 3) * Math.PI * 1000
      );
      expect(estimateEllipsoid({ a: 20, b: 0, c: 20 })).toBeUndefined();
    });
  });

  describe('inputs from the geometry', () => {
    const slice = (z: number, orientation = [1, 0, 0, 0, 1, 0]) => ({
      imageId: `synthetic-${z}`,
      position: [0, 0, z],
      orientation,
      spacing: [1, 1],
      frame: 'synthetic-frame',
      rows: 64,
      columns: 64,
    });

    it('measures the slice interval along the normal, in any acquisition order', () => {
      expect(dicomSliceInterval([4, 0, 2, 6].map(z => slice(z)))).toBeCloseTo(2);
      // Coronal slices advance along Y.
      expect(
        dicomSliceInterval(
          [0, 3, 6].map(y => ({ ...slice(0, [1, 0, 0, 0, 0, -1]), position: [0, y, 0] }))
        )
      ).toBeCloseTo(3);
    });

    it('asks the clinician when the interval is uneven, repeated or missing', () => {
      expect(dicomSliceInterval([0, 2, 5].map(z => slice(z)))).toBeUndefined();
      expect(dicomSliceInterval([0, 0, 2].map(z => slice(z)))).toBeUndefined();
      expect(dicomSliceInterval([slice(0), undefined, slice(4)])).toBeUndefined();
      expect(dicomSliceInterval([slice(0)])).toBeUndefined();
      expect(dicomSliceInterval([{ ...slice(0), orientation: [] }, slice(2)])).toBeUndefined();
    });

    it('reports how perpendicular two diameters are', () => {
      const a = [
        [0, 0, 0],
        [10, 0, 0],
      ];
      expect(
        dicomSegmentAngle(a, [
          [0, 0, 0],
          [0, 5, 0],
        ])
      ).toBeCloseTo(90);
      expect(
        dicomSegmentAngle(a, [
          [0, 0, 0],
          [5, 5, 0],
        ])
      ).toBeCloseTo(45);
      expect(
        dicomSegmentAngle(a, [
          [0, 0, 0],
          [-5, 0, 0],
        ])
      ).toBeCloseTo(0);
      expect(
        dicomSegmentAngle(a, [
          [1, 1, 1],
          [1, 1, 1],
        ])
      ).toBeUndefined();
    });
  });
});

describe('mmradReportSupport', () => {
  describe('mmradReportSupport', () => {
    const reportHtml = `
    <html>
      <body>
        <h1>TOMOGRAFÍA SIMPLE DE TÓRAX</h1>
        <p><strong>TECNICA:</strong></p>
        <p>Se realiza tomografía computada simple de tórax.</p>
        <p><strong>ANTECEDENTES CLINICOS:</strong></p>
        <p>dolor en torax</p>
        <p><strong>HALLAZGOS:</strong></p>
        <p>Parénquima pulmonar sin consolidaciones.</p>
        <p><strong>IMPRESION:</strong></p>
        <p>Cardiomegalia.</p>
      </body>
    </html>
  `;

    it('parses CT report sections from html', () => {
      const parsed = parseMMRADReportSections(reportHtml);

      expect(parsed).toEqual({
        title: 'TOMOGRAFÍA SIMPLE DE TÓRAX',
        technique: 'Se realiza tomografía computada simple de tórax.',
        antecedentesClinicos: 'dolor en torax',
        findings: 'Parénquima pulmonar sin consolidaciones.',
        impression: 'Cardiomegalia.',
      });
    });

    it('builds clipboard text with findings and impression only', () => {
      const text = buildMMRADReportClipboardText({
        examName: 'TC TORAX',
        examDate: '12/04/2026 11:47',
        title: 'TOMOGRAFÍA SIMPLE DE TÓRAX',
        findings: 'Hallazgo A\nHallazgo B',
        impression: 'Impresión B\nImpresión C',
      });

      expect(text).toBe(
        'TAC de Tórax (12-04-2026).\n\nHallazgos: Hallazgo A Hallazgo B\n\nImpresión: Impresión B Impresión C'
      );
    });

    it('normalizes multiline sections into continuous paragraphs while preserving the study heading', () => {
      const text = buildMMRADReportClipboardText({
        examName: 'TC TORAX',
        examDate: '09/04/2026 13:05',
        title: 'TOMOGRAFÍA SIMPLE DE TÓRAX',
        findings: 'Parénquima pulmonar.\nTráquea central.',
        impression: 'Cardiomegalia.\nAteromatosis.',
      });

      expect(text).toBe(
        'TAC de Tórax (09-04-2026).\n\nHallazgos: Parénquima pulmonar. Tráquea central.\n\nImpresión: Cardiomegalia. Ateromatosis.'
      );
    });

    it('stops parsing impression before signature and embedded print script', () => {
      const parsed = parseMMRADReportSections(`
      <html>
        <body>
          <h1>TOMOGRAFÍA SIMPLE DE TÓRAX</h1>
          <p><strong>HALLAZGOS:</strong></p>
          <p>Parénquima pulmonar sin consolidaciones.</p>
          <p><strong>IMPRESION:</strong></p>
          <p>Cardiomegalia.</p>
          <p>Saluda Atentamente</p>
          <p>DR. OMAR DUQUE</p>
          <p>09-04-2026 13:05</p>
          <p>Imprimir</p>
          <p>save pdf</p>
          <p>var testDivElement = document.getElementById('content2');</p>
          <p>function savePDF() {</p>
        </body>
      </html>
    `);

      expect(parsed?.findings).toBe('Parénquima pulmonar sin consolidaciones.');
      expect(parsed?.impression).toBe('Cardiomegalia.');
    });

    it('builds portal receipt print html without inline script or inline click handlers', () => {
      const html = buildMMRADPortalReceiptPrintHtml(`
      <button onclick="window.print()">Imprimir</button>
      <script>window.print()</script>
      <table><tr><td>Datos del paciente</td></tr></table>
    `);

      expect(html).toContain('Datos del paciente');
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/onclick=/i);
      expect(html).not.toContain('mmrad-print-toolbar');
    });

    it('decodes Spanish HTML entities and accented section labels on 2026 RIS HTML5 reports', () => {
      const parsed = parseMMRADReportSections(`
      <html>
        <body>
          <div>Hospital Hanga Roa</div>
          <div>TOMOGRAF&Iacute;A COMPUTADA DE COLUMNA LUMBAR</div>
          <div>TÉCNICA:</div>
          <div>Adquisici&oacute;n multicorte e im&aacute;genes &oacute;seas.</div>
          <div>HALLAZGOS:</div>
          <div>Canal raqu&iacute;deo dentro de l&iacute;mites normales.</div>
          <div>CONCLUSIÓN:</div>
          <div>Rectificaci&oacute;n leve.</div>
        </body>
      </html>
    `);

      expect(parsed).toEqual({
        title: 'TOMOGRAFÍA COMPUTADA DE COLUMNA LUMBAR',
        technique: 'Adquisición multicorte e imágenes óseas.',
        antecedentesClinicos: null,
        findings: 'Canal raquídeo dentro de límites normales.',
        impression: 'Rectificación leve.',
      });
    });

    it('removes the native MMRAD print button from the portal receipt preview', () => {
      const html = buildMMRADPortalReceiptPrintHtml(`
      <div style="background:#333;text-align:center">
        <button type="button">Imprimir</button>
      </div>
      <table><tr><td>Clave Portal Imagenologia</td><td>9DJRTL51</td></tr></table>
    `);

      expect(html).toContain('Clave Portal Imagenologia');
      expect(html).toContain('9DJRTL51');
      expect(html).not.toMatch(/<button\b/i);
    });

    it('strips unquoted event handlers, active containers and javascript URIs while adding a CSP meta', () => {
      const html = buildMMRADPortalReceiptPrintHtml(`
      <img src=x onerror=alert(1) />
      <svg onload="alert(2)"><script>alert(3)</script></svg>
      <iframe src="https://evil.example"></iframe>
      <a href="javascript:alert(4)">Enlace</a>
      <table><tr><td>Folio seguro</td></tr></table>
    `);

      expect(html).toContain('Folio seguro');
      expect(html).toContain('http-equiv="Content-Security-Policy"');
      expect(html).not.toMatch(/onerror/i);
      expect(html).not.toMatch(/onload/i);
      expect(html).not.toMatch(/<svg/i);
      expect(html).not.toMatch(/<iframe/i);
      expect(html).not.toMatch(/javascript:/i);
    });
  });
});

describe('mmradStamp', () => {
  describe('mmradStamp', () => {
    it('reads day, month, year and the optional time, with slashes, dots or dashes', () => {
      expect(parseMmradStamp('10/04/2026 09:00')).toEqual({
        day: '10',
        month: '04',
        year: '2026',
        hours: '09',
        minutes: '00',
      });
      expect(parseMmradStamp('01.11.2026')).toEqual({
        day: '01',
        month: '11',
        year: '2026',
        hours: null,
        minutes: null,
      });
      expect(parseMmradStamp('24-10-2026 11:30')).toMatchObject({ day: '24', month: '10' });
      expect(parseMmradStamp('')).toBeNull();
      expect(parseMmradStamp('sin fecha')).toBeNull();
    });

    it('orders newest first by the stamp itself, so a time never hides the day and month', () => {
      const exams = [
        { nombre: 'a', fecha_examen: '10/04/2026 09:00' },
        { nombre: 'b', fecha_examen: '01/03/2026 18:00' },
        { nombre: 'c', fecha_examen: '12/04/2026 07:00' },
        { nombre: 'd', fecha_examen: '12/04/2026' },
        { nombre: 'e', fecha_examen: '' },
      ];
      expect(sortByMmradStampDesc(exams).map(exam => exam.nombre)).toEqual([
        'c',
        'd',
        'a',
        'b',
        'e',
      ]);
      expect(exams[0].nombre).toBe('a');
      expect(mmradStampSortKey('12/04/2026')).toBe('2026-04-12 00:00');
    });

    it('writes the stamp as the app writes dates', () => {
      expect(formatMmradStamp('02/11/2026 09:40')).toBe('02-11-2026 09:40');
      expect(formatMmradStamp('24.10.2026')).toBe('24-10-2026');
      expect(formatMmradStamp('pendiente')).toBe('pendiente');
    });
  });
});

describe('readDicomBytes', () => {
  describe('bounded speculative DICOM read', () => {
    it('cancels before reading an advertised oversized body', async () => {
      const cancel = vi.fn();
      const response = new Response(new ReadableStream({ cancel }), {
        headers: { 'Content-Length': '10' },
      });
      await expect(readDicomBytes(response, new AbortController().signal, 4)).rejects.toThrow(
        'precarga'
      );
      expect(cancel).toHaveBeenCalledOnce();
    });
    it('cancels as soon as chunks exceed the budget even with a misleading length', async () => {
      const cancel = vi.fn();
      const response = new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(3));
            c.enqueue(new Uint8Array(3));
          },
          cancel,
        }),
        { headers: { 'Content-Length': '1' } }
      );
      await expect(readDicomBytes(response, new AbortController().signal, 4)).rejects.toThrow(
        'precarga'
      );
      expect(cancel).toHaveBeenCalledOnce();
    });
    it('assembles a bounded response without a length header', async () => {
      const response = new Response(new Uint8Array([1, 2, 3]));
      expect(await readDicomBytes(response, new AbortController().signal, 3)).toEqual(
        new Uint8Array([1, 2, 3])
      );
    });
  });
});
