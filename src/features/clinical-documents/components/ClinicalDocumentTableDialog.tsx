/**
 * ClinicalDocumentTableDialog
 *
 * Compact popover that lets the user choose rows, columns, and
 * header presence before inserting an HTML table into the active
 * section editor.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Minus, Plus, Table2 } from 'lucide-react';

import { ClinicalDocumentPopoverActions } from './ClinicalDocumentInsertPopover';

// ---------------------------------------------------------------------------
// Table insertion controller
// ---------------------------------------------------------------------------

export interface TableInsertionConfig {
  /** Number of columns (1–10). */
  cols: number;
  /** Number of rows including header (2–20). */
  rows: number;
  /** Whether the first row is styled as a header. */
  hasHeader: boolean;
}

export const TABLE_MIN_COLS = 1;
export const TABLE_MAX_COLS = 10;
export const TABLE_MIN_ROWS = 2;
export const TABLE_MAX_ROWS = 20;

const CELL_STYLE = 'border:1px solid #cbd5e1;padding:4px 8px;vertical-align:top;font-size:12px';
const HEADER_CELL_STYLE =
  'border:1px solid #94a3b8;padding:4px 8px;background:#f1f5f9;font-weight:600;font-size:12px';
const TABLE_STYLE = 'border-collapse:collapse;width:100%;margin:8px 0;table-layout:auto';

/**
 * Builds an HTML `<table>` string ready to be inserted via `insertHTML`.
 *
 * @param config - Column/row counts and header flag.
 * @returns Complete `<table>` HTML string.
 */
export const buildClinicalDocumentTableHtml = (config: TableInsertionConfig): string => {
  const { cols, rows, hasHeader } = config;

  const clampedCols = Math.max(TABLE_MIN_COLS, Math.min(TABLE_MAX_COLS, cols));
  const clampedRows = Math.max(TABLE_MIN_ROWS, Math.min(TABLE_MAX_ROWS, rows));

  const lines: string[] = [`<table style="${TABLE_STYLE}">`];

  for (let r = 0; r < clampedRows; r++) {
    const isHeaderRow = hasHeader && r === 0;
    lines.push('  <tr>');
    for (let c = 0; c < clampedCols; c++) {
      const tag = isHeaderRow ? 'th' : 'td';
      const style = isHeaderRow ? HEADER_CELL_STYLE : CELL_STYLE;
      const placeholder = isHeaderRow ? `Col ${c + 1}` : '<br>';
      lines.push(`    <${tag} style="${style}">${placeholder}</${tag}>`);
    }
    lines.push('  </tr>');
  }

  lines.push('</table><p><br></p>');
  return lines.join('\n');
};

/**
 * Validates a table insertion config, returning an error message or null.
 */
export const validateTableConfig = (config: TableInsertionConfig): string | null => {
  if (config.cols < TABLE_MIN_COLS || config.cols > TABLE_MAX_COLS) {
    return `Columnas debe estar entre ${TABLE_MIN_COLS} y ${TABLE_MAX_COLS}`;
  }
  if (config.rows < TABLE_MIN_ROWS || config.rows > TABLE_MAX_ROWS) {
    return `Filas debe estar entre ${TABLE_MIN_ROWS} y ${TABLE_MAX_ROWS}`;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

/** Props for {@link ClinicalDocumentTableDialog}. */
interface ClinicalDocumentTableDialogProps {
  /** Called with the generated `<table>` HTML to insert. */
  onInsert: (html: string) => void;
  /** Closes the dialog without inserting. */
  onClose: () => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_COLS = 3;
const DEFAULT_ROWS = 3;
const DEFAULT_HAS_HEADER = true;

// ---------------------------------------------------------------------------
// Stepper sub-component
// ---------------------------------------------------------------------------

/** Numeric stepper with +/- buttons for table dimension selection. */
interface StepperProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}

const Stepper: React.FC<StepperProps> = ({ label, value, min, max, onChange }) => (
  <div className="flex items-center justify-between">
    <span className="text-xs text-slate-600">{label}</span>
    <div className="flex items-center gap-1.5">
      <button
        type="button"
        disabled={value <= min}
        onClick={() => onChange(value - 1)}
        className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        aria-label={`Menos ${label.toLowerCase()}`}
      >
        <Minus size={12} />
      </button>
      <span className="w-5 text-center text-sm font-medium tabular-nums">{value}</span>
      <button
        type="button"
        disabled={value >= max}
        onClick={() => onChange(value + 1)}
        className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 text-slate-500 hover:bg-slate-50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        aria-label={`Más ${label.toLowerCase()}`}
      >
        <Plus size={12} />
      </button>
    </div>
  </div>
);

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

/** Popover dialog for configuring and inserting an HTML table. */
export const ClinicalDocumentTableDialog: React.FC<ClinicalDocumentTableDialogProps> = ({
  onInsert,
  onClose,
}) => {
  const [cols, setCols] = useState(DEFAULT_COLS);
  const [rows, setRows] = useState(DEFAULT_ROWS);
  const [hasHeader, setHasHeader] = useState(DEFAULT_HAS_HEADER);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const validationError = validateTableConfig({ cols, rows, hasHeader });

  const handleInsert = useCallback(() => {
    if (validationError) return;
    const html = buildClinicalDocumentTableHtml({ cols, rows, hasHeader });
    onInsert(html);
    onClose();
  }, [cols, rows, hasHeader, validationError, onInsert, onClose]);

  return (
    <div className="absolute top-full left-0 mt-1 z-50 w-52 rounded-lg border border-slate-200 bg-white shadow-lg p-3 space-y-3 print:hidden">
      {/* Header */}
      <div className="flex items-center gap-1.5 text-slate-700">
        <Table2 size={14} />
        <span className="text-xs font-semibold">Insertar tabla</span>
      </div>

      {/* Grid config */}
      <div className="space-y-2">
        <Stepper
          label="Columnas"
          value={cols}
          min={TABLE_MIN_COLS}
          max={TABLE_MAX_COLS}
          onChange={setCols}
        />
        <Stepper
          label="Filas"
          value={rows}
          min={TABLE_MIN_ROWS}
          max={TABLE_MAX_ROWS}
          onChange={setRows}
        />
      </div>

      {/* Header toggle */}
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          checked={hasHeader}
          onChange={e => setHasHeader(e.target.checked)}
          className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
        />
        <span className="text-xs text-slate-600">Fila de encabezado</span>
      </label>

      {/* Preview hint */}
      <div className="text-[10px] text-slate-400 text-center">
        {cols} × {rows} {hasHeader ? '(con encabezado)' : ''}
      </div>

      {/* Actions */}
      <ClinicalDocumentPopoverActions
        onInsert={handleInsert}
        onClose={onClose}
        insertDisabled={!!validationError}
      />
    </div>
  );
};
