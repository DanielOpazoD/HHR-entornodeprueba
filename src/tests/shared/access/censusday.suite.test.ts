import {
  canApplyPreviousDayCudyr,
  canCleanInvalidEpisodeDay,
  canReleaseClosedWindowRefusals,
  canWriteCensusDay,
} from '@/shared/access/censusDayWriteAccessPolicy';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import {
  canAccessSpecialAppModuleRoute,
  resolvePassiveBackupEditableModule,
} from '@/shared/access/operationalAccessPolicySupport';
import {
  GENERAL_LOGIN_ROLES,
  getManagedRoleOptions,
  isGeneralLoginRole,
  isManagedUserRole,
  isUserRole,
  resolveRoleAccess,
} from '@/shared/access/roleAccessMatrix';
import {
  ACTIONS,
  canDoAction,
  canEditModule,
  getVisibleModules,
  isAdmin,
  ROLES,
} from '@/shared/access/rolePermissions';
import { afterEach, describe, expect, it } from 'vitest';

describe('censusDayWriteAccessPolicy', () => {
  const HOUR_MS = 60 * 60 * 1000;
  /** Rapa Nui midnight of 2026-11-15 and 2026-11-16, summer time (UTC-5). */
  const MIDNIGHT_15 = Date.parse('2026-11-15T05:00:00.000Z');
  const MIDNIGHT_16 = Date.parse('2026-11-16T05:00:00.000Z');
  /** 10:00 in Rapa Nui on 2026-11-15. */
  const NOW = MIDNIGHT_15 + 10 * HOUR_MS;

  const ROLES = [
    'admin',
    'nurse_hospital',
    'editor',
    'viewer',
    'doctor_urgency',
    'doctor_specialist',
    undefined,
    null,
    'Admin',
    'enfermera',
  ] as const;

  /** Day → inside the nurse window at NOW: from 24 h before to 48 h after its Rapa Nui midnight. */
  const DAYS: ReadonlyArray<readonly [string, boolean]> = [
    ['2026-11-13', false],
    ['2026-11-14', true],
    ['2026-11-15', true],
    ['2026-11-16', true],
    ['2026-11-17', false],
    ['2026-11-1', false],
    ['', false],
  ];

  const originalTimezone = process.env.TZ;

  describe.each([
    'Pacific/Easter',
    'America/Santiago',
    'UTC',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ])('«¿puede escribir este día?» per operation, on a device in %s', timezone => {
    afterEach(() => {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    });

    it('frees only the administrator from the window when editing the census or correcting from Rayen', () => {
      process.env.TZ = timezone;
      for (const role of ROLES) {
        const isAdmin = isAdminAppRole(role ?? undefined);
        expect(isAdmin, String(role)).toBe(role === 'admin');
        for (const [day, inside] of DAYS) {
          expect(canWriteCensusDay(day, isAdmin, NOW), `${String(role)} ${day}`).toBe(
            isAdmin || inside
          );
        }
      }
    });

    it('keeps the invalid-episode cleanup inside the window for every role, the administrator too', () => {
      process.env.TZ = timezone;
      for (const [day, inside] of DAYS) {
        expect(canCleanInvalidEpisodeDay(day, NOW), day).toBe(inside);
        // The difference that keeps two predicates: the administrator corrects, but never cleans,
        // a day outside the window.
        if (!inside) expect(canWriteCensusDay(day, true, NOW), day).toBe(true);
      }
    });

    it('closes the window at the exact hospital instant, 48 h after the day starts', () => {
      process.env.TZ = timezone;
      expect(canWriteCensusDay('2026-11-14', false, MIDNIGHT_16 - 1)).toBe(true);
      expect(canWriteCensusDay('2026-11-14', false, MIDNIGHT_16)).toBe(false);
      expect(canCleanInvalidEpisodeDay('2026-11-14', MIDNIGHT_16 - 1)).toBe(true);
      expect(canCleanInvalidEpisodeDay('2026-11-14', MIDNIGHT_16)).toBe(false);
      expect(canWriteCensusDay('2026-11-14', true, MIDNIGHT_16)).toBe(true);
    });
  });

  describe('CUDYR of the previous census day from a Rayen run', () => {
    it('needs the administrator or hospital nursing and the calendar day before the source', () => {
      for (const role of ROLES) {
        const allowed = role === 'admin' || role === 'nurse_hospital';
        expect(
          canApplyPreviousDayCudyr({ role, censusDay: '2026-11-14', sourceDate: '2026-11-15' }),
          String(role)
        ).toBe(allowed);
        for (const censusDay of ['2026-11-13', '2026-11-15', '2026-11-16']) {
          expect(
            canApplyPreviousDayCudyr({ role, censusDay, sourceDate: '2026-11-15' }),
            `${String(role)} ${censusDay}`
          ).toBe(false);
        }
      }
      // A calendar day, not 48 h, and across a month and a year.
      expect(
        canApplyPreviousDayCudyr({
          role: 'admin',
          censusDay: '2026-10-31',
          sourceDate: '2026-11-01',
        })
      ).toBe(true);
      expect(
        canApplyPreviousDayCudyr({
          role: 'admin',
          censusDay: '2025-12-31',
          sourceDate: '2026-01-01',
        })
      ).toBe(true);
      expect(
        canApplyPreviousDayCudyr({
          role: 'admin',
          censusDay: '2026-11-14',
          sourceDate: '2026-11-1',
        })
      ).toBe(false);
      expect(canApplyPreviousDayCudyr({ role: 'admin', censusDay: '', sourceDate: '' })).toBe(
        false
      );
    });
  });

  describe('releasing census sends refused after the window closed', () => {
    it('belongs to hospital nursing only', () => {
      for (const role of ROLES) {
        expect(canReleaseClosedWindowRefusals(role), String(role)).toBe(role === 'nurse_hospital');
      }
    });
  });
});

