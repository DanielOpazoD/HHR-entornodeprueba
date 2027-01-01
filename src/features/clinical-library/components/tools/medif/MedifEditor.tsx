import { buttonClassName } from '@/components/ui/base/buttonStyles';
import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, FileText, Printer, Save, Settings2, Upload } from 'lucide-react';
import {
  emptyMedifValues,
  hasMedifDraftData,
  exportMedifDraft,
  importMedifDraft,
  setMedifFieldValue,
  type MedifValues,
} from '../../../domain/medifDraft';
import { isMedifFieldHidden, type MedifPreferences } from '../../../domain/medifPreferences';
import {
  loadMedifPreferences,
  saveMedifPreferences,
} from '../../../services/medifPreferencesStorage';
import { ToolFrame } from '../ToolFrame';
import { TOOL_INPUT_CLASS } from '../ToolField';
import { ToolJsonFileInput } from '../ToolJsonFileInput';
import { ToolReplaceConfirmDialog } from '../ToolReplaceConfirmDialog';
import {
  CLINICAL_TOOL_DRAFT_MAX_BYTES,
  downloadToolJsonFile,
  readBoundedToolJsonFile,
} from '../toolDraftFiles';
import { useToolDirtyGuard } from '../useToolDirtyGuard';
import { MedifFormSection } from './MedifFormSection';
import { applyMedifHabitualAnswers } from '../../../domain/medifHabitualAnswers';
import { MedifPreferencesPanel } from './MedifPreferencesPanel';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';
import { MedifVariableIndex } from './MedifVariableIndex';
import { MedifTabs, type MedifTabId } from './MedifNavigation';
import { MEDIF_SECONDARY_BUTTON, type MedifEditorProps } from './medifEditorTypes';

import {
  MEDIF_FORM_BLOCKS,
  getMedifCanonicalFieldId,
  getMedifFormBlockIdForField,
} from '../../../domain/medifFormLayout';
import './medifEditor.css';

export type { MedifEditorProps, MedifEditorPatient } from './medifEditorTypes';

interface Replacement {
  values: MedifValues;
  key: string;
  source: string;
}

