import '~/eloisa-extension/clinico/clinical-antecedents-fields.js';
import { uniqueClinicalAntecedentEntries } from '@/features/census/components/patient-row/ClinicalPanelAntecedents';
import { formatClinicalAntecedentDate } from '@/features/census/components/patient-row/clinicalAntecedentDate';
import type { ClinicalAntecedentEntry } from '@/features/rayen-import/bridge/clinicalActionsBridge';
import { decodeClinicalAntecedentDetail } from '@/features/rayen-import/bridge/clinicalAntecedentDetail';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  isCmaBedLabel,
  isCmaLocation,
  mapRayenBed,
} from '@/features/rayen-import/mapping/bedMapping';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { assertAdmissionDatePersistencePolicy } from '@/services/repositories/dailyRecordAdmissionDateWritePolicy';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it } from 'vitest';

describe('bedMapping', () => {
  describe('isCmaBedLabel', () => {
    it.each(['CMA R1', 'CMA-R2', 'CMAR3', 'CMA R4', 'CMA NEO1', 'CMA Neo 2', 'CMAN1'])(
      'recognizes the exact CMA-prefixed Eloísa bed %s',
      label => {
        expect(isCmaBedLabel(label)).toBe(true);
      }
    );

    it.each(['R1', 'R4', 'NEO1', 'Neo2', 'Recuperación 1', 'CMA R5', 'CMA NEO3'])(
      'does not confuse the ordinary/invalid bed %s with CMA',
      label => {
        expect(isCmaBedLabel(label)).toBe(false);
      }
    );
  });

  describe('isCmaLocation', () => {
    it('recognizes a stored CMA location (virtual service or "CMA R#/NEO#" bed token)', () => {
      expect(isCmaLocation('Área quirúrgica indiferenciada / CMA R1 / CMA R1')).toBe(true);
      expect(isCmaLocation('Área quirúrgica indiferenciada / CMA NEO2 / CMANEO2')).toBe(true);
    });

    it('is false for the real médico-quirúrgica service and plain physical beds', () => {
      expect(isCmaLocation('Área Médico Quirúrgica Indiferenciada / Habitación 1 / H1C1')).toBe(
        false
      );
      expect(isCmaLocation('Recuperación 2 / R2')).toBe(false);
      expect(isCmaLocation('Área Médico Quirúrgica Indiferenciada / Recuperación 1 / R1')).toBe(
        false
      );
      expect(isCmaLocation('')).toBe(false);
      expect(isCmaLocation(undefined)).toBe(false);
    });
  });

  describe('mapRayenBed', () => {
    it('maps general beds from room + bed short names (H{N} + C{n})', () => {
      expect(mapRayenBed({ room: 'H1', bed: 'C2' })).toEqual({
        bedId: 'H1C2',
        isCma: false,
        isClinicalCrib: false,
        matchedBy: 'general',
      });
      expect(mapRayenBed({ room: 'H6', bed: 'C1' }).bedId).toBe('H6C1');
    });

    it('maps general beds from the "Habitacion N" long form', () => {
      expect(mapRayenBed({ room: 'Habitacion 3', bed: 'C2' }).bedId).toBe('H3C2');
    });

    it('maps recovery beds (Recuperacion / R{k}) to UTI R1–R4', () => {
      expect(mapRayenBed({ room: 'Recuperacion 1', bed: 'R1' })).toEqual({
        bedId: 'R1',
        isCma: false,
        isClinicalCrib: false,
        matchedBy: 'recovery',
      });
      expect(mapRayenBed({ bed: 'R4' }).bedId).toBe('R4');
    });

    it('maps neonatology beds (Neo k / NEO{k})', () => {
      expect(mapRayenBed({ room: 'Neo 2', bed: 'Neo2' })).toEqual({
        bedId: 'NEO2',
        isCma: false,
        isClinicalCrib: false,
        matchedBy: 'neo',
      });
    });

    it.each([
      [{ room: 'B1UEA', bed: 'B1UEA' }, 'BOX1'],
      [{ room: 'BOX 2 UEA', bed: 'BOX 2 UEA' }, 'BOX2'],
      [{ room: 'B3UEA', bed: 'B3UEA' }, 'BOX3'],
      [{ room: 'BOX 3 UEA', bed: 'BOX 3 UEA' }, 'BOX3'],
      [{ bed: 'BOX1' }, 'BOX1'],
    ])('maps occupied Urgencias boxes without treating them as CMA', (location, bedId) => {
      expect(mapRayenBed(location)).toEqual({
        bedId,
        isCma: false,
        isClinicalCrib: false,
        matchedBy: 'urgency-box',
      });
    });

    it('maps CMA beds to separate census assignments and flags isCma', () => {
      expect(mapRayenBed({ room: 'CMA R1', bed: 'CMAR1' })).toEqual({
        bedId: 'CMA_R1',
        isCma: true,
        isClinicalCrib: false,
        matchedBy: 'recovery',
      });
      expect(mapRayenBed({ bed: 'CMAN1' })).toEqual({
        bedId: 'CMA_NEO1',
        isCma: true,
        isClinicalCrib: false,
        matchedBy: 'neo',
      });
    });

    it('detects CMA from the virtual service name', () => {
      const result = mapRayenBed({
        room: 'CMA R2',
        bed: 'CMAR2',
        service: 'Área quirúrgica indiferenciada',
      });
      expect(result.isCma).toBe(true);
      expect(result.bedId).toBe('CMA_R2');
    });

    it('does NOT flag the real "Área Médico Quirúrgica Indiferenciada" as CMA', () => {
      const result = mapRayenBed({
        room: 'H1',
        bed: 'C2',
        service: 'Área Médico Quirúrgica Indiferenciada',
      });
      expect(result.isCma).toBe(false);
      expect(result.bedId).toBe('H1C2');
    });

    it('detects CMA from the accented service name alone, without a CMA-prefixed bed', () => {
      // Real flow: a CMA patient occupies a physical bed (no "CMA" prefix on room/bed);
      // only the virtual service name marks the discharge as CMA. This regressed silently
      // when normalize() dropped the accents in "quirúrgica" (QUIRÚRGICA → QUIRRGICA).
      const result = mapRayenBed({
        room: 'R2',
        service: 'Área quirúrgica indiferenciada',
      });
      expect(result.isCma).toBe(true);
      expect(result.bedId).toBe('CMA_R2');
    });

    it('matches accented room long-forms (Habitación / Recuperación)', () => {
      expect(mapRayenBed({ room: 'Habitación 3', bed: 'C2' }).bedId).toBe('H3C2');
      expect(mapRayenBed({ room: 'Recuperación 4' }).bedId).toBe('R4');
    });

    it('returns null bedId for unmappable locations', () => {
      expect(mapRayenBed({ room: 'X', bed: 'Y' })).toEqual({
        bedId: null,
        isCma: false,
        isClinicalCrib: false,
        matchedBy: 'none',
      });
    });

    it.each([
      ['CH4C1', 'H4C1'],
      ['CH5C2', 'H5C2'],
      ['CH6C1', 'H6C1'],
      ['C-R1', 'R1'],
      ['C-R4', 'R4'],
      ['CNEO1', 'NEO1'],
      ['CNeo2', 'NEO2'],
    ])('maps attached crib %s to parent bed %s', (cribLabel, parentBedId) => {
      expect(mapRayenBed({ bed: cribLabel, clinicalCribParentBedId: parentBedId })).toEqual({
        bedId: parentBedId,
        isCma: false,
        isClinicalCrib: true,
        matchedBy: 'clinical-crib',
      });
    });

    it('prefers the parent verified by Gestión de Camas and rejects non-installed cribs', () => {
      expect(mapRayenBed({ bed: 'unknown', clinicalCribParentBedId: 'H5C1' })).toMatchObject({
        bedId: 'H5C1',
        isClinicalCrib: true,
      });
      expect(mapRayenBed({ bed: 'CH3C1' }).bedId).toBeNull();
    });

    it('does not infer a clinical crib from an unverified snapshot label', () => {
      expect(mapRayenBed({ bed: 'CH5C1' })).toMatchObject({
        bedId: null,
        isClinicalCrib: false,
      });
    });
  });
});

