import type { DicomSeries, DicomStudy } from '@/domain/radiology/dicomTypes';
import { planDicomVolume } from '@/features/radiology/domain/dicomGeometry';
import type { SliceGeometry } from '@/features/radiology/domain/dicomGeometry';
import {
  defaultMprSettings,
  isObliqueNormal,
  slabCoverage,
  validateMprSettings,
} from '@/features/radiology/domain/dicomReconstruction';
import { resampleDicomVolume } from '@/features/radiology/domain/dicomResampling';
import type { DicomComparison } from '@/features/radiology/services/dicomComparison';
import {
  comparisonPlane,
  comparisonReferenceLine,
  nearestComparisonSlice,
} from '@/features/radiology/services/dicomComparisonGeometry';
import { createDicomComparisonOwner } from '@/features/radiology/services/dicomComparisonOwner';
import { createDicomDownloadQueue } from '@/features/radiology/services/dicomDownloadQueue';
import { validateDicomInstanceIdentity } from '@/features/radiology/services/dicomInstanceIdentity';
import { DicomTransferError } from '@/features/radiology/services/dicomLoadState';
import {
  dicomMeasurementPlace,
  dicomMeasurementsText,
} from '@/features/radiology/services/dicomMeasurementReport';
import { createDicomMeasurementStore } from '@/features/radiology/services/dicomMeasurementStore';
import type { DicomMeasurement } from '@/features/radiology/services/dicomMeasurementStore';
import {
  dicomCalibrationLabel,
  dicomDecimal,
  dicomDensity,
  dicomMeasurementLines,
  dicomMeasurementSummary,
  parseDicomUnit,
  readDicomMeasurement,
} from '@/features/radiology/services/dicomMeasurementText';
import { clearMp4CreationTimes } from '@/features/radiology/services/dicomMp4';
import {
  adjustTransfer,
  defaultVolumePresentation,
  normalizeVolumePresentation,
} from '@/features/radiology/services/dicomPresentation';
import {
  hasDicomHuCalibration,
  huProbeText,
  huRoiText,
  supportsDicomResampling,
} from '@/features/radiology/services/dicomQuantitative';
import { createDicomReviewCache } from '@/features/radiology/services/dicomReviewCache';
import {
  SYNTHETIC_PATIENT_ID,
  SYNTHETIC_SERIES_UID,
  SYNTHETIC_STUDY_UID,
  syntheticDicom,
  syntheticSopUid,
} from '@/tests/fixtures/syntheticDicom';
import type { Types } from '@cornerstonejs/core';
import { parseDicom } from 'dicom-parser';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('dicomComparisonGeometry', () => {
  const axial = (z: number, patch: Partial<SliceGeometry> = {}): SliceGeometry => ({
    imageId: `synthetic-${z}`,
    position: [0, 0, z],
    orientation: [1, 0, 0, 0, 1, 0],
    spacing: [1, 1],
    frame: 'synthetic-frame',
    rows: 64,
    columns: 64,
    ...patch,
  });

  describe('patient-space comparison', () => {
    it('maps different and reversed sampling to the closest physical slice, not index', () => {
      expect(nearestComparisonSlice(axial(4), [axial(9), axial(6), axial(3), axial(0)])).toBe(2);
      expect(nearestComparisonSlice(axial(6), [axial(0), axial(6), axial(12)])).toBe(1);
      expect(nearestComparisonSlice(axial(-1), [axial(0), axial(6)])).toBeNull();
      expect(nearestComparisonSlice(axial(7), [axial(0), axial(6)])).toBeNull();
    });

    it.each([
      { frame: '' },
      { frame: 'other' },
      { position: [NaN, 0, 0] },
      { orientation: [1, 0, 0, 0, 0, 1] },
      { orientation: [2, 0, 0, 0, 1, 0] },
      { spacing: [0, 1] },
      { rows: -1 },
      { position: [1000, 0, 0] },
    ])('rejects invalid, foreign or uncovered geometry %j', patch => {
      expect(nearestComparisonSlice(axial(0), [axial(0, patch)])).toBeNull();
    });

    it('accepts heterogeneous matrices covering the same anatomy', () => {
      expect(
        nearestComparisonSlice(axial(2), [
          axial(0, { rows: 32, columns: 32, spacing: [2, 2] }),
          axial(3, { rows: 32, columns: 32, spacing: [2, 2] }),
        ])
      ).toBe(1);
    });

    it('rejects a localizer mixed into the target series', () => {
      expect(
        nearestComparisonSlice(axial(1), [
          axial(0),
          axial(1, { orientation: [1, 0, 0, 0, 0, 1] }),
          axial(2),
        ])
      ).toBeNull();
    });

    it('validates source orientation and empty targets', () => {
      expect(comparisonPlane(axial(1, { orientation: [] }))).toBeNull();
      expect(nearestComparisonSlice(axial(1), [])).toBeNull();
    });

    it('draws an exact plane intersection and rejects parallel or foreign frames', () => {
      const coronal = axial(0, { position: [0, 10, 0], orientation: [1, 0, 0, 0, 0, 1] });
      const line = comparisonReferenceLine(axial(20), coronal)!;
      expect(line).toHaveLength(2);
      line.forEach(point => {
        expect(point[1]).toBe(10);
        expect(point[2]).toBe(20);
      });
      expect(line.map(point => point[0]).sort((a, b) => a - b)).toEqual([0, 63]);
      expect(comparisonReferenceLine(axial(80), coronal)).toBeNull();
      expect(comparisonReferenceLine(axial(2), axial(3))).toBeNull();
      expect(comparisonReferenceLine(axial(20), { ...coronal, frame: 'other' })).toBeNull();
    });
  });
});

