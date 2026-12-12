// @vitest-environment jsdom
import { ExamCheckbox } from '@/features/census/components/exam-request/ExamCheckbox';
import { ExamFormHeader } from '@/features/census/components/exam-request/ExamFormHeader';
import {
  ExamMetadata,
  ExamMetadataSelectors,
} from '@/features/census/components/exam-request/ExamMetadata';
import { ExamPatientInfo } from '@/features/census/components/exam-request/ExamPatientInfo';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

describe('ExamCheckbox', () => {
  describe('ExamCheckbox', () => {
    const defaultProps = {
      exam: 'HEMOGRAMA',
      categoryTitle: 'HEMATOLOGIA',
      isSelected: false,
      onToggle: vi.fn(),
    };

    describe('Rendering', () => {
      it('should render exam name', () => {
        render(<ExamCheckbox {...defaultProps} />);

        expect(screen.getByText('HEMOGRAMA')).toBeInTheDocument();
      });

      it('should not show X mark when not selected', () => {
        render(<ExamCheckbox {...defaultProps} isSelected={false} />);

        expect(screen.queryByText('X')).not.toBeInTheDocument();
      });

      it('should show X mark when selected', () => {
        render(<ExamCheckbox {...defaultProps} isSelected={true} />);

        expect(screen.getByText('X')).toBeInTheDocument();
      });

      it('should expose the exam as an accessible checkbox', () => {
        render(<ExamCheckbox {...defaultProps} isSelected={true} />);

        const checkbox = screen.getByRole('checkbox', { name: 'HEMOGRAMA' });
        expect(checkbox).toBeChecked();
      });
    });

    describe('Interaction', () => {
      it('should call onToggle with correct examKey when clicked', () => {
        const onToggle = vi.fn();
        render(<ExamCheckbox {...defaultProps} onToggle={onToggle} />);

        fireEvent.click(screen.getByText('HEMOGRAMA'));

        expect(onToggle).toHaveBeenCalledTimes(1);
        expect(onToggle).toHaveBeenCalledWith('HEMATOLOGIA|HEMOGRAMA');
      });

      it('should work with different category and exam combinations', () => {
        const onToggle = vi.fn();
        render(
          <ExamCheckbox
            exam="GLICEMIA"
            categoryTitle="BIOQUIMICA"
            isSelected={false}
            onToggle={onToggle}
          />
        );

        fireEvent.click(screen.getByText('GLICEMIA'));

        expect(onToggle).toHaveBeenCalledWith('BIOQUIMICA|GLICEMIA');
      });
    });

    describe('Visual States', () => {
      it('should have cursor-pointer class for interactivity', () => {
        const { container } = render(<ExamCheckbox {...defaultProps} />);

        const wrapper = container.firstChild as HTMLElement;
        expect(wrapper.className).toContain('cursor-pointer');
      });

      it('should have hover styles class', () => {
        const { container } = render(<ExamCheckbox {...defaultProps} />);

        const wrapper = container.firstChild as HTMLElement;
        expect(wrapper.className).toContain('hover:bg-slate-50');
      });
    });
  });
});

describe('ExamFormHeader', () => {
  describe('ExamFormHeader', () => {
    describe('Institutional Branding', () => {
      it('should render Hospital Hanga Roa name', () => {
        render(<ExamFormHeader />);

        expect(screen.getByText('Hospital Hanga Roa')).toBeInTheDocument();
      });

      it('should render Unidad de Laboratorio subtitle', () => {
        render(<ExamFormHeader />);

        expect(screen.getByText('Unidad de Laboratorio')).toBeInTheDocument();
      });

      it('should render form title', () => {
        render(<ExamFormHeader />);

        expect(screen.getByText('Solicitud de Exámenes de Laboratorio')).toBeInTheDocument();
      });

      it('should render Red Salud Oriente', () => {
        render(<ExamFormHeader />);

        expect(screen.getByText('Red Salud Oriente')).toBeInTheDocument();
      });
    });

    describe('Logo Images', () => {
      it('should render HHR logo', () => {
        render(<ExamFormHeader />);

        const hhrLogo = screen.getByAltText('Logo HHR');
        expect(hhrLogo).toBeInTheDocument();
        expect(hhrLogo).toHaveAttribute('src', '/images/logos/logo_HHR.svg');
      });

      it('should render SSMO logo', () => {
        render(<ExamFormHeader />);

        const ssmoLogo = screen.getByAltText('Logo SSMO');
        expect(ssmoLogo).toBeInTheDocument();
        expect(ssmoLogo).toHaveAttribute('src', '/images/logos/logo_SSMO.jpg');
      });
    });

    describe('Layout', () => {
      it('should have flex layout', () => {
        const { container } = render(<ExamFormHeader />);

        const header = container.firstChild as HTMLElement;
        expect(header.className).toContain('flex');
        expect(header.className).toContain('justify-between');
      });

      it('should have bottom border', () => {
        const { container } = render(<ExamFormHeader />);

        const header = container.firstChild as HTMLElement;
        expect(header.className).toContain('border-b-2');
      });
    });
  });
});

