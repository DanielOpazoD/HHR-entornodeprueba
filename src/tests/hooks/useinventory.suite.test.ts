// @vitest-environment jsdom
import { useMovementReclassificationExecution } from '@/features/census/hooks/useMovementReclassificationExecution';
import { useInventory } from '@/hooks/useInventory';
import { useManagedTimeout } from '@/hooks/useManagedTimeout';
import { useModal } from '@/hooks/useModal';
import { usePatientValidation } from '@/hooks/usePatientValidation';
import { useScrollLock } from '@/hooks/useScrollLock';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('useInventory', () => {
  describe('useInventory', () => {
    it('should return default values when record is null', () => {
      const { result } = renderHook(() => useInventory(null));

      expect(result.current.occupiedCount).toBe(0);
      expect(result.current.blockedCount).toBe(0);
      expect(result.current.occupancyRate).toBe(0);
      expect(result.current.isFull).toBe(false);
      expect(result.current.occupiedBeds).toEqual([]);
      expect(result.current.blockedBeds).toEqual([]);
    });

    it('should calculate occupied beds correctly', () => {
      const mockRecord = DataFactory.createMockDailyRecord('2026-01-01', {
        beds: {
          R1: { bedId: 'R1', patientName: 'Patient A' } as PatientData,
          R2: { bedId: 'R2', patientName: 'Patient B' } as PatientData,
          R3: { bedId: 'R3', patientName: '' } as PatientData,
        },
      });

      const { result } = renderHook(() => useInventory(mockRecord));

      expect(result.current.occupiedBeds).toContain('R1');
      expect(result.current.occupiedBeds).toContain('R2');
      expect(result.current.occupiedCount).toBe(2);
    });

    it('should calculate blocked beds correctly', () => {
      const mockRecord = DataFactory.createMockDailyRecord('2026-01-01', {
        beds: {
          R1: { bedId: 'R1', patientName: '', isBlocked: true } as PatientData,
          R2: { bedId: 'R2', patientName: '', isBlocked: false } as PatientData,
        },
      });

      const { result } = renderHook(() => useInventory(mockRecord));

      expect(result.current.blockedBeds).toContain('R1');
      expect(result.current.blockedCount).toBe(1);
    });

    it('should calculate free beds correctly', () => {
      const mockRecord = DataFactory.createMockDailyRecord('2026-01-01', {
        beds: {
          R1: { bedId: 'R1', patientName: '' } as PatientData,
          R2: { bedId: 'R2', patientName: '' } as PatientData,
        },
      });

      const { result } = renderHook(() => useInventory(mockRecord));

      expect(result.current.freeBeds.length).toBeGreaterThan(0);
    });

    it('should handle empty beds object', () => {
      const mockRecord = { beds: {} } as DailyRecord;

      const { result } = renderHook(() => useInventory(mockRecord));

      expect(result.current.occupiedCount).toBe(0);
      expect(result.current.blockedCount).toBe(0);
    });

    it('should calculate occupancy rate correctly', () => {
      const mockRecord = DataFactory.createMockDailyRecord('2026-01-01', {
        beds: {
          R1: { bedId: 'R1', patientName: 'Patient A' } as PatientData,
        },
      });

      const { result } = renderHook(() => useInventory(mockRecord));

      expect(result.current.occupancyRate).toBeGreaterThan(0);
    });
  });
});

describe('useManagedTimeout', () => {
  describe('useManagedTimeout', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('runs the callback after the delay', () => {
      const callback = vi.fn();
      const { result } = renderHook(() => useManagedTimeout());

      act(() => result.current(callback, 1000));
      expect(callback).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(1000));
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it('clears the pending timer on unmount (callback never fires)', () => {
      const callback = vi.fn();
      const { result, unmount } = renderHook(() => useManagedTimeout());

      act(() => result.current(callback, 1000));
      expect(vi.getTimerCount()).toBe(1);

      unmount();
      expect(vi.getTimerCount()).toBe(0);

      act(() => vi.advanceTimersByTime(2000));
      expect(callback).not.toHaveBeenCalled();
    });

    it('replaces the previous timer when scheduled again (only the latest fires)', () => {
      const first = vi.fn();
      const second = vi.fn();
      const { result } = renderHook(() => useManagedTimeout());

      act(() => result.current(first, 1000));
      act(() => result.current(second, 1000));
      expect(vi.getTimerCount()).toBe(1);

      act(() => vi.advanceTimersByTime(1000));
      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
    });
  });
});

