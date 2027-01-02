import React, { useState } from 'react';
import { Mail, Printer } from 'lucide-react';
import type { LibraryPatientOption } from '../../domain/libraryCatalogTypes';
import {
  TRANSFER_COVER_CONTENTS,
  emptyTransferCover,
  formatCoverDate,
  isTransferCoverPrintable,
  normalizeCoverDateInput,
  type CoverPaper,
  type TransferCoverData,
} from '../../domain/transferCover';
import {
  escapeHtml,
  printHtmlDocument,
  type PrintHtmlOutcome,
  type PrintableHtmlDocument,
} from '../../services/printHtmlDocument';
import { SegmentedControl, SelectField, TextField, ToolSection } from './ToolField';
import { ToolFrame, type ToolComponentProps } from './ToolFrame';
import { ToolReplaceConfirmDialog } from './ToolReplaceConfirmDialog';
import { useToolDirtyGuard } from './useToolDirtyGuard';

const PAGE_SIZE: Record<TransferCoverData['paper'], string> = {
  oficio: 'legal landscape',
  carta: 'letter landscape',
};

const COVER_PRINT_STYLES = (paper: TransferCoverData['paper']): string => `
@page { size: ${PAGE_SIZE[paper]}; margin: 14mm 16mm; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { display: flex; flex-direction: column; height: 100vh; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 24px; border-bottom: 2px solid #0369a1; padding-bottom: 10px; }
.brand { display: flex; align-items: center; gap: 14px; }
.brand img { height: 52px; width: auto; }
.brand .name { font-size: 15px; font-weight: 700; letter-spacing: 0.02em; }
.brand .service { font-size: 12px; color: #475569; margin-top: 2px; }
.kind { font-size: 28px; font-weight: 800; letter-spacing: 0.14em; color: #0369a1; text-transform: uppercase; }
.patient { flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center; gap: 10px; }
.patient .label { font-size: 12px; letter-spacing: 0.24em; text-transform: uppercase; color: #64748b; }
.patient .name { font-size: 46px; font-weight: 800; line-height: 1.1; max-width: 90%; }
.patient .rut { font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums; color: #1e293b; }
.patient .meta { font-size: 14px; color: #475569; margin-top: 4px; }
.grid { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px 24px; border-top: 1px solid #cbd5e1; padding-top: 12px; }
.field .k { font-size: 10px; letter-spacing: 0.18em; text-transform: uppercase; color: #64748b; }
.field .v { font-size: 15px; font-weight: 600; margin-top: 2px; min-height: 20px; }
.contents { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px 16px; margin-top: 4px; }
.contents .item { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #1e293b; }
.contents .box { width: 14px; height: 14px; border: 1.5px solid #334155; border-radius: 3px; flex: none; }
.foot { display: flex; justify-content: space-between; font-size: 10px; color: #94a3b8; margin-top: 10px; }
`;

const coverField = (label: string, value: string): string =>
  `<div class="field"><div class="k">${escapeHtml(label)}</div><div class="v">${escapeHtml(value)}</div></div>`;

/** A bare number is years; a stored age with its own unit ("29d", "2a 4m") prints as written. */
const coverAge = (age: string): string => (/^\d+$/.test(age) ? `${age} años` : age);