describe('ExamMetadata', () => {
  describe('ExamMetadata', () => {
    const defaultProps = {
      procedencia: 'Hospitalización',
      prevision: 'FONASA B',
      onProcedenciaChange: vi.fn(),
      onPrevisionChange: vi.fn(),
    };

    describe('Procedencia Section', () => {
      it('should render PROCEDENCIA label', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('PROCEDENCIA:')).toBeInTheDocument();
      });

      it('should render all procedencia options', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('Infantil')).toBeInTheDocument();
        expect(screen.getByText('Adulto')).toBeInTheDocument();
        expect(screen.getByText('Maternal')).toBeInTheDocument();
        expect(screen.getByText('Policlínico')).toBeInTheDocument();
        expect(screen.getByText('Hospitalización')).toBeInTheDocument();
        expect(screen.getByText('Urgencia')).toBeInTheDocument();
      });

      it('should call onProcedenciaChange when an option is selected', () => {
        const onProcedenciaChange = vi.fn();
        render(
          <ExamMetadataSelectors {...defaultProps} onProcedenciaChange={onProcedenciaChange} />
        );

        fireEvent.change(screen.getByRole('combobox', { name: 'Procedencia' }), {
          target: { value: 'Urgencia' },
        });

        expect(onProcedenciaChange).toHaveBeenCalledWith('Urgencia');
      });
    });

    describe('Prevision Section', () => {
      it('should render PREVISION label', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('PREVISION:')).toBeInTheDocument();
      });

      it('should render FONASA label', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('FONASA:')).toBeInTheDocument();
      });

      it('should render all FONASA levels', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('A')).toBeInTheDocument();
        expect(screen.getByText('B')).toBeInTheDocument();
        expect(screen.getByText('C')).toBeInTheDocument();
        expect(screen.getByText('D')).toBeInTheDocument();
      });

      it('should render ISAPRE option', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('ISAPRE')).toBeInTheDocument();
      });

      it('should render PRAIS option', () => {
        render(<ExamMetadata {...defaultProps} />);

        expect(screen.getByText('PRAIS')).toBeInTheDocument();
      });

      it('should call onPrevisionChange when FONASA level is selected', () => {
        const onPrevisionChange = vi.fn();
        render(<ExamMetadataSelectors {...defaultProps} onPrevisionChange={onPrevisionChange} />);

        fireEvent.change(screen.getByRole('combobox', { name: 'Previsión' }), {
          target: { value: 'FONASA A' },
        });

        expect(onPrevisionChange).toHaveBeenCalledWith('FONASA A');
      });

      it('should call onPrevisionChange when PRAIS is selected', () => {
        const onPrevisionChange = vi.fn();
        render(<ExamMetadataSelectors {...defaultProps} onPrevisionChange={onPrevisionChange} />);

        fireEvent.change(screen.getByRole('combobox', { name: 'Previsión' }), {
          target: { value: 'PRAIS' },
        });

        expect(onPrevisionChange).toHaveBeenCalledWith('PRAIS');
      });
    });

    describe('Visual States', () => {
      it('prints only the selected origin and coverage, also in monochrome', () => {
        const { rerender } = render(<ExamMetadata {...defaultProps} />);
        expect(screen.getByText('Hospitalización')).toHaveTextContent('X');
        expect(screen.getByText('Urgencia')).not.toHaveTextContent('X');
        expect(screen.getByText('B')).toHaveTextContent('X');
        rerender(<ExamMetadata {...defaultProps} prevision="PARTICULAR" />);
        expect(screen.getByText('PARTICULAR')).toBeInTheDocument();
        expect(screen.getByText('PRAIS')).not.toHaveTextContent('X');
        rerender(<ExamMetadata {...defaultProps} prevision="ISAPRE" />);
        expect(screen.getByText('ISAPRE')).toHaveTextContent('X');
        expect(screen.getByText('B')).not.toHaveTextContent('X');
      });
    });
  });
});