describe('bedTurnoverAdmissionPolicy', () => {
  describe('reviewed bed turnover preserves each episode admission', () => {
    it('reconciles, applies and validates two occupied beds exchanging patients', () => {
      const reference = new Date('2026-10-21T18:00:00Z');
      const moving: RayenEncounter = {
        encounterId: 'episode-moving',
        run: '123456785',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Sintético',
        birthDate: '1980-01-01',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'Recuperacion 2',
        bed: 'R2',
        admissionDatetime: '2026-10-07T16:17:00-05:00',
        diagnosis: 'Diagnóstico sintético',
      };
      const other: RayenEncounter = {
        ...moving,
        encounterId: 'episode-other',
        run: '111111111',
        firstFamilyName: 'Diferente',
        room: 'H4',
        bed: 'C2',
        admissionDatetime: '2026-10-17T19:38:00-05:00',
      };
      const movedPatient = rayenToPatientData(moving, reference).patient;
      const otherPatient = rayenToPatientData(other, reference).patient;
      const current = DataFactory.createMockDailyRecord('2026-10-21', {
        beds: {
          H4C2: { ...movedPatient, bedId: 'H4C2', location: 'H4C2', handoffNote: 'Conservar' },
          R2: { ...otherPatient, bedId: 'R2', location: 'R2', firstSeenDate: '2026-10-17' },
        },
      });
      const diff = reconcileCensus(
        current,
        {
          capturedAt: reference.toISOString(),
          facilityId: 1342,
          isComplete: true,
          encounters: [moving, other],
        },
        { reference }
      );
      expect(diff.summary.moves).toBe(2);
      const applied = applyCensusImportDiff(current, diff, {
        now: reference,
        idFactory: () => 'synthetic-movement',
        syncRunId: 'synthetic-run',
      });
      expect(applied.skipped).toEqual([]);
      expect(applied.record.beds.R2).toMatchObject({
        clinicalEpisodeId: 'episode-moving',
        admissionDate: '2026-10-07',
        admissionTime: '16:17',
        handoffNote: 'Conservar',
      });
      expect(applied.record.beds.H4C2).toMatchObject({
        clinicalEpisodeId: 'episode-other',
        admissionDate: '2026-10-17',
        admissionTime: '19:38',
        firstSeenDate: '2026-10-17',
      });
      expect(() =>
        assertAdmissionDatePersistencePolicy(current.date, applied.record, current)
      ).not.toThrow();
    });
  });
});

