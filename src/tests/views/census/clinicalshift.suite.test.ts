import {
  isMovementDateAllowed,
  isMovementDateTimeAllowed,
  MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR,
  resolveMovementDateForRecordShift,
  resolveMovementDateTimeBounds,
  resolveMovementDateTimeValidationError,
  resolveMovementEditorInitialDate,
  resolveMovementTimeInputMax,
} from '@/features/census/controllers/clinicalShiftCalendarController';
import { fail, failWithCode, ok } from '@/features/census/controllers/controllerResult';
import {
  buildCesareanLaborButtonModels,
  buildDeliveryRouteButtonModels,
  buildDeliveryRouteDraft,
  canSaveDeliveryRouteDraft,
  normalizeDeliveryRouteDate,
  resolveDeliveryRouteIconColor,
  resolveDeliveryRoutePopoverPosition,
  resolveDeliveryRoutePopoverToggle,
  resolveDeliveryRouteTitle,
  resolveHasPersistedDeliveryRoute,
} from '@/features/census/controllers/deliveryRoutePopoverController';
import { getUndoMovementErrorMessage } from '@/features/census/controllers/patientMovementUndoErrorPresentation';
import {
  buildDefaultFugaAutomaticMessage,
  normalizeRecipientList,
  resolveFugaRecipients,
  validateFugaNotificationRequest,
} from '@/features/census/domain/fugaNotificationPolicy';
import { resolveConflictSnapshotRecoveryState } from '@/features/clinical-conflicts/application/conflictSnapshotRecoveryPresentation';
import { describe, expect, it } from 'vitest';

describe('clinicalShiftCalendarController', () => {
  describe('clinicalShiftCalendarController', () => {
    it('infers next day for madrugada movement time', () => {
      expect(resolveMovementDateForRecordShift('2026-02-14', undefined, '08:30')).toBe(
        '2026-02-15'
      );
      expect(resolveMovementDateForRecordShift('2026-02-14', undefined, '09:00')).toBe(
        '2026-02-14'
      );
    });

    it('resolves movement date bounds from clinical shift', () => {
      const bounds = resolveMovementDateTimeBounds('2024-12-11');
      expect(bounds.minDate).toBe('2024-12-11');
      expect(bounds.maxDate).toBe('2024-12-12');
      expect(bounds.nextDayMaxTime).toBe('07:59');
    });

    it('accepts only record date and next day as movement date', () => {
      expect(isMovementDateAllowed('2024-12-11', '2024-12-11')).toBe(true);
      expect(isMovementDateAllowed('2024-12-11', '2024-12-12')).toBe(true);
      expect(isMovementDateAllowed('2024-12-11', '2024-12-13')).toBe(false);
    });

    it('limits next-day time to night cutoff', () => {
      expect(isMovementDateTimeAllowed('2024-12-11', '2024-12-11', '14:00')).toBe(true);
      expect(isMovementDateTimeAllowed('2024-12-11', '2024-12-12', '02:00')).toBe(true);
      expect(isMovementDateTimeAllowed('2024-12-11', '2024-12-12', '10:00')).toBe(false);
      // 2026-02-14 -> next day sunday => cutoff 09:00
      expect(isMovementDateTimeAllowed('2026-02-14', '2026-02-15', '08:59')).toBe(true);
      expect(isMovementDateTimeAllowed('2026-02-14', '2026-02-15', '09:00')).toBe(false);
    });

    it('rejects invalid time formats and out-of-range minutes', () => {
      expect(isMovementDateTimeAllowed('2024-12-11', '2024-12-12', '25:00')).toBe(false);
      expect(isMovementDateTimeAllowed('2024-12-11', '2024-12-12', '08:99')).toBe(false);
    });

    it('normalizes invalid or missing movement time conservatively when inferring date', () => {
      expect(resolveMovementDateForRecordShift('2026-02-14', undefined, 'XX:YY')).toBe(
        '2026-02-14'
      );
      expect(resolveMovementDateForRecordShift('2026-02-14', undefined, undefined)).toBe(
        '2026-02-14'
      );
    });

    it('exposes canonical validation error for out-of-range date time', () => {
      expect(
        resolveMovementDateTimeValidationError({
          recordDate: '2024-12-11',
          movementDate: '2024-12-12',
          movementTime: '10:00',
        })
      ).toBe(MOVEMENT_DATE_TIME_OUT_OF_RANGE_ERROR);

      expect(
        resolveMovementDateTimeValidationError({
          recordDate: '2024-12-11',
          movementDate: '2024-12-12',
          movementTime: '02:00',
        })
      ).toBeUndefined();
    });

    it('computes input max only when next-day date is selected', () => {
      expect(
        resolveMovementTimeInputMax({
          dateValue: '2024-12-12',
          nextDay: '2024-12-12',
          nextDayMaxTime: '08:59',
        })
      ).toBe('08:59');

      expect(
        resolveMovementTimeInputMax({
          dateValue: '2024-12-11',
          nextDay: '2024-12-12',
          nextDayMaxTime: '08:59',
        })
      ).toBeUndefined();
    });

    it('keeps explicit movement date on editor initialization', () => {
      expect(resolveMovementEditorInitialDate('2024-12-11', '2024-12-11', '02:00')).toBe(
        '2024-12-11'
      );
    });
  });
});

