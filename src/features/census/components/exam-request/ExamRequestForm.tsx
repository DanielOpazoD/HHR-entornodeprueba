/** Each order has one set of checkboxes. The screen and paper layouts share those marks. */
import React from 'react';
import clsx from 'clsx';
import { DraggableInlineSignatureItem } from '@/components/shared/DraggableInlineSignatureItem';
import type { InlineSignatureTransform } from '@/utils/signaturePlacementUtils';
import type { PatientData } from '@/types/domain/patient';
import type { ExamRequestFreeText, ExamRequestFreeTextField } from './examRequestController';
import {
  buildExamRequestFooterFields,
  buildExamRequestFooterSection,
  buildExamRequestFormColumns,
} from './examRequestModalController';
import { ExamPatientInfo } from './ExamPatientInfo';
import { ExamMetadata, ExamMetadataSelectors } from './ExamMetadata';
import type { ExamPlacement } from './ExamSigningControls';

interface ExamCheckboxProps {
  exam: string;
  categoryTitle: string;
  isSelected: boolean;
  onToggle?: (examKey: string) => void;
}

export const ExamCheckbox = React.memo(function ExamCheckbox({
  exam,
  categoryTitle,
  isSelected,
  onToggle,
}: ExamCheckboxProps) {
  return (
    <label
      className="lab-exam flex min-w-0 cursor-pointer items-center gap-1.5 hover:bg-slate-50"
      data-selected={isSelected || undefined}
    >
      {onToggle && (
        <input
          type="checkbox"
          className="size-3.5 shrink-0 cursor-pointer accent-teal-700 print:hidden"
          checked={isSelected}
          onChange={() => onToggle(`${categoryTitle}|${exam}`)}
        />
      )}
      <span
        aria-hidden="true"
        className="hidden size-3.5 shrink-0 items-center justify-center rounded-sm border border-black text-[12px] font-bold leading-none print:flex"
      >
        {isSelected && 'X'}
      </span>
      <span>{exam}</span>
    </label>
  );
});

export const ExamFormHeader: React.FC = () => (
  <div className="flex justify-between items-center mb-0.5 border-b-2 border-slate-900 pb-0.5">
    <div className="flex gap-2 items-center">
      <img src="/images/logos/logo_HHR.svg" alt="Logo HHR" className="h-14 w-auto object-contain" />
      <div className="flex flex-col">
        <span className="text-[12px] font-black leading-none uppercase text-slate-900">
          Hospital Hanga Roa
        </span>
        <span className="text-[9px] font-bold text-slate-500 uppercase tracking-tighter">
          Unidad de Laboratorio
        </span>
      </div>
    </div>
    <h1 className="text-xl font-black tracking-tight text-slate-900 leading-none">
      Solicitud de Exámenes de Laboratorio
    </h1>
    <div className="flex gap-2 items-center">
      <div className="flex flex-col items-end">
        <span className="text-[8px] font-bold text-slate-500 uppercase tracking-tighter text-right">
          Red Salud Oriente
        </span>
      </div>
      <img
        src="/images/logos/logo_SSMO.jpg"
        alt="Logo SSMO"
        className="h-10 w-auto object-contain"
      />
    </div>
  </div>
);

interface ExamRequestFormProps {
  patient: PatientData;
  recordDate?: string;
  selectedExams: ReadonlySet<string>;
  procedencia: string;
  prevision: string;
  freeText: ExamRequestFreeText;
  onToggleExam: (examKey: string) => void;
  onProcedenciaChange: (value: string) => void;
  onPrevisionChange: (value: string) => void;
  onFreeTextChange: (field: ExamRequestFreeTextField, value: string) => void;
  active: boolean;
  printOnly: boolean;
  style?: React.CSSProperties;
  panel?: { id: string; labelledBy: string };
  signatureUrl?: string | null;
  stampUrl?: string | null;
  placement: ExamPlacement;
  onPlacementChange: (kind: keyof ExamPlacement, next: InlineSignatureTransform) => void;
  signingControls: React.ReactNode;
}

const columns = buildExamRequestFormColumns();
const immunity = buildExamRequestFooterSection();
const footerFields = buildExamRequestFooterFields();

