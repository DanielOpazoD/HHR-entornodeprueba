import { buildAnalysisData } from '@/features/laboratory/controllers/labAnalyticsController';
import {
  buildLabViewerModalShellModel,
  buildUniqueLabPatients,
  filterLabExamsByCategory,
  resolveInitialLabViewerRut,
  resolveLabExamFilterCategories,
  resolveLabExamIdsByDateRange,
  resolveLabExamIdsByDays,
  resolveLabExamSelectionByDateRange,
  resolveLabExamSelectionByDays,
  resolveLabViewerAnalysisErrorMessage,
  resolveLabViewerSearchErrorMessage,
  resolveSelectableLabExamIds,
  resolveSelectAllLabExamSelection,
  resolveSelectedLabAnalysisLinks,
  shouldRetryLabViewerSearchError,
  toggleLabExamSelection,
} from '@/features/laboratory/controllers/labViewerController';
import type { LabTrendGroup } from '@/types/domain/labAnalyticsTypes';
import type { LabPatient, SyslabExamDetail, SyslabExamItem } from '@/types/domain/labExamTypes';
import { describe, expect, it } from 'vitest';

describe('labAnalyticsFormatting', () => {
  const MOCK_EXAM: SyslabExamItem = {
    id: '43091284',
    link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=43091284',
    date: '06/04/2026',
    time: '13:08:43',
    patientName: 'JUAN PÉREZ',
    origin: 'HOSPITALIZADOS',
    exams: ['HEMOGRAMA', 'GLICEMIA'],
  };

  const MOCK_EXAM_2: SyslabExamItem = {
    id: '43090001',
    link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=43090001',
    date: '01/03/2026',
    time: '09:00:00',
    patientName: 'JUAN PÉREZ',
    origin: 'HOSPITALIZADOS',
    exams: ['HEMOGRAMA'],
  };

  describe('buildAnalysisData', () => {
    const examList: SyslabExamItem[] = [MOCK_EXAM, MOCK_EXAM_2];
    const details: SyslabExamDetail[] = [
      {
        url: MOCK_EXAM.link!,
        findings: [
          {
            section: 'HEMOGRAMA',
            analysis: 'HEMOGLOBINA',
            result: '14.5',
            unit: 'g/dL',
            refValue: '12.0-16.0',
          },
          {
            section: 'HEMOGRAMA',
            analysis: 'LEUCOCITOS',
            result: '7500',
            unit: 'uL',
            refValue: '4500-11000',
          },
        ],
      },
      {
        url: MOCK_EXAM_2.link!,
        findings: [
          {
            section: 'HEMOGRAMA',
            analysis: 'HEMOGLOBINA',
            result: '13.2',
            unit: 'g/dL',
            refValue: '12.0-16.0',
          },
        ],
      },
    ];

    it('creates trend groups for variables with 2+ points', () => {
      const result = buildAnalysisData(details, examList);
      const hbGroup = result.trendGroups.find((g: LabTrendGroup) =>
        Object.keys(g.variables).some(v => v === 'HEMOGLOBINA')
      );
      expect(hbGroup).toBeDefined();
      expect(hbGroup!.variables['HEMOGLOBINA']).toHaveLength(2);
    });

    it('sorts trend points chronologically', () => {
      const result = buildAnalysisData(details, examList);
      const hbGroup = result.trendGroups.find((g: LabTrendGroup) => g.variables['HEMOGLOBINA']);
      const hb = hbGroup!.variables['HEMOGLOBINA'];
      expect(hb[0].isoDate).toBe('2026-03-01');
      expect(hb[1].isoDate).toBe('2026-04-06');
    });

    it('builds comparison grid with date+time column keys', () => {
      const result = buildAnalysisData(details, examList);
      expect(result.comparison['HEMOGLOBINA']['06/04/2026 13:08'].result).toBe('14.5');
      expect(result.comparison['HEMOGLOBINA']['01/03/2026 09:00'].result).toBe('13.2');
    });

    it('includes sorted exam dates with time', () => {
      const result = buildAnalysisData(details, examList);
      expect(result.examDates).toEqual(['01/03/2026 09:00', '06/04/2026 13:08']);
    });

    it('includes reference range in trend points', () => {
      const result = buildAnalysisData(details, examList);
      const hbGroup = result.trendGroups.find((g: LabTrendGroup) => g.variables['HEMOGLOBINA']);
      expect(hbGroup!.variables['HEMOGLOBINA'][0].refMin).toBe(12);
      expect(hbGroup!.variables['HEMOGLOBINA'][0].refMax).toBe(16);
    });

    it('builds microbiology entries from qualitative culture-style findings', () => {
      const microExam: SyslabExamItem = {
        ...MOCK_EXAM,
        id: '999',
        date: '08/04/2026',
        time: '16:00:00',
        link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=999',
        exams: ['CULTIVO CORRIENTE 1.', 'ANTIBIOGRAMA EXTENDIDO 1.', 'PCR PANEL RESPIRATORIO #2.'],
      };

      const result = buildAnalysisData(
        [
          ...details,
          {
            url: microExam.link!,
            findings: [
              {
                section: 'MICROBIOLOGIA',
                analysis: 'Cultivo',
                result: 'Desarrollo de E. coli',
                unit: '',
                refValue: '',
                qualitative: true,
              },
              {
                section: 'MICROBIOLOGIA',
                analysis: 'Ceftazidima',
                result: 'Susceptible',
                unit: '',
                refValue: '',
                qualitative: true,
              },
              {
                section: 'MICROBIOLOGIA',
                analysis: 'Rhinovirus',
                result: 'NEGATIVO',
                unit: '',
                refValue: '',
                qualitative: true,
              },
              {
                section: 'MICROBIOLOGIA',
                analysis: 'Influenza A',
                result: 'NEGATIVO',
                unit: '',
                refValue: '',
                qualitative: true,
              },
            ],
          },
        ],
        [...examList, microExam]
      );

      expect(result.microbiologyEntries).toHaveLength(2);
      expect(result.microbiologyEntries.map(entry => entry.examLabel)).toEqual(
        expect.arrayContaining(['Otros cultivos', 'PCR 8 virus'])
      );
      expect(
        result.microbiologyEntries.find(entry => entry.examLabel === 'Otros cultivos')?.findings
      ).toEqual([
        { analysis: 'Cultivo', result: 'Desarrollo de E. coli' },
        { analysis: 'Ceftazidima', result: 'Susceptible' },
      ]);
      expect(
        result.microbiologyEntries.find(entry => entry.examLabel === 'PCR 8 virus')?.findings
      ).toEqual([
        { analysis: 'Rhinovirus', result: 'NEGATIVO' },
        { analysis: 'Influenza A', result: 'NEGATIVO' },
      ]);
    });

    it('keeps microbiology exam cards visible even when the parser only extracts one subsection', () => {
      const combinedExam: SyslabExamItem = {
        ...MOCK_EXAM,
        id: '43091284',
        date: '06/04/2026',
        time: '11:40:30',
        link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=43091284',
        exams: [
          'CULTIVO CORRIENTE 1.',
          'ATB BACILOS GRAM (-) 1.',
          'ANTIBIOGRAMA EXTENDIDO 1.',
          'PCR PANEL RESPIRATORIO #2.',
        ],
      };

      const result = buildAnalysisData(
        [
          {
            url: combinedExam.link!,
            findings: [
              {
                section: 'GENERAL',
                analysis: 'Influenza A',
                result: 'NEGATIVO',
                unit: '',
                refValue: '',
                qualitative: true,
              },
              {
                section: 'GENERAL',
                analysis: 'Rhinovirus',
                result: 'NEGATIVO',
                unit: '',
                refValue: '',
                qualitative: true,
              },
            ],
          },
        ],
        [combinedExam]
      );

      expect(result.microbiologyEntries.map(entry => entry.examLabel)).toEqual(
        expect.arrayContaining(['Otros cultivos', 'PCR 8 virus'])
      );
      expect(
        result.microbiologyEntries.find(entry => entry.examLabel === 'Otros cultivos')?.findings
      ).toEqual([]);
      expect(
        result.microbiologyEntries.find(entry => entry.examLabel === 'PCR 8 virus')?.findings
      ).toEqual([
        { analysis: 'Influenza A', result: 'NEGATIVO' },
        { analysis: 'Rhinovirus', result: 'NEGATIVO' },
      ]);
    });
  });
});

