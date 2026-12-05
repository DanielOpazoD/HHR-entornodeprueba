// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CudyrUpcAnalysisSection } from '@/features/analytics/components/internal/CudyrUpcAnalysisSection';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import type { PatientData } from '@/types/domain/patient';

const buildPatient = (bedId: string, isUPC: boolean): PatientData =>
  ({
    bedId,
    patientName: `Paciente ${bedId}`,
    isBlocked: false,
    admissionDate: '2026-03-09',
    admissionTime: '10:00',
    isUPC,
    upcChecklist: isUPC
      ? {
          uciCriteria: [],
          utiCriteria: ['uti_mon_cardiaca'],
          classification: 'UPC_UTI',
          evaluatedAt: '2026-03-10T02:00:00.000Z',
        }
      : undefined,
    cudyr: {
      changeClothes: 3,
      mobilization: 3,
      feeding: 1,
      elimination: 0,
      psychosocial: 0,
      surveillance: 0,
      vitalSigns: 3,
      fluidBalance: 3,
      oxygenTherapy: 3,
      airway: 3,
      proInterventions: 0,
      skinCare: 0,
      pharmacology: 0,
      invasiveElements: 0,
    },
  }) as PatientData;

const record = {
  date: '2026-03-10',
  beds: {
    R1: buildPatient('R1', false),
    R2: buildPatient('R2', true),
    H1C1: buildPatient('H1C1', false),
  },
  discharges: [],
  transfers: [],
  cma: [],
} as DailyRecord;

describe('CudyrUpcAnalysisSection', () => {
  it('explains the bed-versus-clinical-complexity comparison and renders its cohorts', () => {
    render(<CudyrUpcAnalysisSection records={[record]} />);

    expect(screen.getByTestId('cudyr-upc-analysis')).toBeInTheDocument();
    expect(screen.getByText('Análisis CUDYR y uso de camas críticas')).toBeInTheDocument();
    expect(screen.getAllByText('R1–R4 ocupadas').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('R1–R4 sin registro UPC').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Complejidad CUDYR por cohorte')).toBeInTheDocument();
    expect(screen.getAllByText('UPC–UTI').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('cudyr-care-levels')).toBeInTheDocument();
    expect(screen.getByText('Clasificación CUDYR por nivel de cuidado')).toBeInTheDocument();
    expect(screen.getByText('A1 · A2 · A3 · B1 · B2')).toBeInTheDocument();
    expect(screen.getByText('B3 · C1 · C2')).toBeInTheDocument();
    expect(screen.getByText('C3 · D1 · D2 · D3')).toBeInTheDocument();
    expect(screen.getByText('Nivel de cuidado en observaciones UPC')).toBeInTheDocument();
    expect(screen.getByText('Nivel de cuidado sin registro UPC, por cama')).toBeInTheDocument();
    expect(screen.getByText('Calificados UPC–UTI por criterios HHR')).toBeInTheDocument();
    expect(screen.getByText('Calificados UPC–UCI por criterios HHR')).toBeInTheDocument();
    expect(screen.getAllByText('UPC histórico sin desglose').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('100.0%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Detalle nocturno por fecha')).toBeInTheDocument();
    expect(screen.getByText('10-03-2026')).toBeInTheDocument();
  });

  it('shows an explicit empty state when the range has no eligible observations', () => {
    render(<CudyrUpcAnalysisSection records={[]} />);

    expect(screen.getByText('Sin evaluaciones CUDYR analizables')).toBeInTheDocument();
  });

  it('reports UPC observations excluded because they have no patient identity', () => {
    const anonymousUpc = {
      ...buildPatient('R3', true),
      patientName: '',
      rut: '',
    } as PatientData;
    const recordWithAnonymous = {
      ...record,
      beds: { ...record.beds, R3: anonymousUpc },
    } as DailyRecord;

    render(<CudyrUpcAnalysisSection records={[recordWithAnonymous]} />);

    expect(
      screen.getByText(
        'Se excluyeron 1 observaciones UPC sin nombre ni documento de identidad. No participan en totales, porcentajes ni tablas.'
      )
    ).toBeInTheDocument();
  });
});