describe('operationalAccessPolicySupport', () => {
  describe('operationalAccessPolicySupport', () => {
    it('maps passive backup verification only for supported operational modules', () => {
      expect(resolvePassiveBackupEditableModule('CENSUS')).toBe('CENSUS');
      expect(resolvePassiveBackupEditableModule('NURSING_HANDOFF')).toBe('NURSING_HANDOFF');
      expect(resolvePassiveBackupEditableModule('MEDICAL_HANDOFF')).toBeNull();
    });

    it('resolves route overrides only for modules with special access handling', () => {
      expect(
        canAccessSpecialAppModuleRoute({
          module: 'AUDIT',
          isAuditAllowed: true,
          canManageBackupFiles: false,
          canUseAdminMaintenance: false,
          allowRoleManagementBootstrap: false,
        })
      ).toBe(true);

      expect(
        canAccessSpecialAppModuleRoute({
          module: 'ROLE_MANAGEMENT',
          isAuditAllowed: false,
          canManageBackupFiles: false,
          canUseAdminMaintenance: false,
          allowRoleManagementBootstrap: true,
        })
      ).toBe(true);

      expect(
        canAccessSpecialAppModuleRoute({
          module: 'CENSUS',
          isAuditAllowed: false,
          canManageBackupFiles: false,
          canUseAdminMaintenance: false,
          allowRoleManagementBootstrap: false,
        })
      ).toBeNull();
    });
  });
});

