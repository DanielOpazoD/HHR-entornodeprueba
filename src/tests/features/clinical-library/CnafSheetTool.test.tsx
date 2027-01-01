// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { CnafSheetTool } from '@/features/clinical-library/components/tools/CnafSheetTool';
import { PatientCnafDialog } from '@/features/clinical-library/PatientCnafDialog';
import type { PatientData } from '@/types/domain/patient';

import { DailyRecordMetaContext, DailyRecordBedsContext } from '@/context/dailyRecordProviderTree';

const tool = (beds: Record<string, PatientData>) => (
  <DailyRecordMetaContext
    value={{
      date: '2026-12-31',
      activeExtraBeds: [],
      bedTypeOverrides: {},
      rayenCoverageCompletedAt: '',
    }}
  >
    <DailyRecordBedsContext value={beds}>
      <CnafSheetTool onBack={vi.fn()} onClose={vi.fn()} patients={[]} />
    </DailyRecordBedsContext>
  </DailyRecordMetaContext>
);

const readSheet = () => screen.getByTitle<HTMLIFrameElement>('Vista previa de CNAF').srcdoc;
const patient: PatientData = {
  ...createEmptyPatient('R1'),
  patientName: 'Paciente <prueba>',
  clinicalEpisodeId: 'adult',
  age: '44',
  rut: '11.111.111-1',
  identityStatus: 'official',
  documentType: 'RUT',
  pathology: 'Diagnóstico & ejemplo',
};
const crib: PatientData = {
  ...patient,
  clinicalEpisodeId: 'crib',
  patientName: 'Recién nacido',
  age: '3 días',
  identityStatus: 'provisional',
  pathology: '',
};

describe('CNAF', () => {
  it('prints the selected patient only and invalidates the sheet after a change of episode', () => {
    const beds = { R1: { ...patient, clinicalCrib: crib } };
    const { rerender } = render(tool(beds));
    const choose = (pattern: RegExp) => {
      const select = screen.getByLabelText('Desde el censo');
      const option = within(select).getByRole<HTMLOptionElement>('option', { name: pattern });
      fireEvent.change(select, { target: { value: option.value } });
    };
    choose(/Paciente/);
    expect(readSheet()).toContain('Paciente &lt;prueba&gt;');
    expect(readSheet()).toContain('Diagnóstico &amp; ejemplo');
    expect(readSheet()).toContain('44 años');
    fireEvent.change(screen.getByLabelText('Diagnóstico para impresión'), {
      target: { value: 'Cambio para imprimir' },
    });
    expect(beds.R1.pathology).toBe(patient.pathology);
    expect(readSheet()).toContain('Cambio para imprimir');
    choose(/Cuna clínica/);
    expect(readSheet()).not.toContain('Cambio para imprimir');
    expect(readSheet()).not.toContain(patient.rut);
    expect(readSheet()).toContain('3 días');
    rerender(tool({ R1: { ...patient, clinicalCrib: { ...crib, clinicalEpisodeId: 'new' } } }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTitle('Vista previa de CNAF')).toBeNull();
  });

  it('also omits the maternal document in the individual clinical documents workspace', () => {
    render(<PatientCnafDialog patient={crib} date="2026-12-31" onClose={vi.fn()} />);
    expect(readSheet()).toContain(crib.patientName);
    expect(readSheet()).not.toContain(patient.rut);
  });
});