describe('labViewerController', () => {
  const patients: LabPatient[] = [
    {
      bedId: 'R2',
      label: 'R2 · María',
      patientName: 'María',
      rut: '2-7',
      diagnosis: 'Dx',
    },
    {
      bedId: 'R1',
      label: 'R1 · Juan',
      patientName: 'Juan',
      rut: '1-9',
      diagnosis: 'Dx',
    },
    {
      bedId: 'R3',
      label: 'R3 · Juan',
      patientName: 'Juan',
      rut: '1-9',
      diagnosis: 'Dx',
    },
  ];

  const examList: SyslabExamItem[] = [
    {
      id: '1',
      link: 'http://lab/exam/1',
      date: '06/04/2026',
      time: '13:08:43',
      patientName: 'JUAN',
      origin: 'HOSPITALIZADOS',
      exams: ['HEMOGRAMA', 'GLICEMIA'],
    },
    {
      id: '2',
      link: 'http://lab/exam/2',
      date: '01/03/2026',
      time: '09:00:00',
      patientName: 'JUAN',
      origin: 'HOSPITALIZADOS',
      exams: ['PCR'],
    },
    {
      id: '3',
      link: null,
      date: '12/04/2026',
      time: '11:00:00',
      patientName: 'JUAN',
      origin: 'HOSPITALIZADOS',
      exams: ['HEMOGRAMA'],
    },
  ];

  describe('labViewerController', () => {
    it('resolves the initial selected rut from explicit input or the first patient', () => {
      expect(resolveInitialLabViewerRut(patients, '9-9')).toBe('9-9');
      expect(resolveInitialLabViewerRut(patients)).toBe('2-7');
      expect(resolveInitialLabViewerRut([])).toBe('');
    });

    it('deduplicates patients by rut and sorts them by bed order', () => {
      expect(buildUniqueLabPatients(patients).map(patient => patient.rut)).toEqual(['1-9', '2-7']);
    });

    it('derives categories and filters exams by the selected category', () => {
      expect(resolveLabExamFilterCategories(examList)).toEqual(
        expect.arrayContaining(['Hemograma', 'Bioquímica'])
      );
      expect(resolveLabExamFilterCategories(examList)).not.toContain('Otros');
      expect(resolveLabExamFilterCategories(examList)).not.toContain('Gases');
      expect(filterLabExamsByCategory(examList, 'Hemograma').map(exam => exam.id)).toEqual([
        '1',
        '3',
      ]);
    });

    it('resolves selectable exam ids and selected analysis links only from linked exams', () => {
      expect(resolveSelectableLabExamIds(examList)).toEqual(['1', '2']);
      expect(
        resolveSelectedLabAnalysisLinks({
          examList,
          selectedExamIds: new Set(['1', '3']),
        })
      ).toEqual(['http://lab/exam/1']);
    });

    it('selects exams by explicit date range and trailing days window', () => {
      expect(
        resolveLabExamIdsByDateRange({
          examList,
          from: new Date(2026, 3, 1),
          to: new Date(2026, 3, 30),
        })
      ).toEqual(['1']);

      expect(
        resolveLabExamIdsByDays({
          examList,
          days: 3,
          now: new Date(2026, 3, 12, 12, 0, 0),
        })
      ).toEqual([]);

      expect(
        Array.from(
          resolveLabExamSelectionByDateRange({
            examList,
            from: new Date(2026, 3, 1),
            to: new Date(2026, 3, 30),
          })
        )
      ).toEqual(['1']);

      expect(
        Array.from(
          resolveLabExamSelectionByDays({
            examList,
            days: 3,
            now: new Date(2026, 3, 12, 12, 0, 0),
          })
        )
      ).toEqual([]);
    });

    it('toggles and bulk-selects exam ids using linked exams only', () => {
      expect(Array.from(toggleLabExamSelection(new Set(), '1'))).toEqual(['1']);
      expect(Array.from(toggleLabExamSelection(new Set(['1']), '1'))).toEqual([]);

      expect(
        Array.from(
          resolveSelectAllLabExamSelection({
            examList,
            selectedExamIds: new Set(),
          })
        )
      ).toEqual(['1', '2']);

      expect(
        Array.from(
          resolveSelectAllLabExamSelection({
            examList,
            selectedExamIds: new Set(['1', '2']),
          })
        )
      ).toEqual([]);
    });

    it('normalizes search and analysis error messages', () => {
      expect(
        resolveLabViewerSearchErrorMessage({
          queryError: new Error('Falló búsqueda'),
          queryData: null,
        })
      ).toBe('Falló búsqueda');

      expect(
        resolveLabViewerSearchErrorMessage({
          queryError: null,
          queryData: { success: false, error: 'Sin resultados' },
        })
      ).toBe('Sin resultados');

      expect(resolveLabViewerAnalysisErrorMessage(new Error('Falló análisis'))).toBe(
        'Falló análisis'
      );

      expect(
        resolveLabViewerSearchErrorMessage({
          queryError: new Error('¡Error interno al procesar el scraping!'),
          queryData: null,
        })
      ).toBe(
        'El proxy local de Syslab falló al scrapear. Verifica API-laboratorioHHR, la red del hospital y el acceso a 10.4.69.90.'
      );

      expect(resolveLabViewerAnalysisErrorMessage(new Error('Failed to fetch'))).toBe(
        'No hay conexión estable con Syslab o con Firestore. Revisa red/VPN y vuelve a intentar.'
      );
    });

    it('marks internal scraping and permission errors as non-retryable', () => {
      expect(
        shouldRetryLabViewerSearchError(new Error('¡Error interno al procesar el scraping!'))
      ).toBe(false);
      expect(shouldRetryLabViewerSearchError({ code: 'permission-denied' })).toBe(false);
      expect(shouldRetryLabViewerSearchError(new TypeError('Failed to fetch'))).toBe(true);
    });

    it('builds the viewer modal shell state for list, analysis and pdf modes', () => {
      expect(
        buildLabViewerModalShellModel({
          pdfExam: null,
          analysisData: null,
          examList,
          isLoading: false,
          isAnalyzing: false,
          error: null,
        })
      ).toEqual({
        modalSize: '3xl',
        isViewingPdf: false,
        isViewingAnalysis: false,
        shouldShowControls: true,
        shouldShowPdf: false,
        shouldShowAnalysis: false,
        shouldShowExamList: true,
        shouldShowEmptyState: false,
      });

      expect(
        buildLabViewerModalShellModel({
          pdfExam: examList[0],
          analysisData: null,
          examList,
          isLoading: false,
          isAnalyzing: false,
          error: null,
        }).modalSize
      ).toBe('5xl');

      expect(
        buildLabViewerModalShellModel({
          pdfExam: null,
          analysisData: {
            trendGroups: [],
            examDates: [],
            microbiologyEntries: [],
            comparison: {},
          },
          examList,
          isLoading: false,
          isAnalyzing: false,
          error: null,
        })
      ).toEqual(
        expect.objectContaining({
          modalSize: 'full',
          shouldShowControls: false,
          shouldShowAnalysis: true,
          shouldShowExamList: false,
        })
      );
    });
  });
});