describe('conflictVersionsPresentationController', () => {
  describe('resolveConflictSnapshotRecoveryState', () => {
    it('classifies empty conflict recovery states using snapshot recovery evidence', () => {
      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-01',
          snapshotCount: 0,
          snapshotRecovery: { status: 'failed', snapshotIds: [], origins: [], ttlMs: 172800000 },
        })
      ).toMatchObject({
        kind: 'not_saved',
        title: 'Respaldos no guardados',
      });

      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-01',
          snapshotCount: 0,
          snapshotRecovery: {
            status: 'saved',
            snapshotIds: ['cid__remote_premerge', 'cid__incoming_premerge'],
            origins: ['remote_premerge', 'incoming_premerge'],
            ttlMs: 172800000,
          },
        })
      ).toMatchObject({
        kind: 'saved_but_unavailable',
        title: 'Respaldos no disponibles',
      });
    });

    it('distinguishes expired TTL from permission-denied snapshot recovery gaps', () => {
      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-01',
          snapshotCount: 0,
          snapshotRecovery: {
            status: 'saved',
            snapshotIds: ['cid__remote_premerge'],
            origins: ['remote_premerge'],
            ttlMs: 172800000,
            expiresAt: '2026-07-02T00:00:00.000Z',
          },
          now: new Date('2026-07-03T00:00:00.000Z'),
        })
      ).toMatchObject({
        kind: 'expired_ttl',
        title: 'Respaldos vencidos',
        message: expect.stringContaining('venció'),
      });

      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-01',
          snapshotCount: 0,
          snapshotRecovery: {
            status: 'saved',
            snapshotIds: ['cid__remote_premerge'],
            origins: ['remote_premerge'],
            ttlMs: 172800000,
            unavailableReason: 'permission_denied',
          },
        })
      ).toMatchObject({
        kind: 'permission_denied',
        title: 'Respaldos sin permiso de lectura',
        message: expect.stringContaining('no tiene permisos'),
      });
    });

    it('keeps the generic empty state explicit when no audit recovery evidence is available', () => {
      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-01',
          snapshotCount: 0,
        })
      ).toMatchObject({
        kind: 'unknown_empty',
        title: 'Sin respaldos recuperables',
        message: expect.stringContaining('conflicto automático'),
      });
    });

    it('surfaces query/index failures as actionable conflict-center states', () => {
      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-03',
          snapshotCount: 0,
          snapshotRecovery: {
            status: 'failed',
            unavailableReason: 'query_index_missing',
          },
        })
      ).toMatchObject({
        kind: 'query_unavailable',
        title: 'Consulta de respaldos no disponible',
        message: expect.stringContaining('no está disponible en el servidor'),
      });

      expect(
        resolveConflictSnapshotRecoveryState({
          date: '2026-07-03',
          snapshotCount: 0,
          snapshotRecovery: {
            status: 'saved',
            snapshotIds: ['cid__remote_premerge'],
            origins: ['remote_premerge'],
            ttlMs: 172800000,
            unavailableReason: 'query_index_missing',
          },
        })
      ).toMatchObject({
        kind: 'query_unavailable',
        title: 'Consulta de respaldos no disponible',
        message: expect.stringContaining('no está disponible en el servidor'),
      });
    });
  });
});