export const MedifEditor: React.FC<MedifEditorProps> = ({
  patients,
  documentTitle,
  onBack,
  onClose,
  onMinimize,
  onGeneratePdf,
  onPrintPdf,
  onDirtyChange,
  exportContext: externalExportContext = '',
  exportFields,
  exportBlocked = false,
  exportDirty = false,
}) => {
  const [values, setValues] = useState(emptyMedifValues);
  const [preferences, setPreferences] = useState(loadMedifPreferences);
  const [preferencesSaved, setPreferencesSaved] = useState<boolean | null>(null);
  const [selectedKey, setSelectedKey] = useState('');
  const [source, setSource] = useState('');
  const [replacement, setReplacement] = useState<Replacement | null>(null);
  const [tab, setTab] = useState<MedifTabId>('form');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [focusField, setFocusField] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const draftInput = useRef<HTMLInputElement>(null);
  const currentValues = useRef(values);
  const importSequence = useRef(0);
  const exportController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const selectedPatient = selectedKey
    ? patients.find(patient => patient.key === selectedKey)
    : undefined;
  const sourceMissing = Boolean(selectedKey && !selectedPatient);
  const exportDisabled = busy || exportBlocked || Boolean(replacement) || sourceMissing;
  const exportContext = JSON.stringify([
    externalExportContext,
    values,
    preferences,
    selectedKey,
    Boolean(replacement),
    selectedPatient,
  ]);
  const dirty = hasMedifDraftData(values) || exportDirty;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(
    () => () => {
      exportController.current?.abort();
    },
    [exportContext]
  );

  useToolDirtyGuard(dirty, onDirtyChange);

  const replaceDraft = (next: Replacement): void => {
    importSequence.current += 1;
    currentValues.current = { ...emptyMedifValues(), ...next.values };
    setValues(currentValues.current);
    setSelectedKey(next.key);
    setSource(next.source);
    setReplacement(null);
    setNotice('');
  };
  const changeField = (id: string, value: string): void => {
    currentValues.current = setMedifFieldValue(currentValues.current, id, value);
    setValues(currentValues.current);
  };
  const applyHabitualAnswers = (): void => {
    const result = applyMedifHabitualAnswers(currentValues.current, preferences);
    currentValues.current = result.values;
    setValues(result.values);
    setNotice(
      result.applied
        ? 'Respuestas habituales aplicadas.'
        : 'No había respuestas habituales pendientes.'
    );
  };
  const requestReplacement = (next: Replacement): void => {
    if (hasMedifDraftData(currentValues.current)) setReplacement(next);
    else replaceDraft(next);
  };
  const choosePatient = (key: string): void => {
    if (key === selectedKey) return;
    const patient = patients.find(item => item.key === key);
    if (key && !patient) return;
    importSequence.current += 1;
    requestReplacement({
      key,
      values: patient?.values ?? emptyMedifValues(),
      source: patient?.sourceLabel ?? '',
    });
  };
  const changePreferences = (next: MedifPreferences): void => {
    setPreferences(next);
    setPreferencesSaved(saveMedifPreferences(next));
  };
  const importDraft = async (file?: File): Promise<void> => {
    if (!file) return;
    const sequence = ++importSequence.current;
    try {
      const text = await readBoundedToolJsonFile(file, {
        maxBytes: CLINICAL_TOOL_DRAFT_MAX_BYTES,
        tooLargeMessage: 'El borrador es demasiado grande.',
        readErrorMessage: 'No se pudo cargar el borrador.',
      });
      if (sequence !== importSequence.current) return;
      const imported = importMedifDraft(text);
      requestReplacement({
        key: '',
        values: imported,
        source: 'Borrador',
      });
    } catch (error) {
      if (sequence !== importSequence.current) return;
      setNotice(resolveClinicalErrorMessage(error, 'No se pudo cargar el borrador.'));
    }
  };
  const runExport = async (
    task: (
      snapshotValues: MedifValues,
      snapshotPreferences: MedifPreferences,
      signal: AbortSignal
    ) => Promise<void>,
    successNotice: string
  ): Promise<void> => {
    if (exportController.current) return;
    const controller = new AbortController();
    exportController.current = controller;
    setBusy(true);
    setNotice('');
    try {
      await task(
        { ...values },
        { ...preferences, hiddenFieldIds: [...preferences.hiddenFieldIds] },
        controller.signal
      );
      if (controller.signal.aborted) return;
      setNotice(successNotice);
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(
        resolveClinicalErrorMessage(error, 'No se pudo generar el PDF. Inténtalo nuevamente.')
      );
    } finally {
      exportController.current = null;
      if (mounted.current) setBusy(false);
    }
  };
  const generate = (mode: 'print' | 'editable'): Promise<void> => {
    if (exportDisabled) return Promise.resolve();
    return runExport(
      (snapshotValues, snapshotPreferences, signal) =>
        onGeneratePdf(snapshotValues, snapshotPreferences, mode, signal),
      mode === 'print' ? 'PDF imprimible preparado.' : 'PDF editable preparado.'
    );
  };
  const printNow = (): Promise<void> => {
    if (!onPrintPdf || exportDisabled) return Promise.resolve();
    return runExport(
      (snapshotValues, snapshotPreferences, signal) =>
        onPrintPdf(snapshotValues, snapshotPreferences, signal),
      'Diálogo de impresión abierto.'
    );
  };
  const openField = (id: string): void => {
    const canonical = getMedifCanonicalFieldId(id);
    setSettingsOpen(true);
    setFocusField(canonical);
    setTab(isMedifFieldHidden(preferences, canonical) ? 'preferences' : 'form');
    setNotice('');
  };
  useEffect(() => {
    if (tab !== 'form' || !focusField) return;
    const element =
      document.getElementById(`medif-${focusField}`) ??
      document.getElementById(`medif-block-${getMedifFormBlockIdForField(focusField)}`);
    element?.scrollIntoView?.({ block: 'center' });
    element?.focus({ preventScroll: true });
  }, [tab, focusField]);

  return (
    <ToolFrame
      title={documentTitle ?? 'MEDIF · autorización médica de viaje'}
      icon={<FileText size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
      testId="library-tool-medif"
    >
      <div className="medif-toolbar">
        <label className="medif-source">
          Paciente
          <select
            aria-label="Origen de los datos"
            value={selectedKey}
            onChange={event => choosePatient(event.target.value)}
            className={`${TOOL_INPUT_CLASS} mt-1`}
            disabled={busy || Boolean(replacement)}
          >
            <option value="">Ingreso manual</option>
            {patients.map(patient => (
              <option key={patient.key} value={patient.key}>
                {patient.label}
              </option>
            ))}
            {selectedKey && !patients.some(patient => patient.key === selectedKey) && (
              <option value={selectedKey}>Paciente cargado · {source}</option>
            )}
          </select>
        </label>
        <div className="medif-toolbar-actions">
          <button
            type="button"
            className={`${MEDIF_SECONDARY_BUTTON} medif-habitual-button`}
            onClick={applyHabitualAnswers}
            disabled={busy || Boolean(replacement)}
            title="Completar campos vacíos con las respuestas habituales; conservar las respuestas existentes"
          >
            <Check size={16} aria-hidden="true" /> Respuestas habituales
          </button>
          <button
            type="button"
            className={`${MEDIF_SECONDARY_BUTTON} medif-icon-button`}
            aria-label="Guardar borrador"
            title="Guardar borrador"
            disabled={busy}
            onClick={() => downloadToolJsonFile(exportMedifDraft(values), 'medif-borrador.json')}
          >
            <Save size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`${MEDIF_SECONDARY_BUTTON} medif-icon-button`}
            aria-label="Importar borrador"
            title="Importar borrador"
            disabled={busy}
            onClick={() => draftInput.current?.click()}
          >
            <Upload size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Configurar MEDIF"
            title="Variables y preferencias"
            aria-expanded={settingsOpen}
            aria-controls="medif-settings"
            className={`${MEDIF_SECONDARY_BUTTON} medif-settings-button`}
            onClick={() => {
              setSettingsOpen(!settingsOpen);
              setFocusField(null);
              setTab('form');
            }}
          >
            <Settings2 size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <ToolJsonFileInput
        inputRef={draftInput}
        ariaLabel="Archivo de borrador MEDIF"
        onFileSelected={file => {
          void importDraft(file);
        }}
      />
      {sourceMissing && !replacement && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] text-amber-900"
        >
          El paciente seleccionado ya no figura en el censo activo. Selecciona otro paciente o
          cambia a ingreso manual antes de exportar o imprimir.
        </div>
      )}
      {replacement && (
        <ToolReplaceConfirmDialog
          idPrefix="medif"
          title="Reemplazar el formulario actual"
          description={
            <>
              Se borrarán todos los datos actuales para cargar{' '}
              {replacement.key ? 'el paciente seleccionado' : 'el ingreso manual o borrador'}.
              Guarda el borrador primero si quieres conservarlo.
            </>
          }
          confirmLabel="Reemplazar todos los datos"
          onKeep={() => setReplacement(null)}
          onConfirm={() => replaceDraft(replacement)}
          containerClassName="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4"
          titleClassName="text-[13px] font-bold text-amber-900"
          descriptionClassName="mt-1 text-[12px] text-amber-800"
          actionsClassName="mt-3 flex flex-wrap gap-2"
          keepButtonClassName={MEDIF_SECONDARY_BUTTON}
          confirmButtonClassName="medif-replace-button rounded-md bg-amber-700 px-3 py-2 text-[11px] font-semibold text-white hover:bg-amber-800 focus-visible:outline focus-visible:outline-2"
        />
      )}

      <div id="medif-settings" hidden={!settingsOpen}>
        {settingsOpen && (
          <MedifTabs
            value={tab}
            onChange={next => {
              setFocusField(null);
              setTab(next);
            }}
          />
        )}
      </div>

      <div
        role={settingsOpen ? 'tabpanel' : 'region'}
        id={`medif-panel-${tab}`}
        aria-label={settingsOpen ? undefined : 'Formulario MEDIF'}
        aria-labelledby={settingsOpen ? `medif-tab-${tab}` : undefined}
      >
        {tab === 'form' ? (
          <>
            <div className="medif-form-grid">
              {MEDIF_FORM_BLOCKS.map(block => (
                <MedifFormSection
                  key={block.id}
                  block={block}
                  values={values}
                  preferences={preferences}
                  onChange={changeField}
                />
              ))}
            </div>
            {exportFields && <div className="medif-card mt-3">{exportFields}</div>}
          </>
        ) : tab === 'variables' ? (
          <MedifVariableIndex preferences={preferences} onSelectField={openField} />
        ) : (
          <MedifPreferencesPanel
            preferences={preferences}
            onChange={changePreferences}
            saved={preferencesSaved}
            targetFieldId={focusField ?? undefined}
          />
        )}
      </div>

      <div className="medif-export-bar">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={exportDisabled}
            onClick={() => void generate('editable')}
            className={MEDIF_SECONDARY_BUTTON}
          >
            <Download size={13} aria-hidden="true" /> PDF editable
          </button>
          <button
            type="button"
            disabled={exportDisabled}
            onClick={() => void generate('print')}
            className={onPrintPdf ? MEDIF_SECONDARY_BUTTON : buttonClassName('primary')}
          >
            <Download size={13} aria-hidden="true" />
            {busy ? 'Preparando PDF…' : 'PDF imprimible'}
          </button>
          {onPrintPdf && (
            <button
              type="button"
              disabled={exportDisabled}
              onClick={() => void printNow()}
              className={buttonClassName('primary')}
            >
              <Printer size={14} aria-hidden="true" />
              {busy ? 'Preparando PDF…' : 'Imprimir'}
            </button>
          )}
        </div>
        {notice && (
          <p role="status" className="medif-notice">
            {notice}
          </p>
        )}
      </div>
    </ToolFrame>
  );
};