describe('dicomComparisonOwner', () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(yes => {
      resolve = yes;
    });
    return { promise, resolve };
  };
  const session = (dispose = vi.fn().mockResolvedValue(undefined)) =>
    ({ dispose }) as unknown as DicomComparison;

  it('aborts and drains an in-flight setup before the original view can resume', async () => {
    const owner = createDicomComparisonOwner(),
      setup = deferred<DicomComparison>();
    let signal!: AbortSignal;
    const opening = owner.open(async value => {
      signal = value;
      return setup.promise;
    });
    void opening.catch(() => undefined);
    await vi.waitFor(() => expect(signal).toBeDefined());
    let restored = false;
    const closing = owner.close().then(() => {
      restored = true;
    });
    expect(signal.aborted).toBe(true);
    await Promise.resolve();
    expect(restored).toBe(false);
    const built = session();
    setup.resolve(built);
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    await closing;
    expect(built.dispose).toHaveBeenCalledTimes(1);
    expect(restored).toBe(true);
  });

  it('waits for old resources to drain before starting the replacement', async () => {
    const owner = createDicomComparisonOwner(),
      draining = deferred<void>();
    await owner.open(async () => session(vi.fn(() => draining.promise)));
    const build = vi.fn(async () => session());
    const replacing = owner.open(build);
    await Promise.resolve();
    expect(build).not.toHaveBeenCalled();
    draining.resolve();
    await replacing;
    expect(build).toHaveBeenCalledTimes(1);
    await owner.close();
  });

  it('does not create a view if closed before setup starts and can recover after a rejection', async () => {
    const owner = createDicomComparisonOwner(),
      build = vi.fn(async () => session());
    const opening = owner.open(build);
    void opening.catch(() => undefined);
    await owner.close();
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
    expect(build).not.toHaveBeenCalled();
    await expect(
      owner.open(async () => {
        throw new Error('synthetic');
      })
    ).rejects.toThrow('synthetic');
    const next = session();
    await expect(owner.open(async () => next)).resolves.toBe(next);
    await owner.close();
    expect(next.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('dicomGeometry', () => {
  const volumeImageOrder = (images: SliceGeometry[]): string[] =>
    planDicomVolume(images).slices.map(slice => slice.imageId);

  const slices = (): SliceGeometry[] =>
    Array.from({ length: 4 }, (_, i) => ({
      imageId: `synthetic-${i}`,
      position: [0, 0, i * 2],
      orientation: [1, 0, 0, 0, 1, 0],
      spacing: [1, 1],
      frame: 'synthetic-frame',
      rows: 64,
      columns: 64,
    }));

  describe('DICOM volume geometry', () => {
    it('orders actual patient-space positions rather than trusting instance numbers', () => {
      const images = slices().reverse();
      expect(volumeImageOrder(images)).toEqual([
        'synthetic-0',
        'synthetic-1',
        'synthetic-2',
        'synthetic-3',
      ]);
      const oblique = slices().map((slice, i) => ({
        ...slice,
        orientation: [0, 1, 0, 0, 0, 1],
        position: [i * 2, 0, 0],
      }));
      expect(volumeImageOrder(oblique.reverse())).toEqual([
        'synthetic-0',
        'synthetic-1',
        'synthetic-2',
        'synthetic-3',
      ]);
    });

    it.each([
      'duplicate',
      'missing',
      'tilt',
      'orientation',
      'frame',
      'spacing',
      'dimensions',
      'nan',
    ] as const)(
      'rejects %s geometry instead of displaying a misleading reconstruction',
      failure => {
        const images = slices();
        if (failure === 'duplicate') images[1].position = [0, 0, 0];
        if (failure === 'missing') images[3].position = [0, 0, 8];
        if (failure === 'tilt') images[1].position = [1, 0, 2];
        if (failure === 'orientation') images[1].orientation = [0, 1, 0, 1, 0, 0];
        if (failure === 'frame') images[1].frame = 'other-frame';
        if (failure === 'spacing') images[1].spacing = [2, 2];
        if (failure === 'dimensions') images[1].rows = 128;
        if (failure === 'nan') images[1].position = [0, 0, NaN];
        expect(() => volumeImageOrder(images)).toThrow();
      }
    );

    it.each([
      ['frame', 'distintos marcos de referencia'],
      ['dimensions', 'campos físicos diferentes'],
      ['position', 'posiciones de corte incompletas o no válidas'],
      ['orientation', 'orientaciones de corte diferentes o no válidas'],
      ['spacing', 'campos físicos diferentes'],
    ] as const)(
      'explains the %s incompatibility without exposing DICOM values',
      (failure, message) => {
        const images = slices();
        if (failure === 'frame') images[1].frame = 'different-synthetic-reference';
        if (failure === 'dimensions') images[1].rows = 128;
        if (failure === 'position') images[1].position = [0, 0, NaN];
        if (failure === 'orientation') images[1].orientation = [0, 1, 0, 1, 0, 0];
        if (failure === 'spacing') images[1].spacing = [2, 2];
        expect(() => volumeImageOrder(images)).toThrow(message);
        expect(() => volumeImageOrder(images)).not.toThrow('different-synthetic-reference');
      }
    );
  });
});

describe('dicomInstanceIdentity', () => {
  const instance = { uid: syntheticSopUid(0), number: 1, frames: 1, ticket: 'synthetic' };
  const series: DicomSeries = {
    uid: SYNTHETIC_SERIES_UID,
    number: 1,
    description: '',
    modality: 'CT',
    rows: 64,
    columns: 64,
    instances: [instance],
  };
  const study: DicomStudy = {
    uid: SYNTHETIC_STUDY_UID,
    patientId: '11.111.111-1',
    date: '20261016',
    series: [series],
  };

  describe('identity from original DICOM files', () => {
    it('accepts the matching original document, regardless of a portal internal ID', () => {
      const data = parseDicom(syntheticDicom(0));
      expect(() => validateDicomInstanceIdentity(data, study, series, instance)).not.toThrow();
    });

    it('expects the MMRAD registration when it differs only in a mistyped check digit', () => {
      const registered = { ...study, registeredPatientId: '111111117' };
      expect(() =>
        validateDicomInstanceIdentity(
          parseDicom(syntheticDicom(0, 24, '11111111-7')),
          registered,
          series,
          instance
        )
      ).not.toThrow();
      expect(() =>
        validateDicomInstanceIdentity(parseDicom(syntheticDicom(0)), registered, series, instance)
      ).toThrow('no corresponde');
    });

    it.each(['patient', 'study', 'series', 'instance', 'missing'] as const)(
      'blocks %s mismatches before decoding or rendering',
      field => {
        const data = parseDicom(
          syntheticDicom(
            0,
            24,
            field === 'patient' ? '222222222' : field === 'missing' ? '' : '111111111'
          )
        );
        expect(() =>
          validateDicomInstanceIdentity(
            data,
            field === 'study' ? { ...study, uid: '1.2.3' } : study,
            field === 'series' ? { ...series, uid: '1.2.3' } : series,
            field === 'instance' ? { ...instance, uid: '1.2.3' } : instance
          )
        ).toThrow('no corresponde');
      }
    );
  });
});

describe('dicomMeasurementReport', () => {
  const measurement = (patch: Partial<DicomMeasurement>): DicomMeasurement => ({
    id: crypto.randomUUID(),
    kind: 'length',
    seriesUid: 'synthetic-series-3',
    seriesNumber: 3,
    modality: 'CT',
    view: 'original',
    slice: 86,
    points: [],
    annotation: {},
    ...patch,
  });

  it('copies one line per slice in the owner example format', () => {
    const items = [
      measurement({ value: { kind: 'length', length: 12.44, unit: 'mm', calibration: '' } }),
      measurement({
        kind: 'ellipse',
        value: {
          kind: 'ellipse',
          area: 120,
          unit: 'mm',
          calibration: '',
          density: 'hu',
          mean: 35.2,
          stdDev: 7.8,
        },
      }),
      measurement({
        kind: 'angle',
        slice: 40,
        view: 'coronal',
        oblique: true,
        value: { kind: 'angle', angle: 31.26 },
      }),
      measurement({
        kind: 'length',
        seriesUid: 'synthetic-series-5',
        seriesNumber: 5,
        modality: 'DX',
        slice: 0,
        value: { kind: 'length', length: 81.25, unit: 'mm', calibration: 'Proj' },
      }),
    ];
    expect(dicomMeasurementsText(items, 'TC tórax')).toBe(
      [
        'TC tórax, serie 3, corte 87: distancia 12,4 mm; ROI 35 UH (DE 8), área 1,2 cm²',
        'TC tórax, serie 3, MPR coronal oblicuo, corte 41: ángulo 31,3°',
        'TC tórax, serie 5, corte 1: distancia 81,3 mm (en detector)',
      ].join('\n')
    );
  });

  it('carries no patient identifiers and drops a missing exam name', () => {
    const text = dicomMeasurementsText(
      [measurement({ value: { kind: 'length', length: 5, unit: 'px', calibration: '' } })],
      '  '
    );
    expect(text).toBe('serie 3, corte 87: distancia 5 px (sin calibrar)');
    expect(dicomMeasurementPlace(measurement({ view: 'sagittal', slice: 0 }))).toBe(
      'serie 3, MPR sagital, corte 1'
    );
  });

  it('keeps measurements for the viewer only, in drawing order, with context undo', () => {
    const store = createDicomMeasurementStore();
    const seen: number[] = [];
    const stop = store.subscribe(items => seen.push(items.length));
    const first = measurement({ id: 'a' });
    store.upsert(first);
    store.upsert(measurement({ id: 'b', view: 'axial' }));
    store.upsert(measurement({ id: 'c' }));
    // Editing a measurement keeps its place in the list.
    store.upsert({ ...first, slice: 3 });
    expect(store.list().map(item => item.id)).toEqual(['a', 'b', 'c']);
    expect(store.get('a')?.slice).toBe(3);
    store.undo(item => item.view === 'axial');
    expect(store.list().map(item => item.id)).toEqual(['a', 'c']);
    store.undo(item => item.view === 'original');
    expect(store.list().map(item => item.id)).toEqual(['a']);
    store.undo(item => item.view === 'axial');
    expect(store.list().map(item => item.id)).toEqual(['a']);
    store.clear();
    expect(store.list()).toEqual([]);
    stop();
    store.upsert(measurement({ id: 'd' }));
    expect(seen).toEqual([0, 1, 2, 3, 3, 2, 1, 0]);
  });
});

describe('dicomMeasurementText', () => {
  const roi = {
    area: 120,
    areaUnit: 'mm²',
    mean: 35.4,
    stdDev: 8.2,
    min: 20,
    max: 51,
    modalityUnit: 'HU',
  };

  describe('density shown for each image', () => {
    it('shows HU only for CT that passed the HU calibration check', () => {
      expect(dicomDensity({ modality: 'CT', huCalibrated: true, color: false })).toBe('hu');
      expect(dicomDensity({ modality: 'CT', huCalibrated: false, color: false })).toBe('none');
      expect(dicomDensity({ modality: 'MR', huCalibrated: false, color: false })).toBe('pixel');
      expect(dicomDensity({ modality: 'DX', huCalibrated: false, color: false })).toBe('pixel');
      // A colour image or an unknown image has no single density.
      expect(dicomDensity({ modality: 'US', huCalibrated: false, color: true })).toBe('none');
      expect(dicomDensity(undefined)).toBe('none');
    });

    it('never labels HU when Cornerstone itself does not report HU', () => {
      expect(readDicomMeasurement('probe', { value: 42, modalityUnit: '' }, 'hu')).toEqual({
        kind: 'probe',
        density: 'none',
      });
      expect(readDicomMeasurement('ellipse', { ...roi, modalityUnit: 'raw' }, 'hu')?.density).toBe(
        'none'
      );
    });

    it('keeps an uncalibrated CT ROI area but drops its statistics', () => {
      const value = readDicomMeasurement(
        'ellipse',
        roi,
        dicomDensity({
          modality: 'CT',
          huCalibrated: false,
          color: false,
        })
      );
      expect(value).toEqual({
        kind: 'ellipse',
        area: 120,
        unit: 'mm',
        calibration: '',
        density: 'none',
      });
      expect(dicomMeasurementLines('ellipse', value, 'CT')).toEqual([
        'Área: 120.0 mm²',
        'HU no disponible',
      ]);
      expect(dicomMeasurementSummary('ellipse', value, 'CT')).toBe(
        'ROI, área 1,2 cm² (UH no disponible)'
      );
    });

    it('labels RX and MR values as pixel values without a unit', () => {
      const probe = readDicomMeasurement('probe', { value: 412.4, modalityUnit: '' }, 'pixel');
      expect(dicomMeasurementLines('probe', probe, 'MR')).toEqual(['Valor de píxel: 412.4']);
      expect(dicomMeasurementSummary('probe', probe, 'MR')).toBe('valor de píxel 412');
      const area = readDicomMeasurement('rectangle', { ...roi, modalityUnit: '' }, 'pixel');
      expect(dicomMeasurementLines('rectangle', area, 'DX')).toEqual([
        'Área: 120.0 mm²',
        'Valor de píxel: 35.4',
        'DE: 8.2',
        'Mín/Máx: 20 / 51',
      ]);
      expect(dicomMeasurementSummary('rectangle', area, 'DX')).toBe(
        'ROI rectangular valor de píxel 35 (DE 8), área 1,2 cm²'
      );
    });

    it('reports calibrated CT statistics with HU', () => {
      const value = readDicomMeasurement('circle', roi, 'hu');
      expect(dicomMeasurementLines('circle', value, 'CT')).toEqual([
        'Área: 120.0 mm²',
        'Promedio: 35.4 HU',
        'DE: 8.2 HU',
        'Mín/Máx: 20 / 51 HU',
      ]);
      expect(dicomMeasurementSummary('circle', value, 'CT')).toBe(
        'ROI circular 35 UH (DE 8), área 1,2 cm²'
      );
      const probe = readDicomMeasurement('probe', { value: -3.6, modalityUnit: 'HU' }, 'hu');
      expect(dicomMeasurementLines('probe', probe, 'CT')).toEqual(['-3.6 HU']);
      expect(dicomMeasurementSummary('probe', probe, 'CT')).toBe('densidad -4 UH');
    });

    it.each([
      [{ ...roi, area: 0 }],
      [{ ...roi, isEmptyArea: true }],
      [{ ...roi, areaUnit: 'cm US Region' }],
      [{ ...roi, area: Number.NaN }],
    ])('rejects ROIs without a valid area: %o', stats => {
      const value = readDicomMeasurement('ellipse', stats, 'hu');
      expect(value).toEqual({ kind: 'ellipse', invalid: true });
      expect(dicomMeasurementLines('ellipse', value, 'CT')).toEqual(['ROI no válida']);
    });

    it('drops statistics that are not finite or have a negative deviation', () => {
      expect(readDicomMeasurement('ellipse', { ...roi, mean: Number.NaN }, 'hu')?.density).toBe(
        'none'
      );
      expect(readDicomMeasurement('ellipse', { ...roi, stdDev: -1 }, 'hu')?.density).toBe('none');
      // An RGB voxel reads as an array, never as a density.
      expect(readDicomMeasurement('probe', { value: [1, 2, 3], modalityUnit: '' }, 'pixel')).toBe(
        undefined
      );
    });
  });

  describe('distance units and calibration labels', () => {
    it('parses Cornerstone units and keeps its calibration label', () => {
      expect(parseDicomUnit('mm')).toEqual({ unit: 'mm', calibration: '' });
      expect(parseDicomUnit('mm Proj')).toEqual({ unit: 'mm', calibration: 'Proj' });
      expect(parseDicomUnit('mm² ERMF')).toEqual({ unit: 'mm', calibration: 'ERMF' });
      expect(parseDicomUnit('px')).toEqual({ unit: 'px', calibration: '' });
      expect(parseDicomUnit('px²')).toEqual({ unit: 'px', calibration: '' });
      expect(parseDicomUnit('cm US Region')).toBeUndefined();
      expect(parseDicomUnit(undefined)).toBeUndefined();
    });

    it.each([
      ['mm', ''],
      ['mm ERMF', 'en paciente, ERMF'],
      ['mm Calibrated', 'calibrada con referencia'],
      ['mm Proj', 'en detector'],
      ['mm Unknown', 'calibración no declarada'],
      ['px', 'sin calibrar'],
      ['px Unknown', 'sin calibrar'],
    ])('labels %s as «%s»', (unit, label) => {
      expect(dicomCalibrationLabel(parseDicomUnit(unit)!)).toBe(label);
    });

    it('never presents pixels as millimetres', () => {
      const pixels = readDicomMeasurement('length', { length: 85.4, unit: 'px' }, 'none');
      expect(dicomMeasurementLines('length', pixels, 'DX')).toEqual(['85.4 px (sin calibrar)']);
      expect(dicomMeasurementSummary('length', pixels, 'DX')).toBe(
        'distancia 85 px (sin calibrar)'
      );
      const area = readDicomMeasurement(
        'rectangle',
        { ...roi, areaUnit: 'px²', area: 1200 },
        'pixel'
      );
      expect(dicomMeasurementSummary('rectangle', area, 'DX')).toMatch(
        /área 1200 px² \(sin calibrar\)$/
      );
    });

    it('writes distances with their calibration place', () => {
      const detector = readDicomMeasurement('length', { length: 12.44, unit: 'mm Proj' }, 'none');
      expect(dicomMeasurementLines('length', detector, 'DX')).toEqual(['12.4 mm (en detector)']);
      expect(dicomMeasurementSummary('length', detector, 'DX')).toBe(
        'distancia 12,4 mm (en detector)'
      );
      const patient = readDicomMeasurement('length', { length: 9.96, unit: 'mm ERMF' }, 'none');
      expect(dicomMeasurementSummary('length', patient, 'DX')).toBe(
        'distancia 10,0 mm (en paciente, ERMF)'
      );
      expect(
        dicomMeasurementSummary(
          'length',
          readDicomMeasurement('length', { length: 12.44, unit: 'mm' }, 'hu'),
          'CT'
        )
      ).toBe('distancia 12,4 mm');
    });
  });

  it('writes angles and Spanish decimals', () => {
    expect(dicomMeasurementLines('angle', { kind: 'angle', angle: 35.24 }, 'DX')).toEqual([
      '35.2°',
    ]);
    expect(dicomMeasurementSummary('cobb', { kind: 'cobb', angle: 23.46 }, 'DX')).toBe(
      'ángulo de Cobb 23,5°'
    );
    expect(readDicomMeasurement('angle', { angle: 'Incomplete Angle' }, 'none')).toBeUndefined();
    expect(dicomDecimal(-0.04, 1)).toBe('0,0');
    expect(dicomDecimal(1234.56, 1)).toBe('1234,6');
  });
});

describe('dicomMp4Metadata', () => {
  const u32 = (value: number) => [
    value >>> 24,
    (value >>> 16) & 255,
    (value >>> 8) & 255,
    value & 255,
  ];
  const box = (type: string, body: number[]) =>
    u32(8 + body.length).concat(
      [...type].map(char => char.charCodeAt(0)),
      body
    );
  /** Version 1 headers carry 64-bit times; the trailing bytes stand for duration and the rest. */
  const timed = (type: string, version: 0 | 1) =>
    box(type, [version, 0, 0, 0, ...new Array(version ? 16 : 8).fill(7), 1, 2, 3, 4]);
  const file = (version: 0 | 1) =>
    new Uint8Array([
      ...box('ftyp', [105, 115, 111, 109]),
      ...box('moov', [
        ...timed('mvhd', version),
        ...box('trak', [...timed('tkhd', version), ...box('mdia', timed('mdhd', version))]),
      ]),
      ...box('mdat', [9, 9, 9, 9]),
    ]);
  const timesOf = (bytes: Uint8Array, type: string, width: number) => {
    const at = String.fromCharCode(...bytes).indexOf(type) + 8;
    return [...bytes.slice(at, at + width * 2)];
  };

  describe('MP4 creation time', () => {
    it.each([0, 1] as const)('clears version %i movie, track and media times only', version => {
      const bytes = file(version);
      const before = [...bytes];
      clearMp4CreationTimes(bytes.buffer);
      const width = version ? 8 : 4;
      for (const type of ['mvhd', 'tkhd', 'mdhd'])
        expect(timesOf(bytes, type, width), type).toEqual(new Array(width * 2).fill(0));
      const changed = before.flatMap((value, i) => (value === bytes[i] ? [] : [i]));
      expect(changed).toHaveLength(3 * width * 2);
      expect([...bytes.slice(-4)]).toEqual([9, 9, 9, 9]);
    });

    it('fails closed on a truncated box or a file without a movie header', () => {
      const truncated = file(0).slice(0, 30);
      expect(() => clearMp4CreationTimes(truncated.buffer)).toThrow('No se pudo preparar el MP4.');
      const empty = new Uint8Array(box('ftyp', [1, 2, 3, 4]));
      expect(() => clearMp4CreationTimes(empty.buffer)).toThrow('No se pudo preparar el MP4.');
    });
  });
});

describe('dicomPixelMapping', () => {
  describe('DICOM resampling mapping eligibility', () => {
    it('accepts a conventional linear original', () => {
      expect(supportsDicomResampling(parseDicom(syntheticDicom(0)))).toBe(true);
    });

    it('rejects a nested real-world mapping in a one-frame enhanced object', () => {
      const data = parseDicom(
        syntheticDicom(0, 24, SYNTHETIC_PATIENT_ID, undefined, undefined, {
          rows: 32,
          columns: 32,
          spacing: [2, 2],
          position: [0.5, 0.5],
          functionalGroupMapping: true,
        }),
        { untilTag: 'x7fe00010' }
      );
      expect(data.string('x00280008')).toBe('1');
      expect(data.elements.x00409096).toBeUndefined();
      expect(data.elements.x52009229.items?.[0].dataSet?.elements.x00409096).toBeDefined();
      expect(supportsDicomResampling(data)).toBe(false);
    });

    it.each(['x00280120', 'x00280121', 'x00283000', 'x00409096', 'x52009229', 'x52009230'])(
      'rejects unsupported %s even when calibration details are absent',
      tag => {
        const data = parseDicom(syntheticDicom(0));
        data.elements[tag] = { tag, vr: 'SQ', length: 0, dataOffset: 0 };
        expect(supportsDicomResampling(data)).toBe(false);
      }
    );
  });
});

describe('dicomPresentation', () => {
  describe('DICOM volume presentation', () => {
    it('uses modality-specific presets and never labels MR intensities as CT', () => {
      expect(defaultVolumePresentation('MR').preset).toBe('MR-Default');
      const value = normalizeVolumePresentation(
        { ...defaultVolumePresentation('CT'), shift: 500 },
        'MR'
      );
      expect(value.preset).toBe('MR-Default');
      expect(value.shift).toBe(0);
    });

    it('bounds controls and rejects nonfinite presentation values', () => {
      expect(
        normalizeVolumePresentation(
          { ...defaultVolumePresentation('CT'), opacity: NaN, shift: Infinity, clipPercent: 1000 },
          'CT'
        )
      ).toMatchObject({ opacity: 100, shift: 0, clipPercent: 95 });
      expect(
        normalizeVolumePresentation(
          { ...defaultVolumePresentation('CT'), opacity: -5, shift: 5000 },
          'CT'
        )
      ).toMatchObject({ opacity: 5, shift: 1000 });
    });

    it('shifts scalar breakpoints while preserving colors and scaling only opacity', () => {
      expect(adjustTransfer('8 -100 1 0 0 200 0 1 0', 4, 50)).toBe('8 -50 1 0 0 250 0 1 0');
      expect(adjustTransfer('4 -100 0.2 200 0.8', 2, -50, 0.5)).toBe('4 -150 0.1 150 0.4');
    });
  });
});

describe('dicomQuantitative', () => {
  const image = {
    preScale: { scaled: true, scalingParameters: { rescaleSlope: 2, rescaleIntercept: -1024 } },
  } as Types.IImage;
  const data = () =>
    parseDicom(
      syntheticDicom(0, 24, undefined, undefined, undefined, undefined, undefined, {
        slope: '2',
        intercept: '-1024',
      })
    );

  describe('verified HU calibration', () => {
    it('requires decoded pixels to have the exact declared calibration', () => {
      expect(hasDicomHuCalibration(data(), image)).toBe(true);
      expect(
        hasDicomHuCalibration(data(), {
          ...image,
          preScale: { ...image.preScale, enabled: true, scaled: false },
        })
      ).toBe(false);
      expect(
        hasDicomHuCalibration(data(), {
          ...image,
          preScale: { scaled: true, scalingParameters: { rescaleSlope: 1, rescaleIntercept: 0 } },
        } as Types.IImage)
      ).toBe(false);
    });

    it.each([
      ['x00281054', 'US'],
      ['x00281053', ''],
      ['x00281053', '0'],
      ['x00281052', 'NaN'],
      ['x00280030', '0\\1'],
      ['x00280030', ''],
      ['x00080060', 'MR'],
      ['x00080016', '1.2.840.10008.5.1.4.1.1.2.1'],
      ['x00280004', 'RGB'],
      ['x00080008', 'ORIGINAL\\PRIMARY\\LOCALIZER'],
    ])('rejects ambiguous calibration %s=%s', (tag, value) => {
      const original = data();
      const changed = {
        ...original,
        string: (key: string) => (key === tag ? value : original.string(key)),
        uint16: original.uint16.bind(original),
      };
      expect(hasDicomHuCalibration(changed, image)).toBe(false);
    });

    it('permits implicit HU only for conventional original CT', () => {
      const original = data();
      const changed = {
        ...original,
        uint16: original.uint16.bind(original),
        string: (key: string) =>
          key === 'x00281054'
            ? undefined
            : key === 'x00080008'
              ? 'ORIGINAL\\PRIMARY\\AXIAL'
              : original.string(key),
      };
      expect(hasDicomHuCalibration(changed, image)).toBe(true);
      expect(
        hasDicomHuCalibration(
          { ...changed, string: key => (key === 'x00189361' ? 'YES' : changed.string(key)) },
          image
        )
      ).toBe(false);
    });

    it.each(['x00280120', 'x00280121', 'x00283000', 'x00409096', 'x52009229', 'x52009230'])(
      'rejects unsupported mapping or padding %s',
      tag => {
        const original = data();
        original.elements[tag] = {} as never;
        expect(hasDicomHuCalibration(original, image)).toBe(false);
      }
    );
  });

  it('labels only finite calibrated statistics, without fabricating empty or oblique ROIs', () => {
    const stats = { area: 12.5, mean: 42, stdDev: 3, areaUnit: 'mm²', modalityUnit: 'HU' };
    expect(huRoiText({ cachedStats: { test: stats } }, 'test')).toEqual([
      'Área: 12.5 mm²',
      'Promedio: 42.0 HU',
      'DE: 3.0 HU',
    ]);
    for (const invalid of [
      { area: 0 },
      { mean: NaN },
      { stdDev: -1 },
      { areaUnit: 'px²' },
      { isEmptyArea: true },
    ])
      expect(huRoiText({ cachedStats: { test: { ...stats, ...invalid } } }, 'test')).toEqual([
        'ROI no válida',
      ]);
    expect(
      huProbeText({ cachedStats: { test: { value: 42, modalityUnit: 'HU' } } }, 'test')
    ).toEqual(['42.0 HU']);
    expect(
      huProbeText({ cachedStats: { test: { value: NaN, modalityUnit: 'HU' } } }, 'test')
    ).toEqual(['HU no disponible']);
  });
});

describe('dicomReconstruction', () => {
  const plan = planDicomVolume(
    Array.from({ length: 5 }, (_, z) => ({
      imageId: `synthetic-${z}`,
      frame: 'synthetic',
      rows: 8,
      columns: 10,
      position: [10, 20, 30 + z * 3],
      spacing: [2, 0.5],
      orientation: [1, 0, 0, 0, 1, 0],
    }))
  );

  describe('physical reconstruction contract', () => {
    it('uses anisotropic pixel-edge bounds and full millimetres, independent of matrix counts', () => {
      expect(slabCoverage(plan, [12, 24, 36], [0, 0, 1], 10)).toBeCloseTo(10);
      expect(slabCoverage(plan, [12, 24, 30], [0, 0, 1], 10)).toBeCloseTo(6.5);
      expect(slabCoverage(plan, [12, 24, 36], [1, 0, 0], 10)).toBeCloseTo(5);
      expect(slabCoverage(plan, [99, 24, 36], [0, 0, 1], 10)).toBe(0);
    });

    it('respects rotated acquisition axes and oblique ray intersections', () => {
      const rotated = {
        ...plan,
        origin: [10, 20, 30] as [number, number, number],
        direction: [0, 1, 0, 0, 0, 1, 1, 0, 0],
      };
      expect(slabCoverage(rotated, [16, 22, 34], [1, 0, 0], 10)).toBeCloseTo(10);
      const n = [Math.SQRT1_2, 0, Math.SQRT1_2];
      expect(slabCoverage(plan, [12, 24, 36], n, 20)).toBeCloseTo(5 * Math.SQRT2);
    });

    it.each([NaN, Infinity, -1, 0.1, 51])('rejects unsupported thickness %s', thickness => {
      expect(() => validateMprSettings({ ...defaultMprSettings(), thickness })).toThrow();
    });

    it('distinguishes a real oblique plane from rounding of an orthogonal direction', () => {
      expect(isObliqueNormal([0, 0, -1])).toBe(false);
      expect(isObliqueNormal([Math.SQRT1_2, Math.SQRT1_2, 0])).toBe(true);
    });
  });
});

describe('dicomResampling', () => {
  const mixed = (): SliceGeometry[] =>
    [0, 1, 2].map(i => ({
      imageId: `synthetic-${i}`,
      frame: 'synthetic-frame',
      rows: i === 1 ? 2 : 4,
      columns: i === 1 ? 3 : 6,
      spacing: i === 1 ? [2, 2] : [1, 1],
      position: i === 1 ? [0.5, 0.5, i * 2] : [0, 0, i * 2],
      orientation: [1, 0, 0, 0, 1, 0],
    }));
  const signal = () => new AbortController().signal;
  const ramp = (slice: SliceGeometry, preScaled = false) => ({
    pixels: Float32Array.from({ length: slice.rows * slice.columns }, (_, i) => {
      const x = slice.position[0] + (i % slice.columns) * slice.spacing[1];
      const y = slice.position[1] + Math.floor(i / slice.columns) * slice.spacing[0];
      const value = x + 10 * y + 100 * slice.position[2];
      return preScaled ? value * 2 - 1024 : value;
    }),
    slope: 2,
    intercept: -1024,
    preScaled,
  });

  describe('physical DICOM matrix normalization', () => {
    it('uses pixel-edge coverage, finest spacing and ascending patient-space slices', () => {
      const plan = planDicomVolume(mixed().reverse());
      expect(plan.resampled).toBe(true);
      expect(plan.dimensions).toEqual([6, 4, 3]);
      expect(plan.spacing).toEqual([1, 1, 2]);
      expect(plan.origin).toEqual([0, 0, 0]);
      expect(plan.slices.map(s => s.imageId)).toEqual([
        'synthetic-0',
        'synthetic-1',
        'synthetic-2',
      ]);
    });

    it('preserves calibrated intensities and physical alignment without modifying originals', async () => {
      const plan = planDicomVolume(mixed());
      const sources = plan.slices.map((s, i) => ramp(s, i === 1));
      const copies = sources.map(s => s.pixels.slice());
      const result = await resampleDicomVolume(plan, (_, i) => sources[i], signal());
      // Interior of coarse plane: x=2,y=1,z=2, not array-index interpolation.
      expect(result[24 + 6 + 2]).toBe(2 * (2 + 10 + 200) - 1024);
      expect(result[6 + 2]).toBe(2 * (2 + 10) - 1024);
      expect(result[48 + 6 + 2]).toBe(2 * (2 + 10 + 400) - 1024);
      // Edge extends only to its acquired half-pixel footprint; never invents air.
      expect(result[24]).toBe(2 * (0.5 + 5 + 200) - 1024);
      expect(sources.map(s => s.pixels)).toEqual(copies);
    });

    it('supports oblique planes and anisotropic rectangular matrices without swapping axes', () => {
      const slices = mixed().map(s => ({
        ...s,
        orientation: [0, 1, 0, 0, 0, 1],
        position: [s.position[2], s.position[0] * 3, s.position[1] * 2],
        spacing: [s.spacing[0] * 2, s.spacing[1] * 3],
      }));
      const plan = planDicomVolume(slices.reverse());
      expect(plan.dimensions).toEqual([6, 4, 3]);
      expect(plan.spacing).toEqual([3, 2, 2]);
      expect(plan.direction).toEqual([0, 1, 0, 0, 0, 1, 1, 0, 0]);
      expect(plan.origin).toEqual([0, 0, 0]);
    });

    it.each(['coverage', 'offset', 'frame', 'gap', 'duplicate', 'orientation', 'spacing', 'size'])(
      'rejects unsafe %s without silently cropping or dropping images',
      reason => {
        const slices = mixed();
        if (reason === 'coverage') slices[1].columns++;
        if (reason === 'offset') slices[1].position[0] += 1;
        if (reason === 'frame') slices[1].frame = 'other-frame';
        if (reason === 'gap') slices[2].position[2] = 8;
        if (reason === 'duplicate') slices[2].position[2] = 2;
        if (reason === 'orientation') slices[1].orientation = [0, 1, 0, 1, 0, 0];
        if (reason === 'spacing') slices[1].spacing[0] = NaN;
        if (reason === 'size') slices[1].rows = 2.5;
        expect(() => planDicomVolume(slices)).toThrow();
      }
    );

    it('rejects duplicated thin slices even when the old absolute gap tolerance would hide them', () => {
      const slices = mixed();
      slices[1].position[2] = 0;
      slices[2].position[2] = 0.04;
      expect(() => planDicomVolume(slices)).toThrow(/repetidos/);
    });

    it('uses physical coordinates in a non-axis-aligned plane', async () => {
      const q = Math.SQRT1_2;
      const slices = mixed().map(s => ({
        ...s,
        orientation: [q, q, 0, -q, q, 0],
        position: [
          (s.position[0] - s.position[1]) * q,
          (s.position[0] + s.position[1]) * q,
          s.position[2],
        ],
      }));
      const result = await resampleDicomVolume(
        planDicomVolume(slices),
        (_, i) => ramp(mixed()[i]),
        signal()
      );
      expect(result[24 + 6 + 2]).toBeCloseTo(2 * (2 + 10 + 200) - 1024, 4);
    });

    it('rejects tiny angular differences that move large-field edges', () => {
      const slices = mixed().map(s => ({ ...s, rows: s.rows * 256, columns: s.columns * 256 }));
      const angle = 0.00009;
      slices[1].orientation = [
        Math.cos(angle),
        Math.sin(angle),
        0,
        -Math.sin(angle),
        Math.cos(angle),
        0,
      ];
      expect(() => planDicomVolume(slices)).toThrow(/orientaciones/);
    });

    it('rejects submillimeter field shifts that span high-resolution pixels', () => {
      const slices = mixed().map(s => ({
        ...s,
        spacing: s.spacing.map(v => v * 0.05),
        position: s.position.map((v, i) => (i < 2 ? v * 0.05 : v)),
      }));
      slices[1].position[0] += 0.09;
      expect(() => planDicomVolume(slices)).toThrow(/campos físicos/);
    });

    it('checks acquired footprints independently before edge replication', async () => {
      const plan = planDicomVolume(mixed());
      plan.origin[0] -= 0.6;
      await expect(resampleDicomVolume(plan, s => ramp(s), signal())).rejects.toThrow(
        /excede el campo adquirido/
      );
    });

    it('rejects excessive output allocation before reading pixels', () => {
      const slices = mixed().map(s => ({ ...s, rows: s.rows * 2048, columns: s.columns * 2048 }));
      expect(() => planDicomVolume(slices)).toThrow(/memoria/);
    });

    it('rejects missing or non-finite decoded samples and invalid scaling', async () => {
      const plan = planDicomVolume(mixed());
      for (const failure of ['length', 'nan', 'slope', 'overflow']) {
        const source = ramp(plan.slices[0]);
        if (failure === 'length') source.pixels = new Float32Array(1);
        if (failure === 'nan') source.pixels[0] = NaN;
        if (failure === 'slope') source.slope = 0;
        if (failure === 'overflow') source.intercept = 1e100;
        await expect(resampleDicomVolume(plan, () => source, signal())).rejects.toThrow();
      }
    });

    it('cancels before reading pixels and between chunks', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        resampleDicomVolume(
          planDicomVolume(mixed()),
          () => {
            throw new Error('must not read pixels');
          },
          controller.signal
        )
      ).rejects.toMatchObject({ name: 'AbortError' });
      const during = new AbortController();
      const plan = planDicomVolume(mixed());
      await expect(
        resampleDicomVolume(
          plan,
          s => {
            during.abort();
            return ramp(s);
          },
          during.signal
        )
      ).rejects.toMatchObject({ name: 'AbortError' });
    });
  });
});

describe('dicomRetryBoundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the retry scheduled when the clock crosses its deadline during the queue pump', async () => {
    vi.useFakeTimers({ now: 1000 });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const download = vi
      .fn()
      .mockRejectedValueOnce(new DicomTransferError(true, 0))
      .mockResolvedValue(new Uint8Array([1]));
    const controller = new AbortController();
    const queue = createDicomDownloadQueue(
      1,
      controller.signal,
      download,
      async () => 'image',
      vi.fn(),
      vi.fn()
    );
    try {
      const ready = queue.request(0);
      await vi.advanceTimersByTimeAsync(0);
      expect(download).toHaveBeenCalledTimes(1);
      expect(queue.snapshot().retries).toBe(1);
      vi.spyOn(Date, 'now').mockReturnValueOnce(1499).mockReturnValue(1500);
      await vi.advanceTimersByTimeAsync(501);
      expect(download).toHaveBeenCalledTimes(2);
      await expect(ready).resolves.toBe('image');
    } finally {
      controller.abort();
      await queue.settled;
    }
  });
});

