// @vitest-environment jsdom
import { useCMA } from '@/features/census/hooks/useCMA';
import { useCensusBedDeepLinkFocus } from '@/features/census/hooks/useCensusBedDeepLinkFocus';
import { useAppState } from '@/hooks/useAppState';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CMAData } from '@/types/domain/movements';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('useCMA', () => {
  describe('useCMA', () => {
    let mockRecord: DailyRecord;
    const patchRecord = vi.fn();

    beforeEach(() => {
      vi.clearAllMocks();
      mockRecord = DataFactory.createMockDailyRecord('2025-01-01');
    });

    it('should add a CMA entry with normalized data', () => {
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      const cmaData: Omit<CMAData, 'id'> = {
        bedName: 'CMA 1',
        patientName: 'john doe', // should be capitalized
        rut: '111111111', // should be formatted
        age: '45',
        diagnosis: 'Surgery',
        specialty: 'Surgery',
        interventionType: 'Cirugía Mayor Ambulatoria',
      };

      act(() => {
        result.current.addCMA(cmaData);
      });

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: expect.arrayContaining([
            expect.objectContaining({
              patientName: 'John Doe',
              rut: '11.111.111-1',
              bedName: 'CMA 1',
              movementProvenance: expect.objectContaining({
                source: 'manual',
                lineageId: expect.any(String),
                classifiedAt: expect.any(String),
              }),
            }),
          ]),
        })
      );
      expect(patchRecord).not.toHaveBeenCalledWith(
        expect.objectContaining({ date: expect.any(String) })
      );
    });

    it('adds CMA and clears the original bed in one patch when the movement comes from a bed', () => {
      mockRecord.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente CMA',
        rut: '11.111.111-1',
        clinicalEpisodeId: 'ep-cma-source',
        pathology: 'Colelitiasis',
        location: 'Sector A',
      });
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      act(() => {
        result.current.addCMA({
          bedName: 'R1',
          patientName: 'paciente cma',
          rut: '111111111',
          age: '45',
          diagnosis: 'Colelitiasis',
          specialty: 'Cirugía',
          interventionType: 'Cirugía Mayor Ambulatoria',
          originalBedId: 'R1',
        });
      });

      expect(patchRecord).toHaveBeenCalledTimes(1);
      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: expect.arrayContaining([
            expect.objectContaining({
              patientName: 'Paciente Cma',
              originalBedId: 'R1',
              clinicalEpisodeId: 'ep-cma-source',
              originalData: expect.objectContaining({
                clinicalEpisodeId: 'ep-cma-source',
              }),
            }),
          ]),
          'beds.R1': expect.objectContaining({
            bedId: 'R1',
            patientName: '',
            rut: '',
            pathology: '',
            specialty: Specialty.EMPTY,
            status: PatientStatus.EMPTY,
            admissionDate: '',
            admissionTime: '',
            firstSeenDate: undefined,
            devices: [],
            handoffNote: '',
            handoffNoteDayShift: '',
            handoffNoteNightShift: '',
            medicalHandoffNote: '',
            medicalHandoffEntries: [],
            medicalHandoffAudit: undefined,
            clinicalCrib: undefined,
            clinicalEvents: [],
            hasCompanionCrib: false,
            location: 'Sector A',
          }),
        })
      );
      expect(patchRecord).not.toHaveBeenCalledWith(
        expect.objectContaining({ date: expect.any(String) })
      );
    });

    it('should tombstone a CMA entry without removing it from the persisted list', () => {
      mockRecord.cma = [DataFactory.createMockCMA({ id: 'cma-1' })];
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      act(() => {
        result.current.deleteCMA('cma-1');
      });

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: [
            expect.objectContaining({
              id: 'cma-1',
              deletedAt: expect.any(String),
              deletedReason: 'manual_delete',
            }),
          ],
        })
      );
    });

    it('should update a CMA entry with normalized data', () => {
      mockRecord.cma = [DataFactory.createMockCMA({ id: 'cma-1', patientName: 'Original' })];
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      act(() => {
        result.current.updateCMA('cma-1', { patientName: 'updated name' });
      });

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: [
            expect.objectContaining({
              id: 'cma-1',
              patientName: 'Updated Name',
            }),
          ],
        })
      );
    });

    it('converts a CMA entry into a home discharge in one movement patch', () => {
      mockRecord.cma = [
        DataFactory.createMockCMA({
          id: 'cma-1',
          patientName: 'Paciente CMA',
          rut: '11.111.111-1',
          age: '44',
          bedName: 'R1',
          originalBedId: 'R1',
          dischargeTime: '15:30',
          clinicalEpisodeId: 'episode-cma',
          originalData: DataFactory.createMockPatient('R1', {
            patientName: 'Paciente CMA',
            clinicalEpisodeId: 'episode-cma',
          }),
        }),
      ];
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      act(() => {
        result.current.convertCmaToHomeDischarge('cma-1');
      });

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: [
            expect.objectContaining({
              id: 'cma-1',
              deletedAt: expect.any(String),
              deletedReason: 'converted_to_discharge',
            }),
          ],
          discharges: [
            expect.objectContaining({
              patientName: 'Paciente CMA',
              rut: '11.111.111-1',
              bedId: 'R1',
              time: '15:30',
              status: 'Vivo',
              dischargeType: 'Domicilio (Habitual)',
              clinicalEpisodeId: 'episode-cma',
            }),
          ],
        })
      );
    });

    it('converts a CMA entry into a transfer in one movement patch', () => {
      mockRecord.cma = [
        DataFactory.createMockCMA({
          id: 'cma-transfer',
          patientName: 'Paciente CMA',
          rut: '11.111.111-1',
          bedName: 'R1',
          originalBedId: 'R1',
          dischargeTime: '15:30',
          clinicalEpisodeId: 'episode-cma-transfer',
        }),
      ];
      const { result } = renderHook(() => useCMA(mockRecord, patchRecord));

      act(() => result.current.convertCmaToTransfer('cma-transfer'));

      expect(patchRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          cma: [expect.objectContaining({ deletedReason: 'converted_to_transfer' })],
          transfers: [
            expect.objectContaining({
              bedId: 'R1',
              time: '15:30',
              evacuationMethod: '',
              receivingCenter: '',
              clinicalEpisodeId: 'episode-cma-transfer',
            }),
          ],
        })
      );
    });

    it('should handle record being null', () => {
      const { result } = renderHook(() => useCMA(null, patchRecord));

      act(() => {
        result.current.addCMA({
          bedName: '',
          patientName: '',
          rut: '',
          age: '',
          diagnosis: '',
          specialty: '',
          interventionType: 'Cirugía Mayor Ambulatoria',
        });
      });

      expect(patchRecord).not.toHaveBeenCalledWith(
        expect.objectContaining({ date: expect.any(String) })
      );
      expect(patchRecord).not.toHaveBeenCalled();
    });

    it('alerts and aborts undoCMA when the original bed is occupied or blocked', () => {
      const alert = vi.fn();
      mockRecord.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Nuevo',
        clinicalEpisodeId: 'ep-b',
      });
      const cmaItem = DataFactory.createMockCMA({
        id: 'cma-1',
        originalBedId: 'R1',
        patientName: 'Paciente Anterior',
        originalData: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente Anterior',
          clinicalEpisodeId: 'ep-a',
        }),
      });

      const { result } = renderHook(() => useCMA(mockRecord, patchRecord, { alert }));
      act(() => {
        result.current.undoCMA(cmaItem);
      });

      expect(patchRecord).not.toHaveBeenCalled();
      expect(alert).toHaveBeenCalledWith(expect.stringContaining('ya está ocupada'));
    });
  });
});