describe('useModal', () => {
  describe('useModal', () => {
    describe('initial state', () => {
      it('should start with isOpen false and data null', () => {
        const { result } = renderHook(() => useModal());

        expect(result.current.isOpen).toBe(false);
        expect(result.current.data).toBeNull();
      });
    });

    describe('open', () => {
      it('should set isOpen to true when open is called', () => {
        const { result } = renderHook(() => useModal());

        act(() => {
          result.current.open();
        });

        expect(result.current.isOpen).toBe(true);
      });

      it('should set data when open is called with initialData', () => {
        const { result } = renderHook(() => useModal<{ id: number }>());

        act(() => {
          result.current.open({ id: 123 });
        });

        expect(result.current.isOpen).toBe(true);
        expect(result.current.data).toEqual({ id: 123 });
      });
    });

    describe('close', () => {
      it('should set isOpen to false when close is called', () => {
        const { result } = renderHook(() => useModal());

        act(() => {
          result.current.open();
        });
        expect(result.current.isOpen).toBe(true);

        act(() => {
          result.current.close();
        });

        expect(result.current.isOpen).toBe(false);
      });

      it('should clear data after animation delay', async () => {
        vi.useFakeTimers();
        const { result } = renderHook(() => useModal<string>());

        act(() => {
          result.current.open('test data');
        });
        expect(result.current.data).toBe('test data');

        act(() => {
          result.current.close();
        });

        // Data should still exist immediately
        expect(result.current.isOpen).toBe(false);

        // Fast-forward past the animation delay
        act(() => {
          vi.advanceTimersByTime(300);
        });

        expect(result.current.data).toBeNull();

        vi.useRealTimers();
      });
    });

    describe('toggle', () => {
      it('should toggle isOpen state', () => {
        const { result } = renderHook(() => useModal());

        expect(result.current.isOpen).toBe(false);

        act(() => {
          result.current.toggle();
        });
        expect(result.current.isOpen).toBe(true);

        act(() => {
          result.current.toggle();
        });
        expect(result.current.isOpen).toBe(false);
      });
    });

    describe('type safety', () => {
      it('should work with complex data types', () => {
        interface Patient {
          id: string;
          name: string;
          age: number;
        }

        const { result } = renderHook(() => useModal<Patient>());

        const patient: Patient = { id: 'p1', name: 'John', age: 30 };

        act(() => {
          result.current.open(patient);
        });

        expect(result.current.data).toEqual(patient);
        expect(result.current.data?.name).toBe('John');
      });
    });
  });
});

