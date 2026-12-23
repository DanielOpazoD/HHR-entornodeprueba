// @vitest-environment jsdom
import {
  resolveBaseModalContainerClassName,
  shouldCloseBaseModalFromBackdropClick,
} from '@/components/shared/BaseModal';
import {
  applyExamRequestPrintSnapshot,
  captureExamRequestPrintSnapshot,
  restoreExamRequestPrintSnapshot,
  runExamRequestPrint,
} from '@/features/census/components/exam-request/examRequestPrintController';
import { EXAM_REQUEST_PRINT_STYLES } from '@/features/census/components/exam-request/examRequestPrintStyles';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('baseModalController', () => {
  describe('baseModalController', () => {
    it('closes only when backdrop closing is enabled and the backdrop itself is clicked', () => {
      const backdrop = document.createElement('div');
      const child = document.createElement('button');

      expect(
        shouldCloseBaseModalFromBackdropClick({
          closeOnBackdrop: true,
          target: backdrop,
          currentTarget: backdrop,
        })
      ).toBe(true);

      expect(
        shouldCloseBaseModalFromBackdropClick({
          closeOnBackdrop: true,
          target: child,
          currentTarget: backdrop,
        })
      ).toBe(false);

      expect(
        shouldCloseBaseModalFromBackdropClick({
          closeOnBackdrop: false,
          target: backdrop,
          currentTarget: backdrop,
        })
      ).toBe(false);
    });

    it('builds an opaque white container from size and scrolling mode', () => {
      const scrolling = resolveBaseModalContainerClassName({
        scrollableBody: true,
        size: 'lg',
      });
      expect(scrolling).toContain('bg-white');
      expect(scrolling).toContain('border-slate-200');
      expect(scrolling).not.toMatch(/\bglass\b|backdrop-blur/);
      expect(scrolling).toContain('max-w-lg');
      expect(scrolling).not.toContain('mx-auto');

      const viewport = resolveBaseModalContainerClassName({
        scrollableBody: false,
        size: 'full',
        className: 'custom-modal',
      });
      expect(viewport).toContain('bg-white');
      expect(viewport).toContain('max-w-[95vw]');
      expect(viewport).toContain('mx-auto');
      expect(viewport).toContain('custom-modal');
    });
  });
});

describe('examRequestPrintController', () => {
  describe('examRequestPrintController', () => {
    beforeEach(() => {
      document.body.innerHTML = '<h3 id="modal-title">Solicitud de Laboratorio</h3>';
      document.title = 'HHR';
    });

    it('captures, clears and restores the print snapshot', () => {
      const snapshot = captureExamRequestPrintSnapshot(document, 'modal-title');

      applyExamRequestPrintSnapshot(snapshot, document);
      expect(document.title).toBe('');
      expect(document.getElementById('modal-title')?.textContent).toBe('');

      restoreExamRequestPrintSnapshot(snapshot, document);
      expect(document.title).toBe('HHR');
      expect(document.getElementById('modal-title')?.textContent).toBe('Solicitud de Laboratorio');
    });

    it('runs the deferred print workflow', () => {
      vi.useFakeTimers();
      const printSpy = vi.fn();
      runExamRequestPrint({
        documentRef: document,
        windowRef: {
          ...window,
          print: printSpy,
          setTimeout: window.setTimeout.bind(window),
        } as unknown as Window,
        printDelayMs: 10,
        restoreDelayMs: 20,
      });

      expect(document.title).toBe('');
      vi.advanceTimersByTime(10);
      expect(printSpy).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(20);
      expect(document.title).toBe('HHR');
      expect(document.getElementById('modal-title')?.textContent).toBe('Solicitud de Laboratorio');
      vi.useRealTimers();
    });

    it('targets the printable modal portal root instead of a nested dialog body child', () => {
      expect(EXAM_REQUEST_PRINT_STYLES).toContain('body > [data-printable-modal-root]');
      expect(EXAM_REQUEST_PRINT_STYLES).not.toContain('body > div[role="dialog"]');
    });
  });
});
