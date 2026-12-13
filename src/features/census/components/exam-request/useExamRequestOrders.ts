import { usePrintGuard } from '@/hooks/usePrintGuard';
import type { PatientData } from '@/types/domain/patient';

/**
 * Laboratory requests for one or more patients. Each order keeps its own marked exams, origin,
 * insurance, typed lines and number of copies. Copies print together by patient. The state lives
 * while the dialog is mounted, so every opening starts from the patient it was opened for, with
 * nothing marked or typed.
 */

import { useCallback, useMemo, useState } from 'react';

import { runExamRequestPrint } from '@/features/census/components/exam-request/examRequestPrintController';
import {
  buildExamRequestOpenState,
  MAX_EXAM_COPIES,
  toggleExamRequestSelection,
  type ExamRequestFreeTextField,
  type ExamRequestOpenState,
} from '@/features/census/components/exam-request/examRequestController';

export interface ExamRequestCandidate {
  /** Who the order is for: bed and episode, never the bed alone (a bed is a place). */
  key: string;
  /** Short label for the tab, such as the bed. */
  label: string;
  patient: PatientData;
}

export interface ExamRequestOrder extends ExamRequestOpenState {
  key: string;
  label: string;
  patient: PatientData;
}

interface UseExamRequestOrdersParams {
  candidates: ExamRequestCandidate[];
  /** The order on screen when the dialog opens. */
  initialKey: string;
  /** Patients chosen together with it, such as a selection in the census; each gets its order. */
  alsoInclude?: readonly string[];
}

interface OrdersState {
  keys: string[];
  activeKey: string;
  byKey: Record<string, ExamRequestOpenState>;
}

export interface UseExamRequestOrdersResult {
  /** Orders in the order they were added; a patient that left the census drops out. */
  orders: ExamRequestOrder[];
  active: ExamRequestOrder | undefined;
  isIncluded: (key: string) => boolean;
  selectOrder: (key: string) => void;
  /** Adds the patient and shows its order, or removes it while another order remains. */
  togglePatient: (key: string) => void;
  toggleExam: (examKey: string) => void;
  changeCopies: (delta: -1 | 1) => void;
  setProcedencia: (value: string) => void;
  setPrevision: (value: string) => void;
  setFreeText: (field: ExamRequestFreeTextField, value: string) => void;
  print: () => void;
}

export const useExamRequestOrders = ({
  candidates,
  initialKey,
  alsoInclude = [],
}: UseExamRequestOrdersParams): UseExamRequestOrdersResult => {
  // One order per key; should a key repeat, the first candidate stands for it everywhere.
  const byCandidateKey = useMemo(() => {
    const map = new Map<string, ExamRequestCandidate>();
    candidates.forEach(candidate => {
      if (!map.has(candidate.key)) map.set(candidate.key, candidate);
    });
    return map;
  }, [candidates]);
  const [state, setState] = useState<OrdersState>(() => {
    const keys = [...new Set([initialKey, ...alsoInclude])];
    return {
      keys,
      activeKey: initialKey,
      byKey: Object.fromEntries(
        keys.map(key => [
          key,
          buildExamRequestOpenState(byCandidateKey.get(key)?.patient.insurance),
        ])
      ),
    };
  });

  const orders = state.keys.flatMap(key => {
    const candidate = byCandidateKey.get(key);
    const order = state.byKey[key];
    return candidate && order ? [{ ...order, ...candidate }] : [];
  });
  const startPrint = usePrintGuard(JSON.stringify(orders.map(order => order.key)));
  const active = orders.find(order => order.key === state.activeKey) ?? orders[0];

  // Edits go to the order on screen, even when the one chosen before has left the census.
  const activeKey = active?.key;
  const updateActive = (update: (order: ExamRequestOpenState) => ExamRequestOpenState): void => {
    if (!activeKey) return;
    setState(current => {
      const order = current.byKey[activeKey];
      return order
        ? { ...current, byKey: { ...current.byKey, [activeKey]: update(order) } }
        : current;
    });
  };

  const togglePatient = useCallback(
    (key: string) =>
      setState(current => {
        if (!current.keys.includes(key)) {
          const insurance = byCandidateKey.get(key)?.patient.insurance;
          return {
            keys: [...current.keys, key],
            activeKey: key,
            byKey: { ...current.byKey, [key]: buildExamRequestOpenState(insurance) },
          };
        }
        if (current.keys.length === 1) return current;
        const keys = current.keys.filter(item => item !== key);
        const byKey = Object.fromEntries(
          Object.entries(current.byKey).filter(([orderKey]) => orderKey !== key)
        );
        const position = current.keys.indexOf(key);
        return {
          keys,
          activeKey:
            current.activeKey === key
              ? // Never empty here: the last patient cannot be removed.
                (keys[Math.min(position, keys.length - 1)] ?? '')
              : current.activeKey,
          byKey,
        };
      }),
    [byCandidateKey]
  );

  return {
    orders,
    active,
    isIncluded: key => state.keys.includes(key),
    selectOrder: key => setState(current => ({ ...current, activeKey: key })),
    togglePatient,
    toggleExam: examKey =>
      updateActive(order => ({
        ...order,
        selectedExams: toggleExamRequestSelection(order.selectedExams, examKey),
      })),
    changeCopies: delta =>
      updateActive(order => ({
        ...order,
        copies: Math.max(1, Math.min(MAX_EXAM_COPIES, order.copies + delta)),
      })),
    setProcedencia: value => updateActive(order => ({ ...order, procedencia: value })),
    setPrevision: value => updateActive(order => ({ ...order, prevision: value })),
    setFreeText: (field, value) =>
      updateActive(order => ({ ...order, freeText: { ...order.freeText, [field]: value } })),
    print: () => runExamRequestPrint({ isCurrent: startPrint() }),
  };
};