describe('useAppState', () => {
  describe('useAppState', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      window.history.replaceState({}, '', '/');
    });

    describe('Module Navigation', () => {
      it('should initialize with CENSUS module', () => {
        const { result } = renderHook(() => useAppState());
        expect(result.current.currentModule).toBe('CENSUS');
      });

      it('should initialize NURSING_HANDOFF for handoff deep-links', () => {
        window.history.replaceState({}, '', '/?module=NURSING_HANDOFF&date=2026-03-14');
        const { result } = renderHook(() => useAppState());
        expect(result.current.currentModule).toBe('NURSING_HANDOFF');
      });

      it('should initialize the module from a clean path slug', () => {
        window.history.replaceState({}, '', '/nursing-handoff');
        const { result } = renderHook(() => useAppState());
        expect(result.current.currentModule).toBe('NURSING_HANDOFF');
      });

      it('opens the census for an old medical handoff link or bookmark', () => {
        window.history.replaceState({}, '', '/medical-handoff?date=2026-03-14');
        expect(renderHook(() => useAppState()).result.current.currentModule).toBe('CENSUS');
        window.history.replaceState({}, '', '/?module=MEDICAL_HANDOFF&date=2026-03-14');
        expect(renderHook(() => useAppState()).result.current.currentModule).toBe('CENSUS');
      });

      it('should initialize the statistics module from its own path slug', () => {
        window.history.replaceState({}, '', '/statistics');
        const { result } = renderHook(() => useAppState());
        expect(result.current.currentModule).toBe('ANALYTICS');
      });

      it('should preserve the census date query while normalizing the census path', () => {
        window.history.replaceState({}, '', '/censo?date=2026-03-14');

        renderHook(() => useAppState());

        expect(window.location.pathname).toBe('/census');
        expect(window.location.search).toBe('?date=2026-03-14');
      });

      it('should update current module', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('CUDYR');
        });

        expect(result.current.currentModule).toBe('CUDYR');
      });

      it('should persist the selected module as a clean path for refresh recovery', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('NURSING_HANDOFF');
        });

        expect(window.location.pathname).toBe('/nursing-handoff');
        expect(window.location.search).toBe('');
      });

      it('should persist statistics as its own clean path', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('ANALYTICS');
        });

        expect(window.location.pathname).toBe('/statistics');
        expect(window.location.search).toBe('');
      });

      it('should preserve the current URL when syncUrl is disabled', () => {
        window.history.replaceState(
          {},
          '',
          '/admin?mode=signature&date=2026-04-05&scope=all&token=test-token'
        );

        const { result } = renderHook(() =>
          useAppState({
            initialModule: 'MEDICAL_HANDOFF',
            syncUrl: false,
          })
        );

        act(() => {
          result.current.setCurrentModule('CENSUS');
        });

        expect(window.location.pathname).toBe('/admin');
        expect(window.location.search).toBe(
          '?mode=signature&date=2026-04-05&scope=all&token=test-token'
        );
      });
    });

    describe('Census View Mode', () => {
      it('should initialize with REGISTER view mode', () => {
        const { result } = renderHook(() => useAppState());
        expect(result.current.censusViewMode).toBe('REGISTER');
      });

      it('should toggle to ANALYTICS view mode', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCensusViewMode('ANALYTICS');
        });

        expect(result.current.censusViewMode).toBe('ANALYTICS');
      });
    });

    describe('Modal States', () => {
      it('should have patientSearchModal functional', () => {
        const { result } = renderHook(() => useAppState());
        expect(result.current.patientSearchModal.isOpen).toBe(false);

        act(() => {
          result.current.patientSearchModal.open();
        });
        expect(result.current.patientSearchModal.isOpen).toBe(true);
      });
    });

    describe('Derived State: showPrintButton', () => {
      it('should be false for CENSUS module', () => {
        const { result } = renderHook(() => useAppState());
        expect(result.current.showPrintButton).toBe(false);
      });

      it('should be true for CUDYR module', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('CUDYR');
        });

        expect(result.current.showPrintButton).toBe(true);
      });

      it('should be true for NURSING_HANDOFF module', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('NURSING_HANDOFF');
        });

        expect(result.current.showPrintButton).toBe(true);
      });

      it('should be false for the screenless MEDICAL_HANDOFF permission', () => {
        const { result } = renderHook(() => useAppState());

        act(() => {
          result.current.setCurrentModule('MEDICAL_HANDOFF');
        });

        expect(result.current.showPrintButton).toBe(false);
      });
    });
  });
});