describe('dicomReviewCache', () => {
  const study = { uid: 'study-a', patientId: '12.345-6', date: '', series: [] };
  const series = {
    uid: 'series-a',
    number: 1,
    description: '',
    modality: 'CT',
    rows: 1,
    columns: 1,
    instances: [],
  };
  const instance = { uid: 'instance-a', number: 1, frames: 1, ticket: 'old-ticket' };

  describe('patient review original cache', () => {
    it('uses verified identities, not expiring tickets, and separates studies', () => {
      const cache = createDicomReviewCache('123456');
      const value = new Uint8Array([1, 2]);
      cache.put(study, series, instance, value);
      expect(cache.get(study, series, { ...instance, ticket: 'renewed-ticket' })).toBe(value);
      expect(cache.get({ ...study, uid: 'study-b' }, series, instance)).toBeUndefined();
      expect(() => cache.get({ ...study, patientId: 'other' }, series, instance)).toThrow();
    });

    it('evicts least recently used originals for foreground, but background cannot evict', () => {
      const cache = createDicomReviewCache('123456', 4);
      const b = { ...instance, uid: 'b' },
        c = { ...instance, uid: 'c' };
      cache.put(study, series, instance, new Uint8Array(2));
      cache.put(study, series, b, new Uint8Array(2));
      cache.get(study, series, instance);
      cache.put(study, series, c, new Uint8Array(2), false);
      expect(cache.get(study, series, c)).toBeUndefined();
      cache.put(study, series, c, new Uint8Array(2));
      expect(cache.get(study, series, b)).toBeUndefined();
      expect(cache.get(study, series, instance)).toBeDefined();
      expect(cache.remaining()).toBe(0);
    });

    it('releases all originals and rejects late access when the patient review closes', () => {
      const cache = createDicomReviewCache('123456', 4);
      cache.put(study, series, instance, new Uint8Array(2));
      cache.dispose();
      expect(cache.active()).toBe(false);
      expect(cache.remaining()).toBe(4);
      expect(() => cache.get(study, series, instance)).toThrow();
      expect(() => cache.put(study, series, instance, new Uint8Array(2))).toThrow();
    });
  });
});