export const ExamRequestForm: React.FC<ExamRequestFormProps> = ({
  patient,
  recordDate,
  selectedExams,
  procedencia,
  prevision,
  freeText,
  onToggleExam,
  onProcedenciaChange,
  onPrevisionChange,
  onFreeTextChange,
  active,
  printOnly,
  style,
  panel,
  signatureUrl,
  stampUrl,
  placement,
  onPlacementChange,
  signingControls,
}) => {
  const diagnosis = freeText.diagnostico ?? patient.pathology ?? '';
  const metadata = { procedencia, prevision, onProcedenciaChange, onPrevisionChange };
  const renderSection = ({ title, exams, tube, columns: printColumns }: typeof immunity) => (
    <section key={title} className="lab-section">
      <div className="lab-heading">
        <span>{title}</span>
        {tube && <span className="lab-tube">{tube}</span>}
      </div>
      <div className={clsx('lab-items', printColumns === 2 && 'lab-items-paired')}>
        {exams.map(exam => (
          <ExamCheckbox
            key={exam}
            exam={exam}
            categoryTitle={title}
            isSelected={selectedExams.has(`${title}|${exam}`)}
            onToggle={printOnly ? undefined : onToggleExam}
          />
        ))}
      </div>
    </section>
  );

  const renderAsset = (kind: keyof ExamPlacement, url: string | null | undefined, label: string) =>
    url && (
      <DraggableInlineSignatureItem
        kind={kind}
        imageUrl={url}
        alt={label}
        label={label}
        transform={placement[kind]}
        onChange={next => onPlacementChange(kind, next)}
        anchorX={kind === 'signature' ? 5 : 58}
        bounds={{ minX: -220, maxX: 320, minY: -48, maxY: 12, minHeight: 16, maxHeight: 72 }}
      />
    );

  return (
    <div
      data-testid={printOnly ? 'exam-request-copy' : 'exam-request-form'}
      id={panel?.id}
      role={panel ? 'tabpanel' : undefined}
      aria-labelledby={panel?.labelledBy}
      inert={!active}
      className={clsx(
        'exam-request-form font-sans text-slate-900',
        !active && 'hidden print:block'
      )}
      style={style}
    >
      <div className="hidden print:block">
        <ExamFormHeader />
        <ExamMetadata procedencia={procedencia} prevision={prevision} />
        <ExamPatientInfo patient={patient} recordDate={recordDate} diagnosis={diagnosis} />
      </div>

      {!printOnly && (
        <div className="lab-details print:hidden">
          <label className="lab-field">
            Diagnóstico
            <textarea
              aria-label="Diagnóstico"
              autoComplete="off"
              rows={1}
              value={diagnosis}
              placeholder="Diagnóstico para esta solicitud"
              title="Solo se modifica en esta solicitud"
              onChange={event => onFreeTextChange('diagnostico', event.target.value)}
              className="print:hidden"
            />
          </label>
          <ExamMetadataSelectors {...metadata} />
        </div>
      )}

      <div className="lab-grid">
        {columns.map(column => (
          <div className="lab-column" key={column.sections[0]?.title}>
            {column.sections.map(renderSection)}
            {column.footerLabel &&
              column.footerExams &&
              renderSection({ title: column.footerLabel, exams: column.footerExams })}
          </div>
        ))}
      </div>

      <div className="lab-footer">
        {renderSection(immunity)}
        <div className="lab-lines">
          {footerFields.map(({ label, freeText: field, lines }) =>
            field ? (
              <label key={field} className="lab-field">
                <span className="hidden print:block">{label}:</span>
                {!printOnly && (
                  <>
                    <span className="print:hidden">
                      {field === 'otros' ? 'Otros' : 'Médico tratante'}
                    </span>
                    <textarea
                      rows={lines}
                      autoComplete="off"
                      aria-label={label}
                      value={freeText[field]}
                      onChange={event => onFreeTextChange(field, event.target.value)}
                      className="print:hidden"
                    />
                  </>
                )}
                <span
                  data-testid={`exam-request-print-${field}`}
                  aria-hidden="true"
                  className="hidden print:block whitespace-pre-wrap break-words"
                  style={{ minHeight: (lines ?? 1) * 16 }}
                >
                  {freeText[field]}
                </span>
              </label>
            ) : (
              <div key={label} className="lab-signing">
                <span className="hidden print:block">{label}:</span>
                {signingControls}
                <div
                  className="lab-ink"
                  title="Arrastra para mover o usa las flechas. Cambia el tamaño desde la esquina o con + y −."
                >
                  {renderAsset('signature', signatureUrl, 'Firma')}
                  {renderAsset('stamp', stampUrl, 'Timbre')}
                  {!signatureUrl && !stampUrl && (
                    <span className="text-[11px] text-slate-500 print:hidden">
                      Espacio para firma manual
                    </span>
                  )}
                </div>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
};
