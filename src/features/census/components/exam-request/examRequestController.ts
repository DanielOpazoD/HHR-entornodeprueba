/** Lines of the form the person may type on before printing. */
export interface ExamRequestFreeText {
  otros: string;
  medicoTratante: string;
  /** Until edited, follow the census. An empty string is an intentional blank on this order. */
  diagnostico?: string;
}

export type ExamRequestFreeTextField = keyof ExamRequestFreeText;

export const MAX_EXAM_COPIES = 10;

export interface ExamRequestOpenState {
  copies: number;
  selectedExams: Set<string>;
  procedencia: string;
  prevision: string;
  /** Text typed on those lines, per print only: never saved with the patient. */
  freeText: ExamRequestFreeText;
}

const DEFAULT_PROCEDENCIA = 'Hospitalización';
const DEFAULT_PREVISION = 'FONASA';

export const resolveExamRequestPrevision = (insurance?: string): string => {
  const normalizedInsurance = insurance?.trim();
  return (normalizedInsurance || DEFAULT_PREVISION).toUpperCase();
};

export const buildExamRequestOpenState = (insurance?: string): ExamRequestOpenState => ({
  copies: 1,
  selectedExams: new Set(),
  procedencia: DEFAULT_PROCEDENCIA,
  prevision: resolveExamRequestPrevision(insurance),
  freeText: { otros: '', medicoTratante: '' },
});

export const toggleExamRequestSelection = (
  selectedExams: ReadonlySet<string>,
  examKey: string
): Set<string> => {
  const next = new Set(selectedExams);
  if (next.has(examKey)) {
    next.delete(examKey);
  } else {
    next.add(examKey);
  }
  return next;
};
