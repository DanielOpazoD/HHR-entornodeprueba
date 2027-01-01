import React, { useRef, useState } from 'react';
import { FileText, Plus, Printer, Trash2 } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { buildGlycemiaLogDocument } from '../../controllers/glycemiaLogPrint';
import type { ClinicalFormPatientOption } from '../../domain/forms/clinicalFormTypes';
import {
  emptyGlycemiaLog,
  emptyGlycemiaLogPatient,
  GLYCEMIA_LOG_DEFAULT_ROWS,
  GLYCEMIA_LOG_GOALS,
  GLYCEMIA_LOG_MAX_COLUMNS,
  GLYCEMIA_LOG_MAX_ROWS,
  GLYCEMIA_LOG_TITLE,
  hasGlycemiaLogClinicalData,
  hasGlycemiaLogIdentity,
  hasGlycemiaLogIdentityConflict,
  hasGlycemiaLogPatientData,
  type GlycemiaLog,
  type GlycemiaLogIdentity,
} from '../../domain/glycemiaLog';
import { printHtmlDocument } from '../../services/printHtmlDocument';
import { useClinicalFormPatients, useClinicalFormSession } from './forms/useClinicalFormSession';
import { SelectField, TextField, ToolSection } from './ToolField';
import { ToolFrame, type ToolComponentProps } from './ToolFrame';
import { ToolReplaceConfirmDialog } from './ToolReplaceConfirmDialog';
import { useToolDirtyGuard } from './useToolDirtyGuard';

export { LibraryExitConfirmation } from '../LibraryExitConfirmation';

export const GlycemiaLogTool: React.FC<ToolComponentProps> = props => {
  const { sessionKey } = useClinicalFormSession();
  const patients = useClinicalFormPatients();
  return <GlycemiaLogEditor key={sessionKey} {...props} patients={patients} />;
};

type EditorProps = Omit<ToolComponentProps, 'patients'> & {
  patients: ReadonlyArray<ClinicalFormPatientOption>;
};

interface EditorState {
  log: GlycemiaLog;
  clinicalIdentity: GlycemiaLogIdentity | null;
}

const createInitialEditorState = (): EditorState => ({
  log: emptyGlycemiaLog(),
  clinicalIdentity: null,
});

const applyClinicalLog = (previous: EditorState, nextLog: GlycemiaLog): EditorState => {
  if (!hasGlycemiaLogClinicalData(nextLog)) {
    return { log: nextLog, clinicalIdentity: null };
  }
  const clinicalIdentity =
    previous.clinicalIdentity ??
    (hasGlycemiaLogIdentity(nextLog)
      ? { patientName: nextLog.patientName, rut: nextLog.rut }
      : null);
  return { log: nextLog, clinicalIdentity };
};