describe('roleAccessMatrix', () => {
  describe('roleAccessMatrix', () => {
    it('allows doctor_specialist as a general login role', () => {
      expect(isGeneralLoginRole('doctor_specialist')).toBe(true);
      expect(GENERAL_LOGIN_ROLES).toContain('doctor_specialist');
    });

    it('keeps viewer as a general login role', () => {
      expect(isGeneralLoginRole('viewer')).toBe(true);
    });

    it('exposes only managed roles in role management options', () => {
      expect(getManagedRoleOptions().map(option => option.role)).toEqual([
        'admin',
        'nurse_hospital',
        'doctor_urgency',
        'doctor_specialist',
        'viewer',
      ]);
      expect(isManagedUserRole('doctor_specialist')).toBe(true);
      expect(isManagedUserRole('viewer')).toBe(true);
    });

    it('resolves specialist role with restricted census and medical capabilities', () => {
      expect(resolveRoleAccess('doctor_specialist')).toMatchObject({
        modules: ['CENSUS', 'MEDICAL_HANDOFF'],
        canEdit: ['MEDICAL_HANDOFF'],
        censusAccessProfile: 'specialist',
        specialistRestrictedMedicalAccess: true,
        canEditClinicalDocumentDrafts: true,
      });
    });

    it('keeps admin system modules visible in the app shell', () => {
      expect(resolveRoleAccess('admin').modules).toEqual(
        expect.arrayContaining(['PATIENT_MASTER_INDEX', 'DATA_MAINTENANCE', 'DIAGNOSTICS'])
      );
      expect(resolveRoleAccess('admin').canEdit).toEqual(
        expect.arrayContaining(['PATIENT_MASTER_INDEX', 'DATA_MAINTENANCE', 'DIAGNOSTICS'])
      );
    });

    it('keeps nurse_hospital with medical handoff visibility but without edit permission', () => {
      expect(resolveRoleAccess('nurse_hospital')).toMatchObject({
        modules: expect.arrayContaining(['CENSUS', 'MEDICAL_HANDOFF']),
      });
      expect(resolveRoleAccess('nurse_hospital').canEdit).toEqual(
        expect.arrayContaining(['CENSUS'])
      );
      expect(resolveRoleAccess('nurse_hospital').canEdit).not.toContain('MEDICAL_HANDOFF');
    });

    it('accepts only the domain roles as a role, never free text or object keys', () => {
      for (const role of [
        'admin',
        'nurse_hospital',
        'doctor_urgency',
        'doctor_specialist',
        'viewer',
        'editor',
      ]) {
        expect(isUserRole(role)).toBe(true);
      }
      // A prototype key used to reach the permission tables as a function and break them.
      for (const value of [
        'hacker',
        '',
        'ADMIN',
        ' admin',
        'constructor',
        'toString',
        undefined,
        null,
        1,
      ]) {
        expect(isUserRole(value)).toBe(false);
      }
    });
  });
});