export const buildTransferCoverDocument = (cover: TransferCoverData): PrintableHtmlDocument => {
  const contents = TRANSFER_COVER_CONTENTS.map(
    item => `<div class="item"><span class="box"></span>${escapeHtml(item)}</div>`
  ).join('');
  const meta = [
    cover.age.trim() ? escapeHtml(coverAge(cover.age.trim())) : '',
    cover.bedId.trim() ? `Cama ${escapeHtml(cover.bedId.trim())}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title: `Traslado · ${cover.patientName.trim()}`,
    styles: COVER_PRINT_STYLES(cover.paper),
    body: `<div class="sheet">
  <div class="top">
    <div class="brand">
      <img src="/images/logos/logo_HHR.png" alt="" />
      <div><div class="name">Hospital Hanga Roa</div><div class="service">${escapeHtml(cover.origin)}</div></div>
    </div>
    <div class="kind">Traslado</div>
  </div>
  <div class="patient">
    <div class="label">Paciente</div>
    <div class="name">${escapeHtml(cover.patientName.trim())}</div>
    <div class="rut">RUT ${escapeHtml(cover.rut.trim())}</div>
    ${meta ? `<div class="meta">${meta}</div>` : ''}
  </div>
  <div class="grid">
    ${coverField('Destino', cover.destination)}
    ${coverField('Fecha de ingreso a Hospital Hanga Roa', formatCoverDate(cover.admissionDate))}
    ${coverField('Responsable del envío', '')}
    <div class="contents">${contents}</div>
  </div>
  <div class="foot"><span>Documentación confidencial del paciente. Entregar únicamente al equipo receptor.</span><span>Hospital Hanga Roa</span></div>
</div>`,
  };
};

const MANUAL_ENTRY = '';

const hasTransferCoverData = (cover: TransferCoverData): boolean => {
  const empty = emptyTransferCover();
  return (
    Boolean(cover.patientName.trim()) ||
    Boolean(cover.rut.trim()) ||
    Boolean(cover.age.trim()) ||
    Boolean(cover.bedId.trim()) ||
    Boolean(cover.admissionDate.trim()) ||
    cover.destination !== empty.destination ||
    cover.origin !== empty.origin ||
    cover.paper !== empty.paper
  );
};

export const PRINT_ACTION_CLASS =
  'inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-semibold text-white transition-colors hover:bg-primary-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-slate-300';

export const TransferCoverTool: React.FC<ToolComponentProps> = ({
  onBack,
  onClose,
  onMinimize,
  patients,
  onDirtyChange,
}) => {
  const [cover, setCover] = useState<TransferCoverData>(emptyTransferCover);
  const [selectedBed, setSelectedBed] = useState<string>(MANUAL_ENTRY);
  const [pendingBed, setPendingBed] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PrintHtmlOutcome | null>(null);

  const dirty = hasTransferCoverData(cover);
  useToolDirtyGuard(dirty, onDirtyChange);

  const update = <K extends keyof TransferCoverData>(key: K, value: TransferCoverData[K]): void =>
    setCover(previous => ({ ...previous, [key]: value }));

  const applyPatientSelection = (bedId: string): void => {
    setSelectedBed(bedId);
    setPendingBed(null);
    setOutcome(null);
    if (bedId === MANUAL_ENTRY) {
      setCover(emptyTransferCover());
      return;
    }
    const patient: LibraryPatientOption | undefined = patients.find(item => item.bedId === bedId);
    if (!patient) return;
    setCover({
      ...emptyTransferCover(),
      patientName: patient.patientName,
      rut: patient.rut,
      age: patient.age,
      bedId: patient.bedId,
      admissionDate: normalizeCoverDateInput(patient.admissionDate),
    });
  };

  const selectPatient = (bedId: string): void => {
    if (bedId === selectedBed) return;
    if (dirty) {
      setPendingBed(bedId);
      return;
    }
    applyPatientSelection(bedId);
  };

  const printable = isTransferCoverPrintable(cover) && pendingBed === null;
  const print = (): void => {
    if (!printable) return;
    setOutcome(printHtmlDocument(buildTransferCoverDocument(cover)));
  };

  return (
    <ToolFrame
      title="Carátula de sobre de traslado"
      icon={<Mail size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
      testId="library-tool-transfer-cover"
      action={
        <button
          type="button"
          onClick={print}
          disabled={!printable}
          className={PRINT_ACTION_CLASS}
          data-testid="transfer-cover-print"
        >
          <Printer size={14} aria-hidden="true" />
          Imprimir
        </button>
      }
    >
      {pendingBed !== null && (
        <ToolReplaceConfirmDialog
          idPrefix="transfer-cover"
          title="Reemplazar los datos de la carátula"
          description={
            <>
              Se limpiarán los datos ingresados para cargar{' '}
              {pendingBed ? 'el paciente seleccionado' : 'un ingreso manual vacío'} y evitar mezclar
              pacientes.
            </>
          }
          confirmLabel="Reemplazar datos"
          onKeep={() => setPendingBed(null)}
          onConfirm={() => applyPatientSelection(pendingBed)}
          containerClassName="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3"
          titleClassName="text-[12.5px] font-bold text-amber-900"
          descriptionClassName="mt-1 text-[11.5px] text-amber-800"
          actionsClassName="mt-2.5 flex flex-wrap gap-2"
          keepButtonClassName="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          confirmButtonClassName="rounded-md bg-amber-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-amber-800"
        />
      )}
      <ToolSection title="Paciente">
        <SelectField
          id="cover-patient"
          label="Desde el censo"
          value={selectedBed}
          onChange={selectPatient}
          options={[
            { value: MANUAL_ENTRY, label: 'Escribir manualmente' },
            ...patients.map(patient => ({ value: patient.bedId, label: patient.label })),
          ]}
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <div className="col-span-2">
            <TextField
              id="cover-name"
              label="Nombre y apellidos"
              value={cover.patientName}
              onChange={value => update('patientName', value)}
              autoCapitalize="words"
            />
          </div>
          <TextField
            id="cover-rut"
            label="RUT"
            value={cover.rut}
            onChange={value => update('rut', value)}
            placeholder="12.345.678-9"
          />
          <TextField
            id="cover-age"
            label="Edad"
            value={cover.age}
            onChange={value => update('age', value)}
            placeholder="65"
          />
        </div>
      </ToolSection>

      <ToolSection title="Traslado">
        <div className="grid grid-cols-2 gap-2">
          <TextField
            id="cover-destination"
            label="Destino"
            value={cover.destination}
            onChange={value => update('destination', value)}
          />
          <TextField
            id="cover-admission-date"
            label="Fecha de ingreso a Hospital Hanga Roa"
            type="date"
            value={cover.admissionDate}
            onChange={value => update('admissionDate', value)}
          />
          <div className="col-span-2">
            <TextField
              id="cover-origin"
              label="Origen"
              value={cover.origin}
              onChange={value => update('origin', value)}
            />
          </div>
          <div className="col-span-2">
            <SegmentedControl
              label="Papel (horizontal)"
              value={cover.paper}
              onChange={(value: CoverPaper) => update('paper', value)}
              options={[
                { value: 'oficio', label: 'Oficio' },
                { value: 'carta', label: 'Carta' },
              ]}
            />
          </div>
        </div>
      </ToolSection>

      <ToolSection title="Vista previa">
        <div
          data-testid="transfer-cover-preview"
          className="rounded-lg border border-slate-200 bg-white p-4 text-center"
        >
          <p className="text-[10px] uppercase tracking-[0.2em] text-slate-400">Traslado</p>
          <p className="mt-2 truncate text-[22px] font-extrabold leading-tight text-slate-900">
            {cover.patientName.trim() || '—'}
          </p>
          <p className="mt-1 text-[14px] font-semibold tabular-nums text-slate-700">
            {cover.rut.trim() ? `RUT ${cover.rut.trim()}` : 'RUT —'}
          </p>
          <p className="mt-3 text-[11px] text-slate-500">
            {cover.destination.trim() || '—'} · {TRANSFER_COVER_CONTENTS.length} casillas de
            contenido
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Ingreso a Hospital Hanga Roa: {formatCoverDate(cover.admissionDate) || '—'}
          </p>
        </div>
        {outcome === 'blocked' && (
          <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-800">
            El navegador bloqueó la pestaña de impresión. Permite ventanas emergentes para este
            sitio.
          </p>
        )}
      </ToolSection>
    </ToolFrame>
  );
};
