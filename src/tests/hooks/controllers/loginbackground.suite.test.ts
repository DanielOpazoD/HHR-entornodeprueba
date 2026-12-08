// @vitest-environment jsdom
import {
  LOGIN_BACKGROUND_MODE_STORAGE_KEY,
  persistLoginBackgroundMode,
  resolveInitialLoginBackgroundMode,
  resolveLoginBackgroundImage,
  resolveTimeBasedLoginBackgroundMode,
} from '@/hooks/controllers/loginBackgroundModeController';
import { usePatientLifecycleAuditLoggers } from '@/hooks/controllers/usePatientLifecycleAuditLoggers';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('loginBackgroundModeController', () => {
  describe('shared loginBackgroundModeController', () => {
    beforeEach(() => {
      window.localStorage.clear();
    });

    it('resolves the stored login background mode before falling back to time', () => {
      window.localStorage.setItem(LOGIN_BACKGROUND_MODE_STORAGE_KEY, 'night');

      expect(resolveInitialLoginBackgroundMode()).toBe('night');
    });

    it('persists the login background mode for startup shells', () => {
      persistLoginBackgroundMode('day');

      expect(window.localStorage.getItem(LOGIN_BACKGROUND_MODE_STORAGE_KEY)).toBe('day');
    });

    it('resolves day and night assets from the shared UI contract', () => {
      expect(resolveLoginBackgroundImage('day')).toBe('/images/login/hhr-login-day.webp');
      expect(resolveLoginBackgroundImage('night')).toBe('/images/login/hhr-login-night.webp');
    });

    it('uses day mode only during daytime hours', () => {
      expect(resolveTimeBasedLoginBackgroundMode(new Date('2026-04-24T12:00:00'))).toBe('day');
      expect(resolveTimeBasedLoginBackgroundMode(new Date('2026-04-24T23:00:00'))).toBe('night');
    });

    it('reads daytime on the hospital clock, not the device clock', () => {
      // 12:30Z on Apr 24 is 08:30 in Santiago but still 06:30 in Rapa Nui (UTC-6).
      expect(resolveTimeBasedLoginBackgroundMode(new Date('2026-04-24T12:30:00.000Z'))).toBe(
        'night'
      );
      // 14:00Z is 08:00 in Rapa Nui: the day background starts with the hospital morning.
      expect(resolveTimeBasedLoginBackgroundMode(new Date('2026-04-24T14:00:00.000Z'))).toBe('day');
    });
  });
});

describe('usePatientLifecycleAuditLoggers', () => {
  const renderLoggers = () => {
    const logEvent = vi.fn();
    const { result } = renderHook(() => usePatientLifecycleAuditLoggers(logEvent));
    return { logEvent, loggers: result.current };
  };

  describe('usePatientLifecycleAuditLoggers', () => {
    it('logPatientAdmission emits PATIENT_ADMITTED with the bed-scoped details', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logPatientAdmission('H5C1', 'Paciente Demo', '11.111.111-1', '2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'PATIENT_ADMITTED',
        'patient',
        'H5C1',
        { patientName: 'Paciente Demo', bedId: 'H5C1' },
        '11.111.111-1',
        '2026-05-03'
      );
    });

    it('logPatientDischarge emits PATIENT_DISCHARGED with status and rut details', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logPatientDischarge('H5C2', 'Paciente A', '22.222.222-2', 'alta', '2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'PATIENT_DISCHARGED',
        'discharge',
        'H5C2',
        { patientName: 'Paciente A', status: 'alta', bedId: 'H5C2', rut: '22.222.222-2' },
        '22.222.222-2',
        '2026-05-03'
      );
    });

    it('logPatientTransfer emits PATIENT_TRANSFERRED with destination details', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logPatientTransfer('H5C3', 'Paciente T', '33.333.333-3', 'HSV', '2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'PATIENT_TRANSFERRED',
        'transfer',
        'H5C3',
        { patientName: 'Paciente T', destination: 'HSV', bedId: 'H5C3', rut: '33.333.333-3' },
        '33.333.333-3',
        '2026-05-03'
      );
    });

    it('logPatientCleared emits PATIENT_CLEARED', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logPatientCleared('H5C1', 'Paciente C', '44.444.444-4', '2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'PATIENT_CLEARED',
        'patient',
        'H5C1',
        { patientName: 'Paciente C', bedId: 'H5C1' },
        '44.444.444-4',
        '2026-05-03'
      );
    });

    it('logDailyRecordDeleted emits DAILY_RECORD_DELETED with date', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logDailyRecordDeleted('2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'DAILY_RECORD_DELETED',
        'dailyRecord',
        '2026-05-03',
        { date: '2026-05-03' },
        undefined,
        '2026-05-03'
      );
    });

    it('logDailyRecordCreated emits DAILY_RECORD_CREATED including copiedFrom when present', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logDailyRecordCreated('2026-05-03', '2026-05-02');

      expect(logEvent).toHaveBeenCalledWith(
        'DAILY_RECORD_CREATED',
        'dailyRecord',
        '2026-05-03',
        { date: '2026-05-03', copiedFrom: '2026-05-02' },
        undefined,
        '2026-05-03'
      );
    });

    it('logDailyRecordCreated leaves copiedFrom undefined when omitted', () => {
      const { logEvent, loggers } = renderLoggers();
      loggers.logDailyRecordCreated('2026-05-03');

      expect(logEvent).toHaveBeenCalledWith(
        'DAILY_RECORD_CREATED',
        'dailyRecord',
        '2026-05-03',
        { date: '2026-05-03', copiedFrom: undefined },
        undefined,
        '2026-05-03'
      );
    });
  });
});
