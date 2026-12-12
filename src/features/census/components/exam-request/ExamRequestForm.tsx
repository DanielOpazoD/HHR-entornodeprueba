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
import { ExamCheckbox } from './ExamCheckbox';
import { ExamFormHeader } from './ExamFormHeader';
import { ExamPatientInfo } from './ExamPatientInfo';
import { ExamMetadata, ExamMetadataSelectors } from './ExamMetadata';
import type { ExamPlacement } from './ExamSigningControls';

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