describe('clinicalAntecedentsParsing', () => {
  const { project } = (
    globalThis as unknown as {
      HhrClinicalAntecedentsFields: { project: (value: unknown) => Record<string, unknown> };
    }
  ).HhrClinicalAntecedentsFields;

  describe('formatClinicalAntecedentDate', () => {
    it.each([
      ['20260926 15:53', '26-09-2026 15:53'],
      ['2026-09-26T15:53:20', '26-09-2026 15:53'],
      ['20260926', '26-09-2026'],
      ['2024-02-29', '29-02-2024'],
    ])('muestra %s como %s sin cambiar la hora local de origen', (raw, expected) => {
      expect(formatClinicalAntecedentDate(raw)).toBe(expected);
    });

    it.each(['20260230 15:53', '20260926 25:53', 'sin fecha', ''])(
      'conserva valores no interpretables: %s',
      raw => {
        expect(formatClinicalAntecedentDate(raw)).toBe(raw);
      }
    );
  });

  describe('antecedent detail bridge validation', () => {
    const detail = {
      reason: 'Motivo',
      history: 'Evolución',
      professional: 'Profesional',
      attachments: [],
      careType: 'outpatient',
      patientName: 'Paciente sintético',
      diagnoses: [],
      indications: [],
      physicalExams: [],
      prescriptions: [],
    };

    it('excluye campos desconocidos y URLs firmadas del contrato vigente', () => {
      expect(
        decodeClinicalAntecedentDetail({ ...detail, signedUrl: 'https://example.test?sig=secret' })
      ).toMatchObject({ ...detail, attachments: [] });
      expect(decodeClinicalAntecedentDetail({ ...detail, secret: 'oculto' })).not.toHaveProperty(
        'secret'
      );
    });

    it.each([
      { diagnoses: [null] },
      { indications: {} },
      { careType: 'unknown' },
      { summary: {} },
      { patientName: 7 },
      { physicalExams: [{ name: 'Examen', fields: [{ label: 'PA', value: {} }] }] },
      { prescriptions: [{ id: '123', date: '', status: '', type: '', items: [{}] }] },
      { attachments: [{ id: '123', label: null }] },
    ])('rechaza estructura inválida %j sin renderizar objetos', field => {
      expect(decodeClinicalAntecedentDetail({ ...detail, ...field })).toBeUndefined();
    });

    it('preserva campos nuevos completos con listas vacías válidas', () => {
      expect(
        decodeClinicalAntecedentDetail({
          ...detail,
          careType: 'emergency',
          diagnoses: ['Uno', 'Dos'],
          indications: [],
          physicalExams: [
            { name: 'Examen', fields: [{ label: 'PA', value: '120/80', secret: 'no' }] },
          ],
          prescriptions: [],
        })
      ).toMatchObject({
        careType: 'emergency',
        diagnoses: ['Uno', 'Dos'],
        physicalExams: [{ name: 'Examen', fields: [{ label: 'PA', value: '120/80' }] }],
      });
    });

    it('acepta el resumen secundario como texto y conserva hospitalización', () => {
      expect(
        decodeClinicalAntecedentDetail({
          ...detail,
          careType: 'hospitalization',
          summary: '<texto de la fuente>',
        })
      ).toMatchObject({ careType: 'hospitalization', summary: '<texto de la fuente>' });
    });
  });

  describe('clinical antecedent identity and precedence', () => {
    const entry = (
      source: string,
      id: string,
      diagnosis = 'Synthetic diagnosis'
    ): ClinicalAntecedentEntry => ({
      source,
      id,
      diagnosis,
      date: '20260930 10:00',
      facility: 'Synthetic facility',
      type: 'Consulta',
      windowEnd: '20260930',
    });

    it('keeps the current occurrence and encounter order without changing input objects', () => {
      const current = Object.freeze(entry('Primaria', '8', 'Current diagnosis'));
      const secondary = Object.freeze(entry('Secundaria', '8'));
      const older = Object.freeze(entry('Primaria', '99'));
      const input = Object.freeze([
        current,
        secondary,
        entry('Primaria', '8', 'Older overlap'),
        older,
        entry('Primaria', '99'),
      ]);
      const before = JSON.stringify(input);
      const result = uniqueClinicalAntecedentEntries(input);
      expect(result).toEqual([current, secondary, older]);
      expect(result[0]).toBe(current);
      expect(result[1]).toBe(secondary);
      expect(result[2]).toBe(older);
      expect(JSON.stringify(input)).toBe(before);
    });

    it('does not conflate distinct source/id pairs containing delimiters', () => {
      const first = entry('Primaria:8', '99');
      const second = entry('Primaria', '8:99');
      expect(uniqueClinicalAntecedentEntries([first, second, { ...first }])).toEqual([
        first,
        second,
      ]);
    });

    it('accepts an empty history', () => {
      expect(uniqueClinicalAntecedentEntries([])).toEqual([]);
    });
  });

  describe('selected HCC antecedent fields', () => {
    const recipe = {
      IdReceta: 123,
      FechaGeneracion: '20260929 10:30',
      Estado: 'Registrada',
      TipoReceta: 'General',
      Prescripcion: {
        DetalleHistorialAtencionesRecetaPrescripcion: {
          DescripcionPrescripcion: 'Fármaco de prueba: 1 comprimido cada 24 horas por 30 días.',
        },
      },
    };
    const form = (name = 'Examen Fisico Urgencia', value: string | number = '120/80') => ({
      Nombre: name,
      Categoria: {
        TypeCategoria: {
          Campo: {
            TypeCampo: [
              { Etiqueta: 'Presión arterial', Valor: value },
              { Etiqueta: 'Vacío', Valor: '' },
            ],
          },
          SubCategoria: {
            TypeCategoria: {
              Campo: { TypeCampo: { Etiqueta: 'Observación', Valor: 'Hallazgo sintético' } },
            },
          },
        },
      },
    });

    it('normaliza diagnósticos, indicaciones y recetas singleton sin descartar texto', () => {
      expect(
        project({
          Paciente: { NombreCompleto: 'Paciente de prueba' },
          DiagnosticosAtencion: {
            DetalleHistorialAtencionesDiagnosticoAtencion: {
              DescripcionDiagnostico: 'Diagnóstico (Confirmado)',
            },
          },
          Indicaciones: { string: 'Control sintético' },
          Recetas: { DetalleHistorialAtencionesReceta: recipe },
          Actividades: { string: 'No solicitado' },
          Documentos: { Sas: 'no-exportar' },
        })
      ).toEqual({
        careType: 'outpatient',
        patientName: 'Paciente de prueba',
        diagnoses: ['Diagnóstico (Confirmado)'],
        indications: ['Control sintético'],
        physicalExams: [],
        prescriptions: [
          {
            id: '123',
            date: '20260929 10:30',
            status: 'Registrada',
            type: 'General',
            items: ['Fármaco de prueba: 1 comprimido cada 24 horas por 30 días.'],
          },
        ],
      });
    });

    it('reconoce urgencia por el formulario con acentos y conserva exámenes distintos de igual nombre', () => {
      const result = project({
        Formularios: {
          TypeFormulario: [
            form(' EXAMEN FÍSICO  URGENCIA: '),
            form(undefined, '110/70'),
            form('Examen Físico Segmentario Urgencia'),
            form('Otro formulario'),
          ],
        },
        Recetas: { DetalleHistorialAtencionesReceta: recipe },
      });
      expect(result.careType).toBe('emergency');
      expect(result.prescriptions).toEqual([]);
      expect(result.physicalExams).toHaveLength(3);
      expect(result.physicalExams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fields: [
              { label: 'Presión arterial', value: '110/70' },
              { label: 'Observación', value: 'Hallazgo sintético' },
            ],
          }),
        ])
      );
    });

    it('no infiere urgencia desde texto libre y conserva todas las prescripciones por receta', () => {
      const result = project({
        Anamnesis: { HistoriaEnfermedadAnamnesis: 'Examen Fisico Urgencia' },
        DiagnosticosAtencion: {
          DetalleHistorialAtencionesDiagnosticoAtencion: [
            { DescripcionDiagnostico: 'Uno' },
            { DescripcionDiagnostico: 'Dos' },
          ],
        },
        Indicaciones: { string: ['Uno', 'Dos'] },
        Recetas: {
          DetalleHistorialAtencionesReceta: [
            recipe,
            {
              ...recipe,
              IdReceta: 456,
              Prescripcion: {
                DetalleHistorialAtencionesRecetaPrescripcion: [
                  { DescripcionPrescripcion: 'Uno' },
                  { DescripcionPrescripcion: 'Dos' },
                ],
              },
            },
          ],
        },
      });
      expect(result.careType).toBe('outpatient');
      expect(result.diagnoses).toEqual(['Uno', 'Dos']);
      expect(result.indications).toEqual(['Uno', 'Dos']);
      expect(result.prescriptions).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: '456', items: ['Uno', 'Dos'] })])
      );
    });

    it('quita sólo formularios idénticos, incluso con campos reordenados y nombres acentuados', () => {
      const first = form();
      const same = form('Examen Físico Urgencia:');
      same.Categoria.TypeCategoria.Campo.TypeCampo.reverse();
      const result = project({
        Formularios: { TypeFormulario: [first, same, form(undefined, '110/70')] },
      });
      expect(result.physicalExams).toHaveLength(2);
      expect(result.physicalExams).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            fields: expect.arrayContaining([{ label: 'Presión arterial', value: '120/80' }]),
          }),
          expect.objectContaining({
            fields: expect.arrayContaining([{ label: 'Presión arterial', value: '110/70' }]),
          }),
        ])
      );
    });

    it('tolera placeholders 0 y detecta urgencia aunque el formulario esté vacío', () => {
      expect(project({ Formularios: 0, Recetas: 0, Indicaciones: 0 }).prescriptions).toEqual([]);
      expect(
        project({
          Formularios: { TypeFormulario: { Nombre: 'Examen Fisico Urgencia', Categoria: 0 } },
        }).careType
      ).toBe('emergency');
      expect(
        project({ Formularios: { TypeFormulario: form(undefined, 0) } }).physicalExams
      ).toEqual([
        expect.objectContaining({
          fields: expect.arrayContaining([{ label: 'Presión arterial', value: '0' }]),
        }),
      ]);
    });
  });
});