describe('useMovementReclassificationExecution', () => {
  describe('useMovementReclassificationExecution', () => {
    it('claims one source movement until persistence completes', async () => {
      let resolvePersistence: (() => void) | undefined;
      const persist = vi.fn(
        () =>
          new Promise<void>(resolve => {
            resolvePersistence = resolve;
          })
      );
      const onPersisted = vi.fn();
      const onPersistenceError = vi.fn();
      const { result } = renderHook(() => useMovementReclassificationExecution());
      const execution = {
        recordDate: '2026-07-14',
        sourceMovementId: 'discharge-1',
        persist,
        onPersisted,
        onPersistenceError,
      };

      act(() => {
        expect(result.current(execution)).toBe(true);
        expect(result.current(execution)).toBe(false);
      });
      expect(persist).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolvePersistence?.();
        await Promise.resolve();
      });
      expect(onPersisted).toHaveBeenCalledTimes(1);
      expect(onPersistenceError).not.toHaveBeenCalled();
      expect(result.current(execution)).toBe(false);
    });

    it('releases the claim after persistence fails so a deliberate retry can proceed', async () => {
      const persist = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(undefined);
      const onPersistenceError = vi.fn();
      const { result } = renderHook(() => useMovementReclassificationExecution());
      const execution = {
        recordDate: '2026-07-14',
        sourceMovementId: 'transfer-1',
        persist,
        onPersisted: vi.fn(),
        onPersistenceError,
      };

      act(() => {
        expect(result.current(execution)).toBe(true);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(onPersistenceError).toHaveBeenCalledTimes(1);

      act(() => {
        expect(result.current(execution)).toBe(true);
      });
      expect(persist).toHaveBeenCalledTimes(2);
    });

    it('reports a post-persistence callback failure without releasing the successful claim', async () => {
      const callbackError = new Error('audit callback failed');
      const persist = vi.fn().mockResolvedValue(undefined);
      const onPersistenceError = vi.fn();
      const { result } = renderHook(() => useMovementReclassificationExecution());
      const execution = {
        recordDate: '2026-07-14',
        sourceMovementId: 'cma-1',
        persist,
        onPersisted: vi.fn(() => {
          throw callbackError;
        }),
        onPersistenceError,
      };

      act(() => {
        expect(result.current(execution)).toBe(true);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(onPersistenceError).toHaveBeenCalledWith(callbackError);
      expect(result.current(execution)).toBe(false);
      expect(persist).toHaveBeenCalledTimes(1);
    });
  });
});

describe('usePatientValidation', () => {
  describe('usePatientValidation', () => {
    describe('formatPatientName', () => {
      it('should capitalize each word and trim whitespace', () => {
        const { result } = renderHook(() => usePatientValidation());
        expect(result.current.formatPatientName('  DANIEL opazo  ')).toBe('Daniel Opazo');
      });

      it('should return original value if empty', () => {
        const { result } = renderHook(() => usePatientValidation());
        expect(result.current.formatPatientName('')).toBe('');
        expect(result.current.formatPatientName('   ')).toBe('   ');
      });
    });

    describe('validateRut', () => {
      it('should format a valid raw RUT', () => {
        const { result } = renderHook(() => usePatientValidation());
        const validation = result.current.validateRut('14636523K');
        expect(validation.valid).toBe(true);
        expect(validation.value).toBe('14.636.523-K');
      });

      it('should detect and preserve passport format', () => {
        const { result } = renderHook(() => usePatientValidation());
        const validation = result.current.validateRut('P123456');
        expect(validation.valid).toBe(true);
        expect(validation.value).toBe('P123456');
      });

      it('never formats a numeric passport as a Chilean RUT even when digits pass mod-11 (ID-01)', () => {
        const { result } = renderHook(() => usePatientValidation());
        expect(result.current.validateRut(' 123456785 ', 'Pasaporte')).toEqual({
          valid: true,
          value: '123456785',
        });
        expect(
          result.current.processFieldValue('rut', '14636523K', { documentType: 'Pasaporte' })
        ).toEqual({
          valid: true,
          value: '14636523K',
        });
      });

      it('should return trimmed invalid RUT as-is but valid', () => {
        const { result } = renderHook(() => usePatientValidation());
        const validation = result.current.validateRut('  abcd  ');
        expect(validation.valid).toBe(true);
        expect(validation.value).toBe('abcd');
      });
    });

    describe('validateAdmissionDate', () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      it('should reject a future date', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-09T15:00:00.000Z')); // Sept 9, 10:00 in Rapa Nui
        const { result } = renderHook(() => usePatientValidation());
        const dateStr = '2099-01-01';

        const validation = result.current.validateAdmissionDate(dateStr);
        expect(validation.valid).toBe(false);
        expect(validation.error).toBe('La fecha de ingreso no puede ser futura');
      });

      it('should accept today or a past date on the hospital clock', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-09T15:00:00.000Z')); // Sept 9, 10:00 in Rapa Nui
        const { result } = renderHook(() => usePatientValidation());

        const validation = result.current.validateAdmissionDate('2026-09-09');
        expect(validation.valid).toBe(true);

        const pastValidation = result.current.validateAdmissionDate('2000-01-01');
        expect(pastValidation.valid).toBe(true);
      });

      it('follows the Rapa Nui calendar instead of mainland or UTC/European device clocks', () => {
        vi.useFakeTimers();
        // Santiago 00:30 on Sept 10 is still Sept 9 22:30 in Rapa Nui.
        vi.setSystemTime(new Date('2026-09-10T03:30:00.000Z'));
        const { result } = renderHook(() => usePatientValidation());
        const previousTz = process.env.TZ;

        try {
          for (const zone of ['Pacific/Easter', 'America/Santiago', 'UTC', 'Europe/Madrid']) {
            process.env.TZ = zone;
            expect(result.current.validateAdmissionDate('2026-09-10').valid, zone).toBe(false);
            expect(result.current.validateAdmissionDate('2026-09-09').valid, zone).toBe(true);
          }

          // Exact Rapa Nui midnight of Sept 10, while Honolulu is still on Sept 9.
          vi.setSystemTime(new Date('2026-09-10T05:00:00.000Z'));
          process.env.TZ = 'Pacific/Honolulu';
          expect(result.current.validateAdmissionDate('2026-09-10').valid).toBe(true);
        } finally {
          process.env.TZ = previousTz;
        }
      });

      it('does not falsely flag empty or malformed dates as future', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-09-09T15:00:00.000Z'));
        const { result } = renderHook(() => usePatientValidation());

        expect(result.current.validateAdmissionDate('').valid).toBe(true);
        expect(result.current.validateAdmissionDate('invalid').valid).toBe(true);
      });
    });

    describe('processFieldValue', () => {
      it('should route patientName to formatPatientName', () => {
        const { result } = renderHook(() => usePatientValidation());
        const res = result.current.processFieldValue('patientName', 'juan perez');
        expect(res.value).toBe('Juan Perez');
      });

      it('should route rut to validateRut', () => {
        const { result } = renderHook(() => usePatientValidation());
        const res = result.current.processFieldValue('rut', '14636523k');
        expect(res.value).toBe('14.636.523-K');
      });

      it('should route admissionDate to validateAdmissionDate', () => {
        const { result } = renderHook(() => usePatientValidation());
        const res = result.current.processFieldValue('admissionDate', '2000-01-01');
        expect(res.valid).toBe(true);
      });

      it('should return other fields as-is', () => {
        const { result } = renderHook(() => usePatientValidation());
        const res = result.current.processFieldValue('age', '25');
        expect(res.valid).toBe(true);
        expect(res.value).toBe('25');
      });
    });
  });
});