const GlycemiaLogEditor: React.FC<EditorProps> = ({
  patients,
  documentTitle,
  onBack,
  onClose,
  onMinimize,
  onDirtyChange,
}) => {
  const [{ log, clinicalIdentity }, setEditorState] = useState(createInitialEditorState);
  const [selectedKey, setSelectedKey] = useState('');
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [printBlocked, setPrintBlocked] = useState(false);
  const [rowInput, setRowInput] = useState(String(GLYCEMIA_LOG_DEFAULT_ROWS));
  const nextColumnId = useRef(0);
  const patientData = hasGlycemiaLogPatientData(log);
  const hasClinicalData = hasGlycemiaLogClinicalData(log);
  const dirty =
    patientData ||
    log.showGoals ||
    log.rowCount !== GLYCEMIA_LOG_DEFAULT_ROWS ||
    JSON.stringify(log.columns) !== JSON.stringify(emptyGlycemiaLog().columns);
  const rowCount = Number(rowInput);
  const validRowCount =
    Number.isInteger(rowCount) && rowCount >= 1 && rowCount <= GLYCEMIA_LOG_MAX_ROWS;
  const selectedPatient = selectedKey
    ? patients.find(patient => patient.key === selectedKey)
    : undefined;
  const sourceMissing = Boolean(selectedKey && !selectedPatient);
  const selectedPatientIdentity = selectedPatient
    ? {
        patientName: String(selectedPatient.values.paciente_nombre_completo ?? ''),
        rut: String(selectedPatient.values.paciente_rut ?? ''),
      }
    : null;
  const identityConflict = Boolean(
    clinicalIdentity && hasClinicalData && hasGlycemiaLogIdentityConflict(clinicalIdentity, log)
  );
  useToolDirtyGuard(dirty, onDirtyChange);

  const updateIdentity = (key: 'patientName' | 'rut', value: string) => {
    const nextLog = { ...log, [key]: value };
    setEditorState(previous => ({ ...previous, log: { ...previous.log, [key]: value } }));
    if (
      !hasClinicalData &&
      selectedPatientIdentity &&
      hasGlycemiaLogIdentityConflict(selectedPatientIdentity, nextLog)
    ) {
      setSelectedKey('');
    }
  };

  const anchorAnonymousIdentity = (event: React.FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setEditorState(previous => applyClinicalLog(previous, previous.log));
  };

  const updateClinical = <K extends 'insulinotherapy' | 'goals' | 'notes'>(
    key: K,
    value: GlycemiaLog[K]
  ) => setEditorState(previous => applyClinicalLog(previous, { ...previous.log, [key]: value }));

  const updateLayout = <K extends 'columns' | 'rowCount' | 'showGoals'>(
    key: K,
    value: GlycemiaLog[K]
  ) => setEditorState(previous => ({ ...previous, log: { ...previous.log, [key]: value } }));

  const selectPatient = (key: string) => {
    const patient = patients.find(option => option.key === key);
    if (key && !patient) return;
    setEditorState(previous => ({
      log: {
        ...previous.log,
        ...emptyGlycemiaLogPatient(),
        patientName: String(patient?.values.paciente_nombre_completo ?? ''),
        rut: String(patient?.values.paciente_rut ?? ''),
      },
      clinicalIdentity: null,
    }));
    setSelectedKey(key);
    setPendingKey(null);
    setPrintBlocked(false);
  };
  const requestPatient = (key: string) => {
    if (key === selectedKey) return;
    if (patientData) setPendingKey(key);
    else selectPatient(key);
  };

  const startFreshWithCurrentIdentity = () => {
    setEditorState(previous => ({
      log: {
        ...previous.log,
        ...emptyGlycemiaLogPatient(),
        patientName: previous.log.patientName,
        rut: previous.log.rut,
      },
      clinicalIdentity: null,
    }));
    setSelectedKey('');
    setPendingKey(null);
    setPrintBlocked(false);
  };

  const restoreClinicalIdentity = () => {
    setEditorState(previous =>
      previous.clinicalIdentity
        ? {
            ...previous,
            log: {
              ...previous.log,
              patientName: previous.clinicalIdentity.patientName,
              rut: previous.clinicalIdentity.rut,
            },
          }
        : previous
    );
  };

  const confirmSamePerson = () => {
    if (!hasGlycemiaLogIdentity(log)) return;
    setEditorState(previous => ({
      ...previous,
      clinicalIdentity: {
        patientName: previous.log.patientName,
        rut: previous.log.rut,
      },
    }));
    if (selectedPatientIdentity && hasGlycemiaLogIdentityConflict(selectedPatientIdentity, log)) {
      setSelectedKey('');
    }
  };

  const addColumn = () => {
    const id = `custom-${++nextColumnId.current}`;
    setEditorState(previous => ({
      ...previous,
      log: {
        ...previous.log,
        columns: [...previous.log.columns, { id, label: 'Nuevo control' }],
      },
    }));
  };
  const updateReading = (row: number, column: string, value: string) => {
    setEditorState(previous =>
      applyClinicalLog(previous, {
        ...previous.log,
        readings: {
          ...previous.log.readings,
          [row]: { ...previous.log.readings[row], [column]: value },
        },
      })
    );
  };
  const canPrint = validRowCount && !sourceMissing && pendingKey === null && !identityConflict;
  const print = () => {
    if (!canPrint) return;
    setPrintBlocked(printHtmlDocument(buildGlycemiaLogDocument(log)) === 'blocked');
    if (hasClinicalData && hasGlycemiaLogIdentity(log)) {
      setEditorState(previous => ({
        ...previous,
        clinicalIdentity: {
          patientName: previous.log.patientName,
          rut: previous.log.rut,
        },
      }));
    }
  };

  return (
    <ToolFrame
      title={documentTitle ?? GLYCEMIA_LOG_TITLE}
      icon={<FileText size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
      testId="library-tool-registro-glicemia"
      action={
        <button
          type="button"
          disabled={!canPrint}
          onClick={print}
          className={buttonClassName('primary', 'sm')}
        >
          <Printer size={14} aria-hidden="true" /> Imprimir
        </button>
      }
    >
      <ToolSection title="Paciente">
        <SelectField
          id="glycemia-patient"
          label="Desde el censo"
          value={selectedKey}
          onChange={requestPatient}
          options={[
            { value: '', label: 'Escribir manualmente' },
            ...(sourceMissing
              ? [{ value: selectedKey, label: 'Paciente ya no disponible en el censo' }]
              : []),
            ...patients.map(patient => ({ value: patient.key, label: patient.label })),
          ]}
        />
        {sourceMissing && (
          <div
            role="alert"
            className="mt-2 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800"
          >
            <p>
              El paciente seleccionado ya no está disponible. Revisa la identificación antes de
              continuar.
            </p>
            <button
              type="button"
              className={buttonClassName('outline', 'sm', 'mt-1')}
              onClick={() => {
                setSelectedKey('');
                setPendingKey(null);
              }}
            >
              Desvincular del censo
            </button>
          </div>
        )}
        {pendingKey !== null && (
          <ToolReplaceConfirmDialog
            idPrefix="glycemia"
            title="¿Cambiar de paciente?"
            description="Se descartarán la identificación y los registros del paciente anterior."
            confirmLabel="Cambiar paciente"
            onKeep={() => setPendingKey(null)}
            onConfirm={() => selectPatient(pendingKey)}
            containerClassName="my-2 rounded border border-amber-300 bg-amber-50 p-3"
            titleClassName="text-sm font-semibold"
            descriptionClassName="mt-1 text-xs"
            actionsClassName="mt-2 flex flex-wrap gap-2"
            keepButtonClassName={buttonClassName('outline', 'sm')}
            confirmButtonClassName={buttonClassName('primary', 'sm')}
          />
        )}
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <div className="grid gap-2 sm:col-span-3 sm:grid-cols-3" onBlur={anchorAnonymousIdentity}>
            <div className="sm:col-span-2">
              <TextField
                id="glycemia-name"
                label="Nombre y apellidos"
                value={log.patientName}
                onChange={value => updateIdentity('patientName', value)}
              />
            </div>
            <TextField
              id="glycemia-rut"
              label="RUT"
              value={log.rut}
              onChange={value => updateIdentity('rut', value)}
            />
          </div>
          {identityConflict && pendingKey === null && (
            <div
              role="alert"
              className="rounded border border-amber-300 bg-amber-50 p-3 text-amber-950 sm:col-span-3"
            >
              <p className="text-sm font-semibold">
                La identificación cambió con datos clínicos cargados
              </p>
              <p className="mt-1 text-xs">
                Hay registros o indicaciones asociados a{' '}
                <span className="font-semibold">
                  {[clinicalIdentity?.patientName.trim(), clinicalIdentity?.rut.trim()]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                . Inicia una ficha sin datos previos o restaura la identidad anterior antes de
                imprimir.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClassName('primary', 'sm')}
                  onClick={startFreshWithCurrentIdentity}
                >
                  Iniciar ficha sin datos previos
                </button>
                <button
                  type="button"
                  className={buttonClassName('outline', 'sm')}
                  onClick={restoreClinicalIdentity}
                >
                  Restaurar identidad anterior
                </button>
                {hasGlycemiaLogIdentity(log) && (
                  <button
                    type="button"
                    className={buttonClassName('ghost', 'sm')}
                    onClick={confirmSamePerson}
                  >
                    Es la misma persona
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="sm:col-span-3">
            <TextField
              id="glycemia-insulin"
              label="Dosis de insulinoterapia"
              value={log.insulinotherapy}
              onChange={value => updateClinical('insulinotherapy', value)}
            />
          </div>
        </div>
        <label className="mt-3 flex items-center gap-2 text-xs font-semibold text-slate-600">
          <input
            type="checkbox"
            checked={log.showGoals}
            onChange={event => updateLayout('showGoals', event.target.checked)}
          />{' '}
          Metas metabólicas
        </label>
        {log.showGoals && (
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {GLYCEMIA_LOG_GOALS.map(goal => (
              <TextField
                key={goal.id}
                id={`glycemia-goal-${goal.id}`}
                label={goal.label}
                value={log.goals[goal.id] ?? ''}
                onChange={value => updateClinical('goals', { ...log.goals, [goal.id]: value })}
              />
            ))}
          </div>
        )}
      </ToolSection>
      <ToolSection title="Planilla de registro">
        <div className="mb-2 flex flex-wrap items-end gap-2">
          <div>
            <label
              htmlFor="glycemia-rows"
              className="mb-1 block text-xs font-semibold text-slate-600"
            >
              Filas
            </label>
            <input
              id="glycemia-rows"
              className="hhr-field w-24"
              type="number"
              min={1}
              max={GLYCEMIA_LOG_MAX_ROWS}
              step={1}
              value={rowInput}
              aria-invalid={!validRowCount}
              onChange={event => {
                const value = event.target.value;
                setRowInput(value);
                const count = Number(value);
                if (Number.isInteger(count) && count >= 1 && count <= GLYCEMIA_LOG_MAX_ROWS)
                  updateLayout('rowCount', count);
              }}
            />
          </div>
          <button
            type="button"
            onClick={addColumn}
            disabled={log.columns.length >= GLYCEMIA_LOG_MAX_COLUMNS}
            className={buttonClassName('outline', 'sm')}
          >
            <Plus size={14} aria-hidden="true" /> Agregar columna
          </button>
          {!validRowCount && (
            <span role="alert" className="text-xs text-amber-800">
              Ingresa entre 1 y {GLYCEMIA_LOG_MAX_ROWS} filas.
            </span>
          )}
        </div>
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table
            className="w-full table-fixed border-collapse text-xs"
            style={{ minWidth: `${log.columns.length * 128 + 280}px` }}
          >
            <thead className="bg-slate-100">
              <tr>
                <th scope="col" className="w-[12%] border border-slate-200 p-2">
                  Fecha
                </th>
                {log.columns.map((column, index) => (
                  <th scope="col" key={column.id} className="border border-slate-200 p-1">
                    <div className="flex items-center gap-1">
                      <input
                        aria-label={`Horario ${index + 1}`}
                        className="hhr-field min-w-0 flex-1 px-1 text-xs"
                        value={column.label}
                        onChange={event =>
                          updateLayout(
                            'columns',
                            log.columns.map(item =>
                              item.id === column.id ? { ...item, label: event.target.value } : item
                            )
                          )
                        }
                      />
                      <button
                        type="button"
                        className={buttonClassName('ghost', 'icon', 'shrink-0 text-slate-500')}
                        aria-label={`Eliminar columna ${column.label || index + 1}`}
                        onClick={() =>
                          updateLayout(
                            'columns',
                            log.columns.filter(item => item.id !== column.id)
                          )
                        }
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </th>
                ))}
                <th scope="col" className="w-[20%] border border-slate-200 p-2">
                  Notas
                </th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: log.rowCount }, (_, row) => (
                <tr key={row}>
                  {[{ id: 'date', label: 'Fecha' }, ...log.columns].map(column => (
                    <td key={column.id} className="border border-slate-200 p-0">
                      <input
                        aria-label={`${column.label || 'Control'}, fila ${row + 1}`}
                        className="w-full min-w-0 bg-transparent p-1.5 text-center focus:bg-medical-50 focus:outline-medical-600"
                        autoComplete="off"
                        value={log.readings[row]?.[column.id] ?? ''}
                        onChange={event => updateReading(row, column.id, event.target.value)}
                      />
                    </td>
                  ))}
                  {row === 0 && (
                    <td rowSpan={log.rowCount} className="border border-slate-200 align-top">
                      <textarea
                        aria-label="Notas"
                        className="w-full resize-y bg-transparent p-2 focus:bg-medical-50 focus:outline-medical-600"
                        rows={Math.min(log.rowCount, 8)}
                        value={log.notes}
                        onChange={event => updateClinical('notes', event.target.value)}
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {printBlocked && (
          <p role="alert" className="mt-2 text-xs font-medium text-amber-800">
            El navegador bloqueó la pestaña de impresión. Permite ventanas emergentes para este
            sitio.
          </p>
        )}
      </ToolSection>
    </ToolFrame>
  );
};
