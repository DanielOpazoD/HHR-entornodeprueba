// @vitest-environment jsdom
import { BedReasonDialog } from '@/features/census/components/bed-manager/BedReasonDialog';
import { RadiologyPortalReceiptPreview } from '@/features/radiology/components/RadiologyPortalReceiptPreview';
import { RadiologyViewerResults } from '@/features/radiology/components/RadiologyViewerModalContent';
import type { MMRADSearchResult } from '@/features/radiology/services/mmradService';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

describe('BedReasonDialog', () => {
  describe('BedReasonDialog', () => {
    it('associates the reason label with the text input', async () => {
      const onReasonChange = vi.fn();
      render(
        <BedReasonDialog
          isOpen={true}
          onClose={vi.fn()}
          title="Bloquear cama"
          headerIconColor="text-red-600"
          reason=""
          error={null}
          onReasonChange={onReasonChange}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
          confirmLabel="Bloquear"
          confirmClassName="bg-red-600"
        />
      );

      const reasonInput = screen.getByLabelText('Motivo del Bloqueo');
      await userEvent.type(reasonInput, 'Mantencion');

      expect(onReasonChange).toHaveBeenCalled();
    });
  });
});

describe('RadiologyViewerModalContent', () => {
  const buildResult = (): MMRADSearchResult => ({
    rut: '11111111-1',
    examenes: [
      {
        nombre_examen: 'TC TORAX',
        fecha_examen: '12/04/2026 11:47',
        fecha_asignacion: '12/04/2026 12:00',
        mod: 'CT',
        estado: 'Validado',
        pdf_url: 'https://example.com/report.pdf',
        dicom_url: null,
        informe_html_url: 'https://example.com/report.html',
        portal_web_receipt_url: 'https://example.com/portal-receipt.html',
        report: {
          title: 'TOMOGRAFÍA SIMPLE DE TÓRAX',
          technique: null,
          antecedentesClinicos: null,
          findings: 'Hallazgo de prueba.',
          impression: 'Impresión de prueba.',
        },
      },
    ],
  });

  describe('RadiologyViewerModalContent', () => {
    it('shows copied state for the matching CT exam action', () => {
      const result = buildResult();

      render(
        <RadiologyViewerResults
          result={result}
          isLoading={false}
          modalities={['CT']}
          activeModTab="CT"
          filteredExams={result.examenes}
          onTabChange={vi.fn()}
          onOpenPdf={vi.fn()}
          onOpenPortalReceipt={vi.fn()}
          onCopyReport={vi.fn()}
          copiedReportExamKey="https://example.com/report.html"
        />
      );

      expect(screen.getByRole('button', { name: /copiado/i })).toBeInTheDocument();
    });

    it('delegates PDF open and copy actions for CT exams with structured reports', () => {
      const result = buildResult();
      const onOpenPdf = vi.fn();
      const onOpenPortalReceipt = vi.fn();
      const onCopyReport = vi.fn();

      render(
        <RadiologyViewerResults
          result={result}
          isLoading={false}
          modalities={['CT']}
          activeModTab="CT"
          filteredExams={result.examenes}
          onTabChange={vi.fn()}
          onOpenPdf={onOpenPdf}
          onOpenPortalReceipt={onOpenPortalReceipt}
          onCopyReport={onCopyReport}
          copiedReportExamKey={null}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Informe PDF' }));
      fireEvent.click(screen.getByRole('button', { name: /comprobante portal/i }));
      fireEvent.click(screen.getByRole('button', { name: /copiar informe/i }));

      expect(onOpenPdf).toHaveBeenCalledWith(result.examenes[0]);
      expect(onOpenPortalReceipt).toHaveBeenCalledWith(result.examenes[0]);
      expect(onCopyReport).toHaveBeenCalledWith(result.examenes[0]);
    });

    it.each([
      [
        'https://ris.mmrad.cl/group/hhangaroa/examenes?p_p_id=2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12' +
          '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12__spage=%2Fportlet_action%2Fexamen%2Fabrirestudio' +
          '&_2_WAR_ingradteleradexamenportlet_INSTANCE_Ab12_idexamen=123',
        'Universitas',
      ],
      [
        'https://ris.mmrad.cl/ingrad-ris-informehtml/UtilServlet?a=3&u=1&idexamen=123&idprestacion=0',
        'Visualizador DICOM HTML5',
      ],
    ])('opens the appropriate viewer options for %s', (dicomUrl, label) => {
      const result = buildResult();
      const onOpenDicom = vi.fn();
      const exams = [{ ...result.examenes[0], dicom_url: dicomUrl }];

      render(
        <RadiologyViewerResults
          result={{ ...result, examenes: exams }}
          isLoading={false}
          modalities={['CT']}
          activeModTab="CT"
          filteredExams={exams}
          onTabChange={vi.fn()}
          onOpenPdf={vi.fn()}
          onOpenPortalReceipt={vi.fn()}
          onOpenDicom={onOpenDicom}
          onCopyReport={vi.fn()}
          copiedReportExamKey={null}
        />
      );

      const trigger = screen.getByRole('button', { name: 'Ver imágenes' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument();
      fireEvent.click(trigger);
      const external = screen.getByRole('link', { name: label });
      expect(external).toHaveAttribute('href', dicomUrl);
      expect(external).toHaveAttribute('target', '_blank');

      fireEvent.keyDown(external, { key: 'Escape' });
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Visualizador local' }));
      expect(onOpenDicom).toHaveBeenCalledWith(exams[0]);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('marks an exam MMRAD registered with another check digit and an incomplete check', () => {
      const result = buildResult();
      const exams = [
        {
          ...result.examenes[0],
          registered_patient_id: '11111111-7',
          registered_patient_name: 'PRUEBA UNO ANA',
        },
      ];

      render(
        <RadiologyViewerResults
          result={{ ...result, examenes: exams, check_digit_search: 'partial' }}
          isLoading={false}
          modalities={['CT']}
          activeModTab="CT"
          filteredExams={exams}
          onTabChange={vi.fn()}
          onOpenPdf={vi.fn()}
          onOpenPortalReceipt={vi.fn()}
          onCopyReport={vi.fn()}
          copiedReportExamKey={null}
        />
      );

      expect(
        screen.getByText(
          /MMRAD registró este examen con el RUT 11\.111\.111-7, a nombre de PRUEBA UNO ANA, que difiere solo.*confirma que es el mismo paciente/
        )
      ).toBeInTheDocument();
      expect(screen.getByText(/No se pudo revisar si MMRAD tiene exámenes/)).toBeInTheDocument();
    });

    it('renders portal receipt in a floating preview and prints the iframe from a React button', () => {
      const focus = vi.fn();
      const print = vi.fn();

      render(
        <RadiologyPortalReceiptPreview
          title="Comprobante portal"
          html="<html><body><table><tr><td>Datos del paciente</td></tr></table></body></html>"
          onClose={vi.fn()}
        />
      );

      const iframe = screen.getByTitle(/comprobante portal web paciente/i) as HTMLIFrameElement;
      Object.defineProperty(iframe, 'contentWindow', {
        value: { focus, print },
        configurable: true,
      });

      fireEvent.click(screen.getByRole('button', { name: /imprimir/i }));

      expect(iframe).toHaveAttribute('srcdoc', expect.stringContaining('Datos del paciente'));
      expect(iframe).toHaveAttribute('sandbox', 'allow-same-origin allow-modals');
      expect(focus).toHaveBeenCalledTimes(1);
      expect(print).toHaveBeenCalledTimes(1);
    });
  });
});
