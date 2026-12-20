// @vitest-environment jsdom
import {
  createInitialActionState,
  createInitialDischargeState,
  createInitialTransferState,
} from '@/domain/censusActionContracts';
import { resolveClinicalPanelNavigation } from '@/features/census/controllers/clinicalPanelNavigationController';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getTransferPaperworkDocumentStatus,
} from '@/features/census/controllers/transferPaperworkController';
import { useBedManagerModalModel } from '@/features/census/hooks/useBedManagerModalModel';
import { useCensusActionRuntimeRefs } from '@/features/census/hooks/useCensusActionsProviderModel';
import {
  resolveTransferPaperworkPack,
  transferPaperworkPacks,
} from '@/features/census/services/transfer-paperwork/catalog';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';
import { getInstitutionalSuggestions } from '@/features/census/services/transfer-paperwork/institutionalSuggestions';
import {
  resolveTransferPaperworkTemplateValues,
  TransferPaperworkDownloadError,
} from '@/features/census/services/transfer-paperwork/templateValues';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { act, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import PizZip from 'pizzip';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalPanelNavigationController', () => {
  describe('clinical panel navigation controller', () => {
    it('resolves adjacent patients in the visible census order without wrapping', () => {
      document.body.innerHTML = `
      <span data-clinical-panel-key="R1:101"></span>
      <span data-clinical-panel-key="R2:102"></span>
      <button data-clinical-panel-key="R2:crib"></button>
      <span data-clinical-panel-key="R3:103"></span>
    `;

      expect(resolveClinicalPanelNavigation(document, 'R2:102')).toEqual({
        previous: 'R1:101',
        next: 'R2:crib',
      });
      expect(resolveClinicalPanelNavigation(document, 'R1:101')).toEqual({
        previous: null,
        next: 'R2:102',
      });
      expect(resolveClinicalPanelNavigation(document, 'R3:103').next).toBeNull();
    });

    it('ignores disabled panel triggers and hidden entries', () => {
      document.body.innerHTML = `
      <span data-clinical-panel-key="R1:101"></span>
      <button data-clinical-panel-key="R2:102" disabled></button>
      <span data-clinical-panel-key="R3:103" hidden></span>
      <span data-clinical-panel-key="R4:104"></span>
    `;

      expect(resolveClinicalPanelNavigation(document, 'R1:101').next).toBe('R4:104');
    });
  });
});

