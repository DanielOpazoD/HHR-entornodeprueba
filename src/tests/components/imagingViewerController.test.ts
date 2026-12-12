import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildImagingViewerDocumentModel,
  fitFontSizePx,
} from '@/features/census/components/imaging-request/imagingViewerController';
import type { PatientData } from '@/types/domain/patient';

const mockPatient = {
  patientName: 'Juan Perez Soto',
  rut: '11.111.111-1',
  birthDate: '1990-01-01',
  pathology: 'Apendicitis',
} as PatientData;

describe('imagingViewerController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-15T12:00:00.000Z'));
  });

  it('builds the solicitud overlay model', () => {
    const model = buildImagingViewerDocumentModel('solicitud', mockPatient, 'Dr. House');

    expect(model.imageSrc).toBe('/docs/solicitud-imagen.webp');
    expect(model.aspectRatio).toBe('612 / 936');
    expect(model.overlays.some(overlay => overlay.text === 'Juan Perez Soto')).toBe(true);
    expect(model.overlays.some(overlay => overlay.text === 'Apendicitis')).toBe(true);
    expect(model.overlays.some(overlay => overlay.text === 'Dr. House')).toBe(true);
  });

  it('uses each preprinted date slot without duplicating separators', () => {
    const patient = { ...mockPatient, birthDate: '1985-08-27' };
    const parts = (doc: 'solicitud' | 'encuesta' | 'consentimiento') =>
      buildImagingViewerDocumentModel(doc, patient, '').overlays;
    for (const doc of ['solicitud', 'consentimiento'] as const) {
      expect(
        parts(doc)
          .filter(({ field }) => ['dia', 'mes', 'anio'].includes(field))
          .map(({ text }) => text)
      ).toEqual(['15', '04', '2026']);
    }
    expect(parts('solicitud').find(({ field }) => field === 'fechaNacimiento')?.text).toBe(
      '27-08-1985'
    );
    const birth = parts('encuesta').filter(({ field }) => field.endsWith('Nacimiento'));
    expect(birth.map(({ text }) => text)).toEqual(['27', '08', '1985']);
    expect(new Set(birth.map(({ top }) => top)).size).toBe(1);
    expect(new Set(birth.map(({ left }) => left)).size).toBe(3);
  });

  it('leaves all birth date slots blank when the birth date is absent', () => {
    const { overlays } = buildImagingViewerDocumentModel(
      'encuesta',
      { ...mockPatient, birthDate: undefined },
      ''
    );
    expect(
      overlays.filter(({ field }) => field.endsWith('Nacimiento')).map(({ text }) => text)
    ).toEqual(['', '', '']);
  });

  it('builds consent and encuesta variants with their own assets', () => {
    const consentimiento = buildImagingViewerDocumentModel(
      'consentimiento',
      mockPatient,
      'Dra. Grey'
    );
    const encuesta = buildImagingViewerDocumentModel('encuesta', mockPatient, 'Dra. Grey');

    expect(consentimiento.imageSrc).toBe('/docs/consentimiento.png');
    expect(consentimiento.aspectRatio).toBe('595.25 / 842');
    expect(encuesta.imageSrc).toBe('/docs/encuesta-contraste.webp');
    expect(encuesta.aspectRatio).toBe('612 / 792');
  });

  it.each(['solicitud', 'encuesta', 'consentimiento'] as const)(
    'shows the %s name on one line with the first three given names',
    selectedDoc => {
      const model = buildImagingViewerDocumentModel(
        selectedDoc,
        {
          ...mockPatient,
          patientName: 'Ana María de los Ángeles Valentina Rosa Elena de la Fuente Pakarati',
          firstName: 'Ana María de los Ángeles Valentina Rosa Elena',
          lastName: 'de la Fuente',
          secondLastName: 'Pakarati',
        },
        ''
      );
      const nameOverlays = model.overlays.filter(overlay => /Ana|Hotu|Pakarati/.test(overlay.text));

      expect(nameOverlays.map(overlay => overlay.text)).toEqual([
        'Ana María de los Ángeles de la Fuente Pakarati',
      ]);
    }
  );

  it.each(['solicitud', 'encuesta', 'consentimiento'] as const)(
    'bounds the %s name to its field so it ends before the next field on its line',
    selectedDoc => {
      const legacyPatient = {
        ...mockPatient,
        patientName: 'Ana María Josefa Valentina Del Sagrado Corazón de la Fuente',
      };
      const { overlays } = buildImagingViewerDocumentModel(selectedDoc, legacyPatient, '');
      const percent = (value: string) => Number.parseFloat(value);
      const name = overlays.find(overlay => overlay.text === legacyPatient.patientName);

      expect(name?.maxWidth).toBeDefined();
      const nameEnd = percent(name!.left) + percent(name!.maxWidth!);
      const nextOnLine = overlays.filter(
        overlay =>
          overlay !== name &&
          overlay.top === name!.top &&
          percent(overlay.left) > percent(name!.left)
      );
      for (const overlay of nextOnLine) {
        expect(nameEnd).toBeLessThanOrEqual(percent(overlay.left));
      }
      expect(nameEnd).toBeLessThanOrEqual(100);
    }
  );

  it('shrinks the font only when the text is wider than its field', () => {
    expect(fitFontSizePx(14, 300, 200)).toBe(14);
    expect(fitFontSizePx(14, 300, 300)).toBe(14);
    expect(fitFontSizePx(14, 300, 600)).toBe(7);
    expect(fitFontSizePx(14, 250, 300)).toBe(11.6);
  });
});