describe('controllerResult', () => {
  describe('controllerResult helpers', () => {
    it('builds success results with ok()', () => {
      const result = ok({ kind: 'demo', value: 1 });

      expect(result).toEqual({
        ok: true,
        value: { kind: 'demo', value: 1 },
      });
    });

    it('builds typed failures with failWithCode()', () => {
      const result = failWithCode('DEMO_ERROR', 'Mensaje');

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'DEMO_ERROR',
          message: 'Mensaje',
        },
      });
    });

    it('keeps extra error metadata with fail()', () => {
      const result = fail({
        code: 'WITH_META',
        message: 'Con metadata',
        title: 'Error',
      });

      expect(result).toEqual({
        ok: false,
        error: {
          code: 'WITH_META',
          message: 'Con metadata',
          title: 'Error',
        },
      });
    });
  });
});

describe('criticalCoverageControllers', () => {
  describe('criticalCoverageControllers', () => {
    describe('fugaNotificationPolicyController', () => {
      it('normalizes recipient input from arrays and strings', () => {
        expect(normalizeRecipientList([' A@hospital.cl ', '', 'B@hospital.cl'])).toEqual([
          'a@hospital.cl',
          'b@hospital.cl',
        ]);
        expect(
          normalizeRecipientList('uno@hospital.cl; dos@hospital.cl\ntres@hospital.cl')
        ).toEqual(['uno@hospital.cl', 'dos@hospital.cl', 'tres@hospital.cl']);
      });

      it('builds automatic fuga messages', () => {
        expect(
          buildDefaultFugaAutomaticMessage({
            patientName: 'Paciente Demo',
            rut: '11.111.111-1',
            time: '08:30',
            bedName: 'B-12',
            diagnosis: 'Observación',
            specialty: '',
            recordDateLabel: '15/03/2026',
          })
        ).toContain('Especialidad: No especificada');
      });

      it('resolves test, automatic psychiatry and manual recipients', () => {
        expect(
          resolveFugaRecipients({
            specialty: 'Psiquiatría',
            psychiatryRecipients: ['psiq@hospital.cl'],
            testMode: true,
            testRecipient: 'QA@hospital.cl',
          })
        ).toEqual({
          mode: 'test',
          recipients: ['qa@hospital.cl'],
          usesAutomaticPsychiatryRecipients: false,
          displayLabel: 'qa@hospital.cl',
        });

        expect(
          resolveFugaRecipients({
            specialty: 'Interconsulta Psiquiatrica',
            psychiatryRecipients: ['psiq@hospital.cl', 'guardia@hospital.cl'],
          })
        ).toEqual({
          mode: 'automatic',
          recipients: ['psiq@hospital.cl', 'guardia@hospital.cl'],
          usesAutomaticPsychiatryRecipients: true,
          displayLabel: 'destinatarios automáticos de Psiquiatría',
        });

        expect(
          resolveFugaRecipients({
            specialty: 'Cirugía',
            manualRecipientsInput: 'manual@hospital.cl otro@hospital.cl',
          })
        ).toEqual({
          mode: 'manual',
          recipients: ['manual@hospital.cl', 'otro@hospital.cl'],
          usesAutomaticPsychiatryRecipients: false,
          displayLabel: 'manual@hospital.cl, otro@hospital.cl',
        });
      });

      it('validates message, recipients and invalid email combinations', () => {
        expect(
          validateFugaNotificationRequest({
            automaticMessage: '   ',
            resolvedRecipients: resolveFugaRecipients({ manualRecipientsInput: 'uno@hospital.cl' }),
          })
        ).toEqual({
          isValid: false,
          error: 'El mensaje automático es obligatorio.',
          hasInvalidEmails: false,
        });

        expect(
          validateFugaNotificationRequest({
            automaticMessage: 'Mensaje',
            resolvedRecipients: resolveFugaRecipients({
              specialty: 'Psiquiatría',
              psychiatryRecipients: [],
            }),
            requireAutomaticRecipients: false,
          })
        ).toEqual({
          isValid: true,
          hasInvalidEmails: false,
        });

        expect(
          validateFugaNotificationRequest({
            automaticMessage: 'Mensaje',
            resolvedRecipients: resolveFugaRecipients({ testMode: true }),
          })
        ).toEqual({
          isValid: false,
          error: 'Debes ingresar un correo de prueba válido.',
          hasInvalidEmails: false,
        });

        expect(
          validateFugaNotificationRequest({
            automaticMessage: 'Mensaje',
            resolvedRecipients: resolveFugaRecipients({
              manualRecipientsInput: 'invalido otro@hospital.cl',
            }),
          })
        ).toEqual({
          isValid: false,
          error: 'Uno o más correos ingresados no son válidos.',
          hasInvalidEmails: true,
        });
      });
    });

    describe('patientMovementUndoErrorPresentation', () => {
      const descriptor = {
        patientName: 'Paciente Demo',
        bedName: 'B-12',
      };

      it('maps discharge error codes to the expected messages', () => {
        expect(getUndoMovementErrorMessage('discharge', 'MAIN_BED_OCCUPIED', descriptor)).toContain(
          'cama B-12 ya está ocupada por otro paciente'
        );
        expect(getUndoMovementErrorMessage('discharge', 'MAIN_BED_EMPTY', descriptor)).toContain(
          'primero debe estar ocupada la cama principal'
        );
        expect(
          getUndoMovementErrorMessage('discharge', 'CLINICAL_CRIB_OCCUPIED', descriptor)
        ).toContain('ya existe una cuna RN ocupada');
        expect(getUndoMovementErrorMessage('discharge', 'BED_NOT_FOUND', descriptor)).toContain(
          'cama asociada ya no existe'
        );
        expect(
          getUndoMovementErrorMessage('discharge', 'ORIGINAL_DATA_MISSING', descriptor)
        ).toContain('faltan datos originales');
        expect(getUndoMovementErrorMessage('discharge', 'UNKNOWN_CODE' as never, descriptor)).toBe(
          'No se pudo deshacer el alta.'
        );
      });

      it('maps transfer error codes to the expected messages', () => {
        expect(getUndoMovementErrorMessage('transfer', 'MAIN_BED_OCCUPIED', descriptor)).toContain(
          'cama B-12 ya está ocupada.'
        );
        expect(getUndoMovementErrorMessage('transfer', 'MAIN_BED_EMPTY', descriptor)).toContain(
          'cama principal.'
        );
        expect(
          getUndoMovementErrorMessage('transfer', 'CLINICAL_CRIB_OCCUPIED', descriptor)
        ).toContain('ya existe una cuna RN ocupada.');
        expect(getUndoMovementErrorMessage('transfer', 'BED_NOT_FOUND', descriptor)).toContain(
          'cama asociada ya no existe'
        );
        expect(
          getUndoMovementErrorMessage('transfer', 'ORIGINAL_DATA_INVALID', descriptor)
        ).toContain('faltan datos originales');
        expect(getUndoMovementErrorMessage('transfer', 'UNKNOWN_CODE' as never, descriptor)).toBe(
          'No se pudo deshacer el traslado.'
        );
      });
    });
  });
});