describe('transferPaperworkDownload', () => {
  const ambulanceTemplate = 'public/docs/transfer-paperwork/salvador-ambulance.v1.docx';

  const ambulanceForm = () => {
    const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
      document => document.id === 'salvador-ambulance'
    );
    if (!form) throw new Error('Falta la solicitud de ambulancia.');
    return form;
  };

  describe('Descarga de solicitud de ambulancia', () => {
    it('requires a reviewed summary when the recorded diagnosis exceeds the form capacity', () => {
      const form = ambulanceForm();
      const template = readFileSync(ambulanceTemplate);
      const clinicalDiagnosis = 'Diagnóstico sintético extenso. '.repeat(12);
      const values = { patientName: 'Persona de prueba', diagnosis: clinicalDiagnosis };

      expect(() => buildTransferPaperworkDocument(form, template, values)).toThrow(
        TransferPaperworkDownloadError
      );
      expect(() => buildTransferPaperworkDocument(form, template, values)).toThrow(
        'Diagnóstico para la solicitud (si requiere resumir)'
      );

      const generated = new PizZip(
        buildTransferPaperworkDocument(form, template, {
          ...values,
          ambulanceDiagnosisSummary: 'Primera línea & validada\nSegunda <línea>',
        })
      );
      const xml = generated.file('word/document.xml')?.asText() ?? '';
      const parsed = new DOMParser().parseFromString(xml, 'text/xml');

      expect(parsed.getElementsByTagName('parsererror')).toHaveLength(0);
      expect(xml).toContain('Primera línea &amp; validada</w:t><w:br/>');
      expect(parsed.documentElement.textContent).toContain('Segunda <línea>');
      expect(parsed.documentElement.textContent).not.toContain('Diagnóstico sintético extenso.');
      expect(values.diagnosis).toBe(clinicalDiagnosis);
    });

    it('leaves passport-only identity and unreviewed answers blank', () => {
      const generated = new PizZip(
        buildTransferPaperworkDocument(ambulanceForm(), readFileSync(ambulanceTemplate), {
          patientName: 'Persona de prueba',
          ambulanceLying: 'Por aclarar',
          preparedBy: 'Responsable compartida',
        })
      );
      const xml = generated.file('word/document.xml')?.asText() ?? '';

      expect(xml).toContain('Persona de prueba   Rut: </w:t>');
      expect(xml).not.toContain('>X</w:t>');
      expect(xml).toContain('Responsable compartida');
      expect(generated.file(/^(?:docProps|customXml)\//)).toHaveLength(0);
    });

    it('conserva el responsable legado del formulario como reemplazo del nombre compartido', () => {
      const generated = new PizZip(
        buildTransferPaperworkDocument(ambulanceForm(), readFileSync(ambulanceTemplate), {
          patientName: 'Persona de prueba',
          preparedBy: 'Responsable compartida',
          ambulancePreparedBy: 'Responsable de ambulancia',
        })
      );
      const xml = generated.file('word/document.xml')?.asText() ?? '';
      expect(xml).toContain('Responsable de ambulancia');
      expect(xml).not.toContain('Responsable compartida');
    });
  });

  it('usa el contacto fijo institucional al exportar y omite respuestas ocultas del borrador', () => {
    const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
      document => document.id === 'salvador-iaas'
    );
    if (!form) throw new Error('Falta el formulario IAAS');
    const generated = new PizZip(
      buildTransferPaperworkDocument(
        form,
        readFileSync('public/docs/transfer-paperwork/salvador-iaas.v1.xlsx'),
        {
          patientName: 'Persona de prueba',
          iaasUgcEmail: 'borrador@example.invalid',
          iaasMicrobiologySample1: 'Antecedente oculto',
          iaasPrecautions: 'No',
        },
        {
          iaasUgcEmail: { mode: 'fixed', value: 'institucional@example.invalid' },
          iaasMicrobiologySample1: { mode: 'hidden' },
        }
      )
    );
    const xml = generated.file('xl/worksheets/sheet1.xml')?.asText();
    expect(xml).toContain('institucional@example.invalid');
    expect(xml).not.toContain('borrador@example.invalid');
    expect(xml).not.toContain('Antecedente oculto');
  });
});

