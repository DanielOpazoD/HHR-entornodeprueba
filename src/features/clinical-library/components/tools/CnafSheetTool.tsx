import React, { useState } from 'react';
import { Wind } from 'lucide-react';
import { useDraftValue } from '@/hooks/useChangedOnRender';
import { NursingSheetPreview } from '@/components/shared/NursingSheetPreview';
import { buildCnafSheet, CNAF_TITLE, type CnafPatient } from '../../controllers/cnafSheetPrint';
import { useClinicalFormPatients, useClinicalFormSession } from './forms/useClinicalFormSession';
import { SelectField } from './ToolField';
import { ToolFrame, type ToolComponentProps } from './ToolFrame';

export const CnafSheet = ({
  patient,
  children,
}: {
  patient: CnafPatient;
  children?: React.ReactNode;
}) => {
  // Scoped to this patient. Keep ticks when a diagnosis edit rebuilds the print frame.
  const marks = React.useRef(new Map<string, string>());
  const connectCriteria = (sheet: HTMLElement) => {
    const boxes = sheet.querySelectorAll<HTMLInputElement>('.cabrini input');
    boxes.forEach(box => {
      box.checked = marks.current.get(box.name) === box.value;
      box.onchange = () => {
        if (box.checked) marks.current.set(box.name, box.value);
        else marks.current.delete(box.name);
        boxes.forEach(other => {
          if (other !== box && other.name === box.name) other.checked = false;
        });
      };
    });
  };
  const [includeReference, setIncludeReference] = useState(true);
  const [diagnosis, setDiagnosis] = useDraftValue(patient.diagnosis);
  return (
    <NursingSheetPreview
      title="Vista previa de CNAF"
      onPreviewReady={connectCriteria}
      overflowHint="La identificación y el diagnóstico superan una página. Abrevia el diagnóstico de impresión para que quepan los controles."
      html={buildCnafSheet({ ...patient, diagnosis }, includeReference)}
    >
      {children}
      <label className="min-w-48 flex-1 text-xs font-semibold text-slate-600">
        Diagnóstico para impresión
        <input
          type="text"
          className="hhr-field mt-1 font-normal"
          autoComplete="off"
          value={diagnosis}
          onChange={event => setDiagnosis(event.target.value)}
        />
      </label>
      <label className="flex h-9 items-center gap-2 text-xs font-semibold text-slate-700">
        <input
          type="checkbox"
          checked={includeReference}
          onChange={event => setIncludeReference(event.target.checked)}
        />
        Incluir Cabrini y ROX
      </label>
    </NursingSheetPreview>
  );
};

export const CnafSheetTool: React.FC<ToolComponentProps> = props => {
  const { sessionKey } = useClinicalFormSession();
  return <CnafSelector key={sessionKey} {...props} />;
};

const CnafSelector: React.FC<ToolComponentProps> = ({ onBack, onClose, onMinimize }) => {
  const options = useClinicalFormPatients();
  const [key, setKey] = useState('');
  const values = options.find(option => option.key === key)?.values;
  const missing = key !== '' && !values;
  const selector = (
    <div className="w-full min-w-0 sm:w-80">
      <SelectField
        id="cnaf-patient"
        label="Desde el censo"
        value={key}
        onChange={setKey}
        options={[
          { value: '', label: 'Imprimir sin identificación' },
          ...(missing ? [{ value: key, label: 'Paciente ya no disponible' }] : []),
          ...options.map(option => ({ value: option.key, label: option.label })),
        ]}
      />
    </div>
  );
  return (
    <ToolFrame
      title={CNAF_TITLE + ' (CNAF)'}
      testId="library-tool-registro-cnaf"
      icon={<Wind size={16} aria-hidden="true" />}
      onBack={onBack}
      onClose={onClose}
      onMinimize={onMinimize}
    >
      {missing ? (
        <>
          {selector}
          <p role="alert" className="mt-3 text-sm text-amber-800">
            El paciente cambió o salió del censo. Vuelve a seleccionarlo antes de imprimir.
          </p>
        </>
      ) : (
        <CnafSheet
          key={key}
          patient={{
            name: String(values?.paciente_nombre_completo ?? ''),
            rut: String(values?.paciente_rut ?? ''),
            age: String(values?.paciente_edad_texto ?? ''),
            diagnosis: String(
              values?.diagnostico_texto || values?.diagnostico_cie10_descripcion || ''
            ),
          }}
        >
          {selector}
        </CnafSheet>
      )}
    </ToolFrame>
  );
};