describe('deliveryRoutePopoverController', () => {
  describe('deliveryRoutePopoverController', () => {
    it('resolves icon color from persisted route state', () => {
      expect(resolveDeliveryRouteIconColor(false, undefined)).toContain('text-slate-300');
      expect(resolveDeliveryRouteIconColor(true, 'Vaginal')).toContain('text-pink-500');
      expect(resolveDeliveryRouteIconColor(true, 'Cesárea')).toContain('text-blue-500');
    });

    it('clamps popover position inside viewport bounds', () => {
      const rect = {
        left: 20,
        bottom: 100,
        width: 10,
      } as DOMRect;

      const position = resolveDeliveryRoutePopoverPosition({
        buttonRect: rect,
        panelWidth: 208,
        viewportWidth: 240,
      });

      expect(position.top).toBe(104);
      expect(position.left).toBeGreaterThanOrEqual(8);
    });

    it('builds tooltip title for empty and populated data', () => {
      expect(resolveDeliveryRouteTitle(undefined, undefined)).toBe('Vía del parto');
      expect(resolveDeliveryRouteTitle('Vaginal', undefined)).toContain('Sin fecha');
      expect(resolveDeliveryRouteTitle('Cesárea', '2025-01-02')).toContain('02-01-2025');
      expect(resolveDeliveryRouteTitle('Cesárea', '2025-01-02', 'Sin TdP')).toContain('Sin TdP');
    });

    it('handles popover toggle state and persisted route presence', () => {
      expect(resolveDeliveryRoutePopoverToggle({ isOpen: false, disabled: true })).toEqual({
        nextOpen: false,
        shouldUpdatePosition: false,
      });
      expect(resolveDeliveryRoutePopoverToggle({ isOpen: false, disabled: false })).toEqual({
        nextOpen: true,
        shouldUpdatePosition: true,
      });
      expect(resolveDeliveryRoutePopoverToggle({ isOpen: true, disabled: false })).toEqual({
        nextOpen: false,
        shouldUpdatePosition: false,
      });
      expect(resolveHasPersistedDeliveryRoute(undefined)).toBe(false);
      expect(resolveHasPersistedDeliveryRoute('Vaginal')).toBe(true);
    });

    it('builds and validates delivery route drafts', () => {
      expect(buildDeliveryRouteDraft('Vaginal', '2026-02-15')).toEqual({
        selectedRoute: 'Vaginal',
        selectedDate: '2026-02-15',
        selectedCesareanLabor: undefined,
      });
      expect(buildDeliveryRouteDraft(undefined, undefined)).toEqual({
        selectedRoute: undefined,
        selectedDate: '',
        selectedCesareanLabor: undefined,
      });
      expect(normalizeDeliveryRouteDate('2026-02-15')).toBe('2026-02-15');
      expect(normalizeDeliveryRouteDate('   ')).toBeUndefined();
      expect(canSaveDeliveryRouteDraft(undefined, undefined)).toBe(false);
      expect(canSaveDeliveryRouteDraft('Vaginal', undefined)).toBe(true);
      expect(canSaveDeliveryRouteDraft('Cesárea', 'Con TdP')).toBe(true);
    });

    it('builds route and cesarean labor button view models', () => {
      const selectedRoute = buildDeliveryRouteButtonModels('Vaginal');
      expect(selectedRoute).toHaveLength(2);
      expect(selectedRoute[0]).toMatchObject({ route: 'Vaginal', isSelected: true });
      expect(selectedRoute[0].className).toContain('bg-pink-50');
      expect(selectedRoute[1].isSelected).toBe(false);
      expect(buildDeliveryRouteButtonModels(undefined).every(item => !item.isSelected)).toBe(true);

      const selectedLabor = buildCesareanLaborButtonModels('Con TdP');
      expect(selectedLabor[0]).toMatchObject({ value: 'Sin TdP', isSelected: false });
      expect(selectedLabor[1]).toMatchObject({ value: 'Con TdP', isSelected: true });
      expect(selectedLabor[1].className).toContain('bg-violet-50');
      expect(
        buildCesareanLaborButtonModels(undefined).every(
          item => !item.isSelected && item.className.includes('bg-slate-50')
        )
      ).toBe(true);
    });
  });
});