describe('useCensusBedDeepLinkFocus', () => {
  const DATE = '2026-09-27';
  let root: HTMLDivElement;
  const onMissing = vi.fn();
  const scroll = vi.fn();
  let frame: FrameRequestCallback | undefined;
  const paint = () => act(() => frame?.(0));
  const navigate = (query: string) => window.history.replaceState(null, '', `/census?${query}`);

  beforeEach(() => {
    vi.clearAllMocks();
    frame = undefined;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frame = callback;
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      frame = undefined;
    });
    root = document.createElement('div');
    root.innerHTML = '<table><tbody><tr data-bed-id="R4"><td>Cama vacía</td></tr></tbody></table>';
    document.body.appendChild(root);
    Object.defineProperty(root.querySelector('tr'), 'scrollIntoView', { value: scroll });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    root.remove();
    window.history.replaceState(null, '', '/');
  });

  describe('bed deep-link focus', () => {
    it('waits for the selected record then focuses without clicking or repeating on rerenders', () => {
      navigate(`date=${DATE}&focusBed=R4&other=preserved`);
      const click = vi.fn();
      root.addEventListener('click', click);
      const ref = { current: root };
      const { rerender } = renderHook(
        ({ ready }) => useCensusBedDeepLinkFocus(ref, DATE, ready, onMissing),
        {
          initialProps: { ready: false },
        }
      );
      expect(document.activeElement).not.toBe(root.querySelector('tr'));
      expect(window.location.search).toContain('focusBed=R4');
      rerender({ ready: true });
      paint();
      expect(document.activeElement).toBe(root.querySelector('tr'));
      expect(scroll).toHaveBeenCalledExactlyOnceWith({
        block: 'center',
        inline: 'nearest',
        behavior: 'auto',
      });
      expect(window.location.search).toBe(`?date=${DATE}&other=preserved`);
      expect(click).not.toHaveBeenCalled();
      rerender({ ready: false });
      rerender({ ready: true });
      expect(scroll).toHaveBeenCalledTimes(1);
    });

    it('leaves the target intact if a provisional table unmounts before paint', () => {
      navigate(`date=${DATE}&focusBed=R4`);
      const { unmount } = renderHook(() =>
        useCensusBedDeepLinkFocus({ current: root }, DATE, true, onMissing)
      );
      unmount();
      paint();
      expect(window.location.search).toContain('focusBed=R4');
      expect(scroll).not.toHaveBeenCalled();
      renderHook(() => useCensusBedDeepLinkFocus({ current: root }, DATE, true, onMissing));
      paint();
      expect(root.querySelector('tr')).toHaveFocus();
    });

    it('recovers focus after a deferred provider replaces the table, without replaying user navigation', () => {
      navigate(`date=${DATE}&focusBed=R4`);
      const ref = { current: root };
      const { unmount } = renderHook(() => useCensusBedDeepLinkFocus(ref, DATE, true, onMissing));
      paint();
      const oldRow = root.querySelector('tr')!;
      oldRow.remove();
      unmount();
      expect(window.location.search).toContain('focusBed=R4');
      root.querySelector('tbody')!.appendChild(oldRow);
      const replacement = renderHook(() => useCensusBedDeepLinkFocus(ref, DATE, true, onMissing));
      paint();
      expect(oldRow).toHaveFocus();
      const control = document.createElement('button');
      root.appendChild(control);
      control.focus();
      oldRow.remove();
      replacement.unmount();
      expect(window.location.search).not.toContain('focusBed');
    });

    it('does not consume or focus a target while a different daily record is displayed', () => {
      navigate(`date=${DATE}&focusBed=R4`);
      renderHook(() => useCensusBedDeepLinkFocus({ current: root }, '2026-09-26', true, onMissing));
      expect(scroll).not.toHaveBeenCalled();
      expect(window.location.search).toContain('focusBed=R4');
    });

    it('reports a known bed absent from the visible rows instead of focusing another patient', () => {
      navigate(`date=${DATE}&focusBed=BOX4`);
      renderHook(() => useCensusBedDeepLinkFocus({ current: root }, DATE, true, onMissing));
      paint();
      expect(onMissing).toHaveBeenCalledExactlyOnceWith('BOX4');
      expect(scroll).not.toHaveBeenCalled();
      expect(window.location.search).not.toContain('focusBed');
    });

    it('ignores invalid bed targets without a selector injection or clinical action', () => {
      navigate(`date=${DATE}&focusBed=${encodeURIComponent('R4"] td')}`);
      expect(() =>
        renderHook(() => useCensusBedDeepLinkFocus({ current: root }, DATE, true, onMissing))
      ).not.toThrow();
      paint();
      expect(scroll).not.toHaveBeenCalled();
      expect(onMissing).not.toHaveBeenCalled();
    });
  });
});