describe('useScrollLock', () => {
  describe('useScrollLock', () => {
    beforeEach(() => {
      // Reset body style
      document.body.style.overflow = '';
    });

    afterEach(() => {
      document.body.style.overflow = '';
    });

    it('should lock scroll when isActive is true', () => {
      renderHook(() => useScrollLock(true));
      expect(document.body.style.overflow).toBe('hidden');
    });

    it('should not lock scroll when isActive is false', () => {
      renderHook(() => useScrollLock(false));
      expect(document.body.style.overflow).toBe('');
    });

    it('should keep scroll locked if at least one hook is active', () => {
      const { unmount: unmount1 } = renderHook(() => useScrollLock(true));
      const { unmount: unmount2 } = renderHook(() => useScrollLock(true));

      expect(document.body.style.overflow).toBe('hidden');

      unmount1();
      expect(document.body.style.overflow).toBe('hidden');

      unmount2();
      expect(document.body.style.overflow).toBe('');
    });

    it('should unlock scroll when all hooks are unmounted', () => {
      const { unmount: unmount1 } = renderHook(() => useScrollLock(true));
      const { unmount: unmount2 } = renderHook(() => useScrollLock(true));

      unmount1();
      unmount2();

      expect(document.body.style.overflow).toBe('');
    });

    it('should update scroll state when isActive changes', () => {
      const { rerender } = renderHook(({ active }) => useScrollLock(active), {
        initialProps: { active: false },
      });

      expect(document.body.style.overflow).toBe('');

      rerender({ active: true });
      expect(document.body.style.overflow).toBe('hidden');

      rerender({ active: false });
      expect(document.body.style.overflow).toBe('');
    });
  });
});
