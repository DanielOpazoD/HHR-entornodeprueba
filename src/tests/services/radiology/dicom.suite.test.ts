import {
  SYNTHETIC_SERIES_UID,
  SYNTHETIC_STUDY_UID,
  syntheticDicom,
  syntheticSopUid,
} from '../../fixtures/syntheticDicom';
import type { DicomSeries, DicomStudy } from '@/domain/radiology/dicomTypes';
import { planDicomVolume } from '@/features/radiology/domain/dicomGeometry';
import type { SliceGeometry } from '@/features/radiology/domain/dicomGeometry';
import type { DicomComparison } from '@/features/radiology/services/dicomComparison';
import {
  comparisonPlane,
  comparisonReferenceLine,
  nearestComparisonSlice,
} from '@/features/radiology/services/dicomComparisonGeometry';
import { createDicomComparisonOwner } from '@/features/radiology/services/dicomComparisonOwner';
import { validateDicomInstanceIdentity } from '@/features/radiology/services/dicomInstanceIdentity';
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
import { parseDicom } from 'dicom-parser';
import { describe, expect, it, vi } from 'vitest';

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
