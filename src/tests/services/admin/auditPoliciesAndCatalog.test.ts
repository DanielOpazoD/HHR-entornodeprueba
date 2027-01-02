import { describe, expect, it } from 'vitest';

import {
  canAccessAuditSensitivePanelsForRole,
  canAccessAuditViewForRole,
  canExportAuditDataForRole,
} from '@/shared/access/operationalAccessPolicy';
import {
  buildBedMovementAuditDetails,
  buildDischargeDiagnosisChangeAuditDetails,
  buildDischargeUndoAuditDetails,
} from '@/services/admin/auditClinicalEventCatalog';
import {
  VIEW_THROTTLE_WINDOW_MS,
  buildNextViewThrottleState,
  parseViewThrottleState,
  serializeViewThrottleState,
  shouldExcludeAuditEmail,
  shouldThrottleAuditViewAction,
} from '@/services/admin/auditViewThrottle';
import { normalizeAuditTrailEvent } from '@/features/admin/services/auditTrail/auditTrailNormalize';
import type { AuditLogEntry } from '@/types/auditLogTypes';

describe('auditAccessPolicy', () => {
  it('allows audit view only for roles with explicit audit permission', () => {
    expect(canAccessAuditViewForRole('admin')).toBe(true);
    expect(canAccessAuditViewForRole('nurse_hospital')).toBe(false);
    expect(canAccessAuditViewForRole('viewer')).toBe(false);
    expect(canAccessAuditViewForRole(undefined)).toBe(false);
  });

  it('restricts sensitive audit panels to administrators', () => {
    expect(canAccessAuditSensitivePanelsForRole('admin')).toBe(true);
    expect(canAccessAuditSensitivePanelsForRole('editor')).toBe(false);
    expect(canAccessAuditSensitivePanelsForRole('nurse_hospital')).toBe(false);
  });

  it('keeps export permissions aligned with role actions', () => {
    expect(canExportAuditDataForRole('admin')).toBe(true);
    expect(canExportAuditDataForRole('nurse_hospital')).toBe(true);
    expect(canExportAuditDataForRole('viewer')).toBe(false);
  });
});

describe('auditClinicalEventCatalog', () => {
  it('builds clinically meaningful bed movement details', () => {
    expect(
      buildBedMovementAuditDetails({
        movementKind: 'move',
        patientName: 'Paciente Uno',
        sourceBed: 'R1',
        targetBed: 'R2',
        previousLocation: 'R1',
        newLocation: 'R2',
      })
    ).toEqual({
      clinicalEvent: 'Movimiento de paciente entre camas',
      movementKind: 'move',
      patientName: 'Paciente Uno',
      sourceBed: 'R1',
      targetBed: 'R2',
      previousLocation: 'R1',
      newLocation: 'R2',
    });
  });

  it('builds clinically meaningful discharge undo details', () => {
    expect(
      buildDischargeUndoAuditDetails({
        dischargeId: 'd-1',
        patientName: 'Paciente Dos',
        restoredBed: 'R3',
      })
    ).toEqual({
      clinicalEvent: 'Reversión de alta',
      movementKind: 'undo_discharge',
      dischargeId: 'd-1',
      patientName: 'Paciente Dos',
      restoredBed: 'R3',
    });
  });
});

describe('auditViewThrottle', () => {
  it('never excludes institutional shared accounts or any clinical account from audit', () => {
    expect(shouldExcludeAuditEmail('hospitalizados@hospitalhangaroa.cl')).toBe(false);
    expect(shouldExcludeAuditEmail('enfermeria.hospitalizados@hospitalhangaroa.cl')).toBe(false);
    expect(shouldExcludeAuditEmail('daniel.opazo@hospitalhangaroa.cl')).toBe(false);
    expect(shouldExcludeAuditEmail('doctor@hospital.cl')).toBe(false);
    expect(shouldExcludeAuditEmail(undefined)).toBe(false);
  });

  it('parses invalid serialized state defensively', () => {
    expect(parseViewThrottleState(null)).toEqual({});
    expect(parseViewThrottleState('')).toEqual({});
    expect(parseViewThrottleState('{invalid')).toEqual({});
    expect(parseViewThrottleState('"string"')).toEqual({});
  });

  it('serializes and updates throttle state only for VIEW actions', () => {
    const nextState = buildNextViewThrottleState('VIEW_PATIENT', {}, '2026-04-04T12:00:00.000Z');

    expect(parseViewThrottleState(serializeViewThrottleState(nextState))).toEqual({
      VIEW_PATIENT: '2026-04-04T12:00:00.000Z',
    });
    expect(buildNextViewThrottleState('USER_LOGIN', nextState, '2026-04-04T12:01:00.000Z')).toEqual(
      nextState
    );
  });

  it('throttles repeated VIEW actions inside the configured window', () => {
    const state = {
      VIEW_PATIENT: '2026-04-04T12:00:00.000Z',
    };

    expect(
      shouldThrottleAuditViewAction('VIEW_PATIENT', state, Date.parse('2026-04-04T12:10:00.000Z'))
    ).toBe(true);
    expect(
      shouldThrottleAuditViewAction(
        'VIEW_PATIENT',
        state,
        Date.parse('2026-04-04T12:15:00.000Z'),
        VIEW_THROTTLE_WINDOW_MS
      )
    ).toBe(false);
    expect(
      shouldThrottleAuditViewAction('USER_LOGIN', state, Date.parse('2026-04-04T12:15:00.000Z'))
    ).toBe(false);
  });
});

describe('clinical discharge diagnosis audit', () => {
  it('builds explicit clinical details for discharge diagnosis changes', () => {
    expect(
      buildDischargeDiagnosisChangeAuditDetails({
        patientName: 'Paciente Uno',
        movementId: 'd-1',
        movementLabel: 'Alta',
        previousDiagnosis: 'Neumonia',
        nextDiagnosis: 'Neumonia resuelta',
      })
    ).toEqual({
      clinicalEvent: 'Actualización de diagnóstico de egreso',
      patientName: 'Paciente Uno',
      movementId: 'd-1',
      movementLabel: 'Alta',
      changes: {
        diagnosis: {
          old: 'Neumonia',
          new: 'Neumonia resuelta',
        },
      },
    });
  });

  it('shows the discharge diagnosis change as before and after in the audit trail', () => {
    const log: AuditLogEntry = {
      id: 'audit-1',
      userId: 'doctor@example.com',
      action: 'PATIENT_DISCHARGE_DIAGNOSIS_CHANGED',
      entityType: 'discharge',
      entityId: 'd-1',
      details: buildDischargeDiagnosisChangeAuditDetails({
        patientName: 'Paciente Uno',
        movementId: 'd-1',
        movementLabel: 'Alta',
        previousDiagnosis: 'Neumonia',
        nextDiagnosis: 'Neumonia resuelta',
      }),
      patientIdentifier: '11.111.111-1',
      recordDate: '2026-05-29',
      timestamp: '2026-05-29T12:00:00.000Z',
    };

    expect(normalizeAuditTrailEvent(log)).toMatchObject({
      category: 'change',
      label: 'Diagnóstico de egreso',
      detail: 'Alta',
      patient: { name: 'Paciente Uno', document: '11.111.111-1' },
      changes: [{ field: 'Diagnóstico', before: 'Neumonia', after: 'Neumonia resuelta' }],
    });
  });
});