describe('transferPaperworkHospitals', () => {
  describe('Formularios de hospitales identificados en correspondencia', () => {
    it.each([
      ['INCA', 'instituto-neurocirugia'],
      [' INSTITUTO NACIONAL DEL TORAX ', 'instituto-nacional-torax'],
      ['Hospital Dr. Luis Calvo Mackenna', 'hospital-calvo-mackenna'],
      ['Posta Central', 'hospital-asistencia-publica'],
    ])('resuelve el destino %s sin reutilizar el formato de Salvador', (name, id) => {
      expect(resolveTransferPaperworkPack(name)?.id).toBe(id);
      expect(resolveTransferPaperworkPackSummary(name)?.id).toBe(id);
    });

    it('mantiene catalogSummary sincronizado con el catálogo completo de formularios', () => {
      expect(
        transferPaperworkPacks.map(pack => resolveTransferPaperworkPackSummary(pack.label))
      ).toEqual(
        transferPaperworkPacks.map(pack => ({
          id: pack.id,
          label: pack.label,
          documentCount: pack.documents.length,
        }))
      );
    });

    it('reutiliza una respuesta solo cuando los hospitales admiten el mismo tipo de dato', () => {
      const shapes = new Map<string, Set<string>>();
      for (const pack of transferPaperworkPacks) {
        for (const document of pack.documents) {
          for (const field of document.fields) {
            const variants = shapes.get(field.key) ?? new Set<string>();
            variants.add(JSON.stringify(field.options ?? null));
            shapes.set(field.key, variants);
          }
        }
      }
      expect([...shapes].filter(([, variants]) => variants.size > 1).map(([key]) => key)).toEqual(
        []
      );
    });

    it('conserva la fecha IAAS al cambiar a las casillas de INT y volver a Calvo', () => {
      const calvo = resolveTransferPaperworkPack('Hospital Dr. Luis Calvo Mackenna')!;
      const torax = resolveTransferPaperworkPack('INT')!;
      const source = { patientName: 'Paciente de prueba', rut: '11.111.111-1' };
      const dateValues = { organismSamrColonization: '05-12-2026' };
      const before = buildTransferPaperworkDraft(
        calvo,
        dateValues,
        source,
        undefined,
        '2026-12-05T10:00:00Z'
      );
      const intDocument = torax.documents.find(document => document.id === 'torax-iaas')!;
      expect(
        resolveTransferPaperworkTemplateValues(intDocument, { ...before.values, ...source }).get(
          'organismSamrColonizationStatusYes'
        )
      ).toBe('');
      const atTorax = buildTransferPaperworkDraft(
        torax,
        { ...before.values, organismSamrColonizationStatus: 'Sí' },
        source,
        before,
        '2026-12-05T10:01:00Z'
      );
      const returned = buildTransferPaperworkDraft(
        calvo,
        atTorax.values,
        source,
        atTorax,
        '2026-12-05T10:02:00Z'
      );
      expect(returned.values).toMatchObject({
        organismSamrColonization: '05-12-2026',
        organismSamrColonizationStatus: 'Sí',
      });
      expect(
        resolveTransferPaperworkTemplateValues(intDocument, { ...returned.values, ...source }).get(
          'organismSamrColonizationStatusYes'
        )
      ).toBe('X');
      const calvoDocument = calvo.documents.find(document => document.id === 'calvo-iaas')!;
      expect(
        resolveTransferPaperworkTemplateValues(calvoDocument, {
          ...returned.values,
          ...source,
        }).get('organismSamrColonization')
      ).toBe('05-12-2026');
    });

    it('mantiene Tisné fuera de esta ampliación', () => {
      expect(resolveTransferPaperworkPack('Hospital Tisné')).toBeUndefined();
    });

    it.each(
      transferPaperworkPacks.flatMap(pack => pack.documents).filter(doc => doc.format !== 'pdf')
    )('genera $id con sus campos y sin contenido personal heredado', document => {
      const template = readFileSync(
        `public/docs/transfer-paperwork/${document.id}.v${document.version}.${document.format}`
      );
      const values = Object.fromEntries(
        document.fields.map(field => [
          field.key,
          field.options?.[0] ??
            (field.key === 'patientName'
              ? 'Paciente Sintético & Prueba'
              : 'Dato de prueba'.slice(0, field.maxLength ?? 25)),
        ])
      );
      const result = new PizZip(buildTransferPaperworkDocument(document, template, values));
      const part = document.format === 'xlsx' ? 'xl/worksheets/sheet1.xml' : 'word/document.xml';
      const xml = result.file(part)?.asText() ?? '';
      expect(
        new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('parsererror')
      ).toHaveLength(0);
      expect(xml).toContain('Paciente Sintético &amp; Prueba');
      expect(xml).not.toContain('{{');
      expect(result.file(/^(?:docProps|customXml)\//)).toHaveLength(0);
      for (const entry of result.file(/\.rels$/))
        expect(entry.asText()).not.toContain('TargetMode="External"');
      const sourceXml = new PizZip(template).file(part)?.asText() ?? '';
      for (const field of document.fields) {
        if (field.key === 'ambulanceDiagnosisSummary' || field.summaryFor) continue;
        expect(sourceXml, `${document.id}: el campo ${field.key} debe llegar al archivo`).toMatch(
          new RegExp('\\{\\{' + field.key + '(?:Yes|No|Option\\d+)?\\}\\}')
        );
      }
    });

    it('conserva el borrador de un detalle inactivo pero no lo exporta ni invalida la revisión', () => {
      const pack = resolveTransferPaperworkPack('INT')!;
      const document = pack.documents.find(item => item.id === 'torax-ambulance')!;
      const template = readFileSync('public/docs/transfer-paperwork/torax-ambulance.v1.docx');
      const sources = { patientName: 'Paciente de prueba', receivingCenter: 'INT' };
      const values = { ambulanceOxygen: 'No', intOxygenFlow: '5' };
      const draft = applyTransferPaperworkAction(
        pack,
        { type: 'review', documentId: document.id },
        values,
        sources,
        undefined,
        '2026-12-05T10:00:00Z'
      )!;
      expect(draft.values.intOxygenFlow).toBe('5');
      const xml = new PizZip(
        buildTransferPaperworkDocument(document, template, { ...values, ...sources })
      )
        .file('word/document.xml')!
        .asText();
      expect(xml).not.toContain('Cantidad: 5');
      expect(
        getTransferPaperworkDocumentStatus(
          document,
          { ...values, intOxygenFlow: '8' },
          sources,
          draft
        ).state
      ).toBe('reviewed');
      expect(
        getTransferPaperworkDocumentStatus(
          document,
          { ...values, ambulanceOxygen: 'Sí' },
          sources,
          draft
        ).state
      ).toBe('pending-review');
    });

    it('sugiere solo datos institucionales y conserva la decisión previa del administrador', () => {
      const document = resolveTransferPaperworkPack('HLCM')!.documents[0];
      const suggestions = getInstitutionalSuggestions(document, {
        originPhone: { mode: 'fixed', value: 'Contacto confirmado' },
      });
      expect(suggestions.originEmail).toEqual({
        mode: 'fixed',
        value: 'hospitalizados@hospitalhangaroa.cl',
      });
      expect(suggestions.originPhone).toBeUndefined();
      for (const key of [
        'patientName',
        'patientDocument',
        'requestDate',
        'preparedBy',
        'diagnosis',
        'bedRequestPriority',
      ])
        expect(suggestions[key]).toBeUndefined();
    });
  });
});

describe('transferPaperworkSpreadsheet', () => {
  const patientName = '=HYPERLINK("https://example.test","Paciente <Sintético> & ficticio")';
  const iaasTemplate = 'public/docs/transfer-paperwork/salvador-iaas.v1.xlsx';
  const worksheetPart = 'xl/worksheets/sheet1.xml';

  const documentXml = (packageFile: PizZip): Document =>
    new DOMParser().parseFromString(packageFile.file(worksheetPart)?.asText() ?? '', 'text/xml');

  const getCell = (document: Document, reference: string): Element => {
    const cell = [...document.getElementsByTagName('c')].find(
      element => element.getAttribute('r') === reference
    );
    if (!cell) throw new Error('La planilla no contiene la celda ' + reference);
    return cell;
  };

  describe('Formulario de traslado IAAS', () => {
    it('writes only reviewed values, keeps the original workbook parts and saves input as plain text', () => {
      const form = resolveTransferPaperworkPack('Hospital Salvador')?.documents.find(
        document => document.id === 'salvador-iaas'
      );
      if (!form) throw new Error('Falta el formulario IAAS');
      const template = readFileSync(iaasTemplate);
      const source = new PizZip(template);

      const generated = new PizZip(
        buildTransferPaperworkDocument(form, template, {
          patientName,
          rut: '11.111.111-1',
          admissionDate: '02-12-2026',
          iaasMicrobiology: 'Sí',
          iaasPrecautions: 'No',
        })
      );
      const worksheet = documentXml(generated);

      expect(worksheet.getElementsByTagName('parsererror')).toHaveLength(0);
      const relationshipPart =
        generated.file('xl/worksheets/_rels/sheet1.xml.rels')?.asText() ?? '';
      const relationships = new DOMParser().parseFromString(relationshipPart, 'text/xml');
      const relationshipIds = new Set(
        [...relationships.getElementsByTagName('Relationship')].map(link => link.getAttribute('Id'))
      );
      for (const element of worksheet.getElementsByTagName('*')) {
        const relationshipId = element.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id'
        );
        if (relationshipId) expect(relationshipIds.has(relationshipId)).toBe(true);
      }
      expect(worksheet.getElementsByTagName('hyperlink')).toHaveLength(0);
      const patientCell = getCell(worksheet, 'C4');
      expect(patientCell.getAttribute('t')).toBe('inlineStr');
      expect(patientCell.textContent).toBe(patientName);
      expect(patientCell.getElementsByTagName('f')).toHaveLength(0);
      expect(getCell(worksheet, 'I4').textContent).toBe('11.111.111-1');
      expect(getCell(worksheet, 'F5').textContent).toBe('02-12-2026');
      expect(getCell(worksheet, 'I9').textContent).toBe('X');
      expect(getCell(worksheet, 'K9').textContent).toBe('');
      expect(getCell(worksheet, 'I21').textContent).toBe('');
      expect(getCell(worksheet, 'K21').textContent).toBe('X');
      for (const blank of ['G6', 'K17', 'K18', 'D31', 'F33', 'E36', 'F37']) {
        expect(getCell(worksheet, blank).textContent).toBe('');
      }
      expect(generated.file(worksheetPart)?.asText()).not.toContain('{{');
      expect(generated.file(/^docProps\//)).toHaveLength(0);
      expect(Object.keys(generated.files).sort()).toEqual(Object.keys(source.files).sort());
      for (const [name, entry] of Object.entries(source.files)) {
        if (!entry.dir && name !== worksheetPart) {
          expect(generated.file(name)?.asUint8Array()).toEqual(entry.asUint8Array());
        }
      }
    });

    it('only offers a pack for a destination that has mapped forms', () => {
      expect(resolveTransferPaperworkPack('  HOSPITAL   DEL SALVADOR  ')?.documents).toHaveLength(
        4
      );
      expect(resolveTransferPaperworkPack('Otro hospital')).toBeUndefined();
    });
  });
});

describe('useBedManagerModalModel', () => {
  describe('useBedManagerModalModel', () => {
    it('handles block flow with validation and success path', () => {
      const toggleBlockBed = vi.fn();
      const updateBlockedReason = vi.fn();
      const { result } = renderHook(() =>
        useBedManagerModalModel({ toggleBlockBed, updateBlockedReason })
      );

      act(() => {
        result.current.handleBedClick({ bedId: 'R1', isBlocked: false });
      });

      expect(result.current.blockingBedId).toBe('R1');
      expect(result.current.isBlockingDialogOpen).toBe(true);

      act(() => {
        result.current.confirmBlock();
      });

      expect(toggleBlockBed).not.toHaveBeenCalled();
      expect(result.current.error).toBeTruthy();

      act(() => {
        result.current.handleReasonChange('Mantención');
      });
      act(() => {
        result.current.confirmBlock();
      });

      expect(toggleBlockBed).toHaveBeenCalledWith('R1', 'Mantención');
      expect(result.current.blockingBedId).toBeNull();
      expect(result.current.reason).toBe('');
    });

    it('handles edit/save/unblock flow for blocked beds', () => {
      const toggleBlockBed = vi.fn();
      const updateBlockedReason = vi.fn();
      const { result } = renderHook(() =>
        useBedManagerModalModel({ toggleBlockBed, updateBlockedReason })
      );

      act(() => {
        result.current.handleBedClick({
          bedId: 'R2',
          isBlocked: true,
          blockedReason: 'Previo',
        });
      });

      expect(result.current.editingBedId).toBe('R2');
      expect(result.current.reason).toBe('Previo');
      expect(result.current.isAnyDialogOpen).toBe(true);

      act(() => {
        result.current.handleReasonChange('Nuevo motivo');
      });
      act(() => {
        result.current.saveReason();
      });

      expect(updateBlockedReason).toHaveBeenCalledWith('R2', 'Nuevo motivo');
      expect(result.current.editingBedId).toBeNull();

      act(() => {
        result.current.handleBedClick({ bedId: 'R3', isBlocked: true, blockedReason: 'Bloqueada' });
      });
      act(() => {
        result.current.unblockBed();
      });

      expect(toggleBlockBed).toHaveBeenCalledWith('R3');
      expect(result.current.editingBedId).toBeNull();
    });
  });
});

describe('useCensusActionRuntimeRefs', () => {
  const stabilityRules: StabilityRules = {
    isDateLocked: false,
    isDayShiftLocked: false,
    isNightShiftLocked: false,
    canEditField: () => true,
    canPerformActions: true,
  };

  describe('useCensusActionRuntimeRefs', () => {
    it('keeps refs updated with latest values across rerenders', () => {
      const clearPatient = vi.fn();
      const moveOrCopyPatient = vi.fn();
      const addDischarge = vi.fn();
      const updateDischarge = vi.fn();
      const addTransfer = vi.fn();
      const updateTransfer = vi.fn();
      const addCma = vi.fn();
      const copyPatientToDate = vi.fn();
      const confirm = vi.fn();
      const notifyError = vi.fn();

      const { result, rerender } = renderHook(props => useCensusActionRuntimeRefs(props), {
        initialProps: {
          actionState: createInitialActionState(),
          dischargeState: createInitialDischargeState(),
          transferState: createInitialTransferState(),
          record: null,
          stabilityRules,
          clearPatient,
          moveOrCopyPatient,
          addDischarge,
          updateDischarge,
          addTransfer,
          updateTransfer,
          addCMA: addCma,
          copyPatientToDate,
          confirm,
          notifyError,
        },
      });

      const nextClearPatient = vi.fn();
      const nextNotifyError = vi.fn();

      rerender({
        actionState: { type: 'copy', sourceBedId: 'R1', targetBedId: 'R2' },
        dischargeState: { bedId: 'R1', isOpen: true, status: 'Vivo' },
        transferState: {
          bedId: 'R2',
          isOpen: true,
          evacuationMethod: 'Avión comercial',
          evacuationMethodOther: '',
          receivingCenter: 'Hospital Salvador',
          receivingCenterOther: '',
          transferEscort: 'TENS',
        },
        record: null,
        stabilityRules,
        clearPatient: nextClearPatient,
        moveOrCopyPatient,
        addDischarge,
        updateDischarge,
        addTransfer,
        updateTransfer,
        addCMA: addCma,
        copyPatientToDate,
        confirm,
        notifyError: nextNotifyError,
      });

      expect(result.current.actionStateRef.current).toEqual({
        type: 'copy',
        sourceBedId: 'R1',
        targetBedId: 'R2',
      });
      expect(result.current.dischargeStateRef.current).toEqual({
        bedId: 'R1',
        isOpen: true,
        status: 'Vivo',
      });
      expect(result.current.transferStateRef.current).toEqual({
        bedId: 'R2',
        isOpen: true,
        evacuationMethod: 'Avión comercial',
        evacuationMethodOther: '',
        receivingCenter: 'Hospital Salvador',
        receivingCenterOther: '',
        transferEscort: 'TENS',
      });
      expect(result.current.clearPatientRef.current).toBe(nextClearPatient);
      expect(result.current.moveOrCopyPatientRef.current).toBe(moveOrCopyPatient);
      expect(result.current.addDischargeRef.current).toBe(addDischarge);
      expect(result.current.updateDischargeRef.current).toBe(updateDischarge);
      expect(result.current.addTransferRef.current).toBe(addTransfer);
      expect(result.current.updateTransferRef.current).toBe(updateTransfer);
      expect(result.current.addCmaRef.current).toBe(addCma);
      expect(result.current.copyPatientToDateRef.current).toBe(copyPatientToDate);
      expect(result.current.confirmRef.current).toBe(confirm);
      expect(result.current.notifyErrorRef.current).toBe(nextNotifyError);
    });
  });
});
