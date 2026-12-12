import { PROCEDENCIA_OPTIONS, FONASA_LEVELS } from './examCategories';

interface ExamMetadataProps {
  procedencia: string;
  prevision: string;
  onProcedenciaChange: (value: string) => void;
  onPrevisionChange: (value: string) => void;
}

const PaperOption = ({ text, checked }: { text: string; checked: boolean }) => (
  <span className="flex items-center gap-1">
    {text}
    <span className="flex size-3 items-center justify-center border border-slate-900 text-[10px] font-bold leading-none">
      {checked && 'X'}
    </span>
  </span>
);

export const ExamMetadata = ({
  procedencia,
  prevision,
}: Pick<ExamMetadataProps, 'procedencia' | 'prevision'>) => (
  <div className="mb-0.5 flex items-start justify-between gap-4 text-[9px] font-medium">
    <div className="flex items-center gap-2">
      <strong className="text-[10px]">PROCEDENCIA:</strong>
      <div className="grid grid-cols-3 gap-x-3 gap-y-0.5">
        {PROCEDENCIA_OPTIONS.map(value => (
          <PaperOption key={value} text={value} checked={procedencia === value} />
        ))}
      </div>
    </div>
    <div className="flex items-start gap-2">
      <strong className="text-[10px]">PREVISION:</strong>
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <strong>FONASA:</strong>
          {FONASA_LEVELS.map(level => (
            <PaperOption key={level} text={level} checked={prevision === `FONASA ${level}`} />
          ))}
        </div>
        <div className="flex items-center gap-3">
          {prevision === 'PARTICULAR' && <strong>PARTICULAR</strong>}
          <PaperOption text="ISAPRE" checked={prevision === 'ISAPRE'} />
          <PaperOption text="PRAIS" checked={prevision === 'PRAIS'} />
        </div>
      </div>
    </div>
  </div>
);

export const ExamMetadataSelectors = ({
  procedencia,
  prevision,
  onProcedenciaChange,
  onPrevisionChange,
}: ExamMetadataProps) => (
  <>
    <label className="lab-field">
      Procedencia
      <select value={procedencia} onChange={event => onProcedenciaChange(event.target.value)}>
        {PROCEDENCIA_OPTIONS.map(value => (
          <option key={value}>{value}</option>
        ))}
      </select>
    </label>
    <label className="lab-field">
      Previsión
      <select value={prevision} onChange={event => onPrevisionChange(event.target.value)}>
        <option value="FONASA">FONASA</option>
        {FONASA_LEVELS.map(level => (
          <option key={level}>FONASA {level}</option>
        ))}
        <option value="ISAPRE">Isapre</option>
        <option value="PARTICULAR">Particular</option>
        <option value="PRAIS">PRAIS</option>
      </select>
    </label>
  </>
);