describe('ExamPatientInfo', () => {
  describe('ExamPatientInfo', () => {
    const mockPatient: PatientData = {
      bedId: 'R1',
      patientName: 'Juan Pérez García',
      rut: '12.345.678-9',
      age: '45 años',
      birthDate: '1980-06-15',
      pathology: 'Neumonía adquirida en comunidad',
      status: PatientStatus.ESTABLE,
      admissionDate: '2026-01-01',
      insurance: 'Fonasa',
      biologicalSex: 'Masculino',
      specialty: Specialty.MEDICINA,
      admissionOrigin: 'Urgencias',
      origin: 'Residente',
      devices: [],
      isBlocked: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      hasWristband: true,
      surgicalComplication: false,
      isUPC: false,
    };

    describe('Rendering', () => {
      it('should render patient name', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        expect(screen.getByText('Juan Pérez García')).toBeInTheDocument();
      });

      it('shows only the first three given names before the surnames', () => {
        render(
          <ExamPatientInfo
            patient={{
              ...mockPatient,
              patientName: 'Ana María de los Ángeles Valentina Rosa Elena de la Fuente Pakarati',
              firstName: 'Ana María de los Ángeles Valentina Rosa Elena',
              lastName: 'de la Fuente',
              secondLastName: 'Pakarati',
            }}
          />
        );

        expect(
          screen.getByText('Ana María de los Ángeles de la Fuente Pakarati')
        ).toBeInTheDocument();
      });

      it('shows the whole name when no surname is stored', () => {
        render(
          <ExamPatientInfo
            patient={{
              ...mockPatient,
              patientName: 'Ana María Josefa Soto Rojas',
              firstName: 'Ana María Josefa Soto Rojas',
              lastName: '',
              secondLastName: '',
            }}
          />
        );

        expect(screen.getByText('Ana María Josefa Soto Rojas')).toBeInTheDocument();
      });

      it('should render patient RUT', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        expect(screen.getByText('12.345.678-9')).toBeInTheDocument();
      });

      it('should render patient pathology', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        expect(screen.getByText('Neumonía adquirida en comunidad')).toBeInTheDocument();
      });

      it('should render formatted birth date', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        // formatDateDDMMYYYY should convert 1980-06-15 to 15-06-1980
        expect(screen.getByText('15-06-1980')).toBeInTheDocument();
      });

      it('should render the census record date instead of the computer date', () => {
        render(<ExamPatientInfo patient={mockPatient} recordDate="2026-04-30" />);

        expect(screen.getByText('FECHA:')).toBeInTheDocument();
        expect(screen.getByText('30-04-2026')).toBeInTheDocument();
      });
    });

    describe('Label Display', () => {
      it('should render all field labels', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        expect(screen.getByText('NOMBRES Y APELLIDOS:')).toBeInTheDocument();
        expect(screen.getByText('RUT:')).toBeInTheDocument();
        expect(screen.getByText('FECHA DE NACIMIENTO:')).toBeInTheDocument();
        expect(screen.getByText('FECHA:')).toBeInTheDocument();
        expect(screen.getByText('DIAGNOSTICO:')).toBeInTheDocument();
      });

      it('should render FICHA label', () => {
        render(<ExamPatientInfo patient={mockPatient} />);

        expect(screen.getByText('FICHA:')).toBeInTheDocument();
      });
    });

    describe('Edge Cases', () => {
      it('should handle patient with no birth date', () => {
        const patientNoBirthDate = { ...mockPatient, birthDate: undefined };
        render(<ExamPatientInfo patient={patientNoBirthDate} />);

        // Should show dash for missing date
        expect(screen.getByText('-')).toBeInTheDocument();
      });

      it('should handle patient with empty pathology', () => {
        const patientNoPathology = { ...mockPatient, pathology: '' };
        const { container } = render(<ExamPatientInfo patient={patientNoPathology} />);

        // Component should still render without crashing
        expect(container).toBeInTheDocument();
      });
    });
  });
});