describe('rolePermissions', () => {
  describe('permissions.ts - Security Critical Tests', () => {
    describe('isAdmin', () => {
      it('should return true for admin role', () => {
        expect(isAdmin(ROLES.ADMIN)).toBe(true);
      });

      it('should return false for non-admin roles', () => {
        expect(isAdmin(ROLES.NURSE_HOSPITAL)).toBe(false);
        expect(isAdmin(ROLES.DOCTOR_URGENCY)).toBe(false);
        expect(isAdmin(ROLES.VIEWER)).toBe(false);
      });

      it('should return false for undefined role', () => {
        expect(isAdmin(undefined)).toBe(false);
      });
    });

    describe('canEditModule - Security Gate', () => {
      it('admin should be able to edit all modules', () => {
        expect(canEditModule(ROLES.ADMIN, 'CENSUS')).toBe(true);
        expect(canEditModule(ROLES.ADMIN, 'CUDYR')).toBe(true);
        expect(canEditModule(ROLES.ADMIN, 'NURSING_HANDOFF')).toBe(true);
        expect(canEditModule(ROLES.ADMIN, 'MEDICAL_HANDOFF')).toBe(true);
        expect(canEditModule(ROLES.ADMIN, 'BACKUP_FILES')).toBe(true);
        expect(canEditModule(ROLES.ADMIN, 'AUDIT')).toBe(true);
      });

      it('nurse_hospital should edit CENSUS, CUDYR and NURSING_HANDOFF but not MEDICAL_HANDOFF', () => {
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'CENSUS')).toBe(true);
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'CUDYR')).toBe(true);
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'NURSING_HANDOFF')).toBe(true);
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'MEDICAL_HANDOFF')).toBe(false);
        // Should NOT edit these:
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'BACKUP_FILES')).toBe(false);
        expect(canEditModule(ROLES.NURSE_HOSPITAL, 'AUDIT')).toBe(false);
      });

      it('doctor_urgency should only edit MEDICAL_HANDOFF', () => {
        expect(canEditModule(ROLES.DOCTOR_URGENCY, 'CENSUS')).toBe(false);
        expect(canEditModule(ROLES.DOCTOR_URGENCY, 'CUDYR')).toBe(false);
        expect(canEditModule(ROLES.DOCTOR_URGENCY, 'NURSING_HANDOFF')).toBe(false);
        expect(canEditModule(ROLES.DOCTOR_URGENCY, 'MEDICAL_HANDOFF')).toBe(true);
      });

      it('doctor_specialist should only edit MEDICAL_HANDOFF', () => {
        expect(canEditModule(ROLES.DOCTOR_SPECIALIST, 'CENSUS')).toBe(false);
        expect(canEditModule(ROLES.DOCTOR_SPECIALIST, 'MEDICAL_HANDOFF')).toBe(true);
        expect(canEditModule(ROLES.DOCTOR_SPECIALIST, 'AUDIT')).toBe(false);
      });

      it('viewer should NOT edit anything', () => {
        expect(canEditModule(ROLES.VIEWER, 'CENSUS')).toBe(false);
      });

      it('undefined role should NOT edit anything', () => {
        expect(canEditModule(undefined, 'CENSUS')).toBe(false);
        expect(canEditModule(undefined, 'AUDIT')).toBe(false);
      });
    });

    describe('getVisibleModules', () => {
      it('admin should see all modules', () => {
        const modules = getVisibleModules(ROLES.ADMIN);
        expect(modules).toContain('CENSUS');
        expect(modules).toContain('CUDYR');
        expect(modules).toContain('NURSING_HANDOFF');
        expect(modules).toContain('MEDICAL_HANDOFF');
        expect(modules).toContain('BACKUP_FILES');
        expect(modules).toContain('AUDIT');
      });

      it('nurse_hospital should see CENSUS, CUDYR, NURSING_HANDOFF and MEDICAL_HANDOFF', () => {
        const modules = getVisibleModules(ROLES.NURSE_HOSPITAL);
        expect(modules).toContain('CENSUS');
        expect(modules).toContain('CUDYR');
        expect(modules).toContain('NURSING_HANDOFF');
        expect(modules).toContain('MEDICAL_HANDOFF');
        expect(modules).not.toContain('BACKUP_FILES');
        expect(modules).not.toContain('AUDIT');
      });

      it('doctor_urgency should see CENSUS, NURSING_HANDOFF, MEDICAL_HANDOFF', () => {
        const modules = getVisibleModules(ROLES.DOCTOR_URGENCY);
        expect(modules).toContain('CENSUS');
        expect(modules).toContain('NURSING_HANDOFF');
        expect(modules).toContain('MEDICAL_HANDOFF');
        expect(modules).not.toContain('CUDYR');
        expect(modules).not.toContain('AUDIT');
      });

      it('viewer should only see CENSUS', () => {
        const modules = getVisibleModules(ROLES.VIEWER);
        expect(modules).toEqual(['CENSUS']);
      });

      it('doctor_specialist should only see CENSUS and MEDICAL_HANDOFF', () => {
        const modules = getVisibleModules(ROLES.DOCTOR_SPECIALIST);
        expect(modules).toEqual(['CENSUS', 'MEDICAL_HANDOFF']);
      });

      it('undefined role should default to CENSUS only', () => {
        const modules = getVisibleModules(undefined);
        expect(modules).toEqual(['CENSUS']);
      });
    });

    describe('getVisibleModules per module', () => {
      it('should return true if module is in visible list', () => {
        expect(getVisibleModules(ROLES.NURSE_HOSPITAL).includes('CENSUS')).toBe(true);
        expect(getVisibleModules(ROLES.VIEWER).includes('CENSUS')).toBe(true);
      });

      it('should return false if module is NOT in visible list', () => {
        expect(getVisibleModules(ROLES.VIEWER).includes('AUDIT')).toBe(false);
        expect(getVisibleModules(ROLES.DOCTOR_URGENCY).includes('CUDYR')).toBe(false);
      });
    });
  });

  // Module views and actions by role (formerly src/tests/integration/permissions.test.ts). Edit cases
  // that repeated the canEditModule gate above stay there once.
  describe('Permissions System (RBAC)', () => {
    describe('Admin Role', () => {
      const role = ROLES.ADMIN;

      it('should have access to all modules', () => {
        expect(getVisibleModules(role).includes('CENSUS')).toBe(true);
        expect(getVisibleModules(role).includes('CUDYR')).toBe(true);
        expect(getVisibleModules(role).includes('AUDIT')).toBe(true);
        expect(getVisibleModules(role).includes('COMMUNICATIONS')).toBe(true);
      });

      it('should be allowed to perform critical admin actions', () => {
        expect(canDoAction(role, ACTIONS.RECORD_DELETE)).toBe(true);
        expect(canDoAction(role, ACTIONS.AUDIT_READ)).toBe(true);
        expect(canDoAction(role, ACTIONS.DEMO_DATA_GENERATE)).toBe(true);
      });
    });

    describe('Nurse Hospital Role', () => {
      const role = ROLES.NURSE_HOSPITAL;

      it('should have access to core clinical modules', () => {
        expect(getVisibleModules(role).includes('CENSUS')).toBe(true);
        expect(getVisibleModules(role).includes('CUDYR')).toBe(true);
        expect(getVisibleModules(role).includes('NURSING_HANDOFF')).toBe(true);
      });

      it('should NOT have access to AUDIT or COMMUNICATIONS config', () => {
        expect(getVisibleModules(role).includes('AUDIT')).toBe(false);
        expect(getVisibleModules(role).includes('COMMUNICATIONS')).toBe(false);
      });

      it('should be allowed to delete records but NOT read audit logs', () => {
        expect(canDoAction(role, ACTIONS.RECORD_DELETE)).toBe(true);
        expect(canDoAction(role, ACTIONS.AUDIT_READ)).toBe(false);
      });

      it('should be allowed to discharge and transfer patients', () => {
        expect(canDoAction(role, ACTIONS.PATIENT_DISCHARGE)).toBe(true);
        expect(canDoAction(role, ACTIONS.PATIENT_TRANSFER)).toBe(true);
      });
    });

    describe('Doctor Urgency Role', () => {
      const role = ROLES.DOCTOR_URGENCY;

      it('should have limited module access', () => {
        expect(getVisibleModules(role).includes('CENSUS')).toBe(true);
        expect(getVisibleModules(role).includes('MEDICAL_HANDOFF')).toBe(true);
        expect(getVisibleModules(role).includes('CUDYR')).toBe(false);
      });

      it('should be allowed to sign medical handoff', () => {
        expect(canDoAction(role, ACTIONS.HANDOFF_MEDICAL_SIGN)).toBe(true);
      });

      it('should NOT be allowed to write patient data or delete records', () => {
        expect(canDoAction(role, ACTIONS.PATIENT_WRITE)).toBe(false);
        expect(canDoAction(role, ACTIONS.RECORD_DELETE)).toBe(false);
      });
    });

    describe('Viewer Role', () => {
      it('should be strictly read-only', () => {
        expect(canEditModule(ROLES.VIEWER, 'CENSUS')).toBe(false);
        expect(canDoAction(ROLES.VIEWER, ACTIONS.PATIENT_WRITE)).toBe(false);
      });
    });

    describe('Guest / No Role', () => {
      it('should default to read-only censo access', () => {
        expect(getVisibleModules(undefined).includes('CENSUS')).toBe(true);
        expect(canEditModule(undefined, 'CENSUS')).toBe(false);
        expect(canDoAction(undefined, ACTIONS.PATIENT_WRITE)).toBe(false);
      });
    });
  });
});
