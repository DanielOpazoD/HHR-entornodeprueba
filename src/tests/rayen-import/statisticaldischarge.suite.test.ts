import '~/eloisa-extension/sync-bundle-cancellation-runtime.js';
import { rayenFailureReasonLabel } from '@/features/rayen-import/components/rayenSyncPresentation';
import { presentRayenSyncRecovery } from '@/features/rayen-import/components/rayenSyncRecoveryPresentation';
import {
  POLICY_SESSION_EXPIRED_MESSAGE,
  resolveRayenPolicyBlockMessage,
} from '@/features/rayen-import/hooks/useRayenImportMode';
import {
  confirmsHospitalizationAt,
  hasUnitTransferAtOrBefore,
  parseStatisticalDischargeEvidence,
} from '@/features/rayen-import/mapping/parseStatisticalDischargeReport';
import {
  classifyRayenApplyFailureReason,
  classifyRayenSyncError,
} from '@/features/rayen-import/observability/rayenSyncDiagnostics';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { describe, expect, it, vi } from 'vitest';

describe('statisticalDischargeEvidenceParser', () => {
  const report = `
Informe Estadístico de Egreso Hospitalario
1.RUN:
1 0 0 0 1 0 6 - 4
24 INGRESO 1 6 - 4 1 2 4 - 0 7 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
25 1er TRASLADO - - -
26 2° TRASLADO - - -
27 3er TRASLADO - - -
28 4° TRASLADO * - - -
29 EGRESO 1 4 - 2 8 2 5 - 0 7 - 2 6 1. Domicilio. 4 0 4
`;

  describe('statistical discharge evidence parser', () => {
    it('accepts a discharge timestamp without a unit on the same visual line', () => {
      const separateBox = report.replace(' 1. Domicilio. 4 0 4', '');
      expect(parseStatisticalDischargeEvidence(separateBox)?.dischargeAt).toBe(
        '2026-07-25T14:28:00'
      );
      expect(
        parseStatisticalDischargeEvidence(
          separateBox.replace(' Área Médico Quirúrgico Cuidados Medios 4 0 4', '')
        )
      ).toBeNull();
    });
    it.each([
      '25 1er TRASLADO 0 8 - ?? 2 5 - 0 7 - 2 6 Unidad',
      '25 1er TRASLADO 0 8 - 30 2 6 - 0 7 - 2 6 Unidad',
      '25 1er TRASLADO 0 8 - 30 2 3 - 0 7 - 2 6 Unidad',
    ])('does not silently erase a malformed or out-of-stay transfer: %s', transfer => {
      expect(
        parseStatisticalDischargeEvidence(report.replace('25 1er TRASLADO - - -', transfer))
      ).toBeNull();
    });
    it('recognizes degree markers normalized by the PDF text runtime', () => {
      const text = report
        .replace(
          '25 1er TRASLADO - - -',
          '25 1er TRASLADO 0 7 - 3 0 2 5 - 0 7 - 2 6 Cuidados Medios 4 0 4'
        )
        .replace(
          '26 2° TRASLADO - - -',
          '26 2o TRASLADO 0 8 - 3 0 2 5 - 0 7 - 2 6 Unidad de Paciente Crítico 4 0 5'
        );
      expect(parseStatisticalDischargeEvidence(text)?.transfers).toHaveLength(2);
    });
    it('rejects a transfer gap or ordinal order contradicting the clocks', () => {
      const second = report.replace(
        '26 2° TRASLADO - - -',
        '26 2° TRASLADO 0 8 - 3 0 2 5 - 0 7 - 2 6 Cuidados Medios 4 0 4'
      );
      expect(parseStatisticalDischargeEvidence(second)).toBeNull();
      expect(
        parseStatisticalDischargeEvidence(
          second.replace(
            '25 1er TRASLADO - - -',
            '25 1er TRASLADO 0 9 - 3 0 2 5 - 0 7 - 2 6 Cuidados Medios 4 0 4'
          )
        )
      ).toBeNull();
    });
    it('extracts identity and the admission-discharge interval from the official boxed layout', () => {
      const evidence = parseStatisticalDischargeEvidence(report);

      expect(evidence).toEqual({
        run: '10001064',
        admissionAt: '2026-07-24T16:41:00',
        admissionUnit: 'Área Médico Quirúrgico Cuidados Medios',
        dischargeAt: '2026-07-25T14:28:00',
        transfers: [],
      });
      expect(confirmsHospitalizationAt(evidence!, '2026-07-25T08:59:59')).toBe(true);
    });

    it('skips the printed RUN legend before the actual boxed identity', () => {
      const extractedLikePdf = report.replace(
        '1.RUN:',
        '1.RUN: 6. Número de identificador FONASA\nTexto del formulario\n1.RUN:'
      );
      expect(parseStatisticalDischargeEvidence(extractedLikePdf)?.run).toBe('10001064');
    });

    it('accepts a valid short Chilean RUN and still checks its verifier', () => {
      const shortRunReport = report.replace('1 0 0 0 1 0 6 - 4', '1 2 3 4 5 6 - 0');
      expect(parseStatisticalDischargeEvidence(shortRunReport)?.run).toBe('1234560');
      expect(
        parseStatisticalDischargeEvidence(
          shortRunReport.replace('1 2 3 4 5 6 - 0', '1 2 3 4 5 6 - 1')
        )
      ).toBeNull();
    });

    it('records functional-unit transfers and limits them by the requested cutoff', () => {
      const evidence = parseStatisticalDischargeEvidence(
        report.replace(
          '25 1er TRASLADO - - -',
          '25 1er TRASLADO 0 8 - 3 0 2 5 - 0 7 - 2 6 Unidad de Paciente Crítico 4 0 5'
        )
      );

      expect(evidence?.transfers).toEqual([
        { changedAt: '2026-07-25T08:30:00', unit: 'Unidad de Paciente Crítico' },
      ]);
      expect(hasUnitTransferAtOrBefore(evidence!, '2026-07-25T08:00:00')).toBe(false);
      expect(hasUnitTransferAtOrBefore(evidence!, '2026-07-25T08:59:59')).toBe(true);
    });

    it('fails closed when identity or interval fields are incomplete', () => {
      expect(parseStatisticalDischargeEvidence(report.replace('1 0 0 0 1 0 6 - 4', ''))).toBeNull();
      expect(parseStatisticalDischargeEvidence(report.replace('29 EGRESO', 'EGRESO'))).toBeNull();
    });

    it('fails closed when the discharge predates admission', () => {
      const inverted = report.replace('2 4 - 0 7 - 2 6', '2 6 - 0 7 - 2 6');
      expect(parseStatisticalDischargeEvidence(inverted)).toBeNull();
    });

    it('accepts the boxed four-digit year variant', () => {
      const fourDigitYear = report.replaceAll('- 2 6 ', '- 2 0 2 6 ');
      expect(parseStatisticalDischargeEvidence(fourDigitYear)).toMatchObject({
        admissionAt: '2026-07-24T16:41:00',
        dischargeAt: '2026-07-25T14:28:00',
      });
    });

    it('reads the official condition at discharge without inferring it from the bulk list', () => {
      const deceased = `${report}\n30 DÍAS ESTADIA 0 0 0 1 31 1) VIVO 2) FALLECIDO 2`;
      const alive = deceased.replace('FALLECIDO 2', 'FALLECIDO 1');

      expect(parseStatisticalDischargeEvidence(deceased)?.isDead).toBe(true);
      expect(parseStatisticalDischargeEvidence(alive)?.isDead).toBe(false);
    });
  });

  const maternalReport = report.replace(
    '1.RUN:\n1 0 0 0 1 0 6 - 4',
    `IDENTIFICACIÓN F=Femenino
5 2 6 SEXO M
2. RUN Materno/progenitor(a) M=Masculino
DE LA PERSONA
1.RUN:
-
No de Pasaporte u otro documento
1. Masculino
1 0 0 0 1 0 6 4 54 IDENTIDAD DE GÉNERO 01
2. Femenina`
  );

  it('reads the maternal identifier only when explicitly enabled for an exact newborn episode', () => {
    expect(parseStatisticalDischargeEvidence(maternalReport)).toBeNull();
    expect(
      parseStatisticalDischargeEvidence(maternalReport, { allowMaternalIdentifier: true })
    ).toMatchObject({
      run: '10001064',
      identifierKind: 'maternal',
      dischargeAt: '2026-07-25T14:28:00',
    });
    expect(
      parseStatisticalDischargeEvidence(maternalReport.replace('5 2 6 SEXO', '5 4 6 SEXO'), {
        allowMaternalIdentifier: true,
      })
    ).toBeNull();
    expect(
      parseStatisticalDischargeEvidence(
        maternalReport.replace('1 0 0 0 1 0 6 4 54', '1 0 0 0 1 0 6 5 54'),
        { allowMaternalIdentifier: true }
      )
    ).toBeNull();
  });

  const foreignNumericReport = report.replace(
    '1.RUN:\n1 0 0 0 1 0 6 - 4',
    `IDENTIFICACIÓN F=Femenino
5 5 6 SEXO F
4. Número de Pasaporte
5. Número de Documento identificador país de origen
1.RUN:
-
N° de Pasaporte u otro documento
1. Masculino
8 8 7 7 6 6 5 5 4 54 IDENTIDAD DE GÉNERO
2. Femenina`
  );

  it('reads DEIS Field 5 foreign documents (codes 4, 5, 6) only when allowForeignDocument is enabled', () => {
    expect(parseStatisticalDischargeEvidence(foreignNumericReport)).toBeNull();
    expect(
      parseStatisticalDischargeEvidence(foreignNumericReport, { allowMaternalIdentifier: true })
    ).toBeNull();

    for (const fieldCode of ['4', '5', '6']) {
      const variant = foreignNumericReport.replace('5 5 6 SEXO', `5 ${fieldCode} 6 SEXO`);
      expect(
        parseStatisticalDischargeEvidence(variant, { allowForeignDocument: true })
      ).toMatchObject({
        run: '887766554',
        identifierKind: 'foreign-document',
        admissionAt: '2026-07-24T16:41:00',
        dischargeAt: '2026-07-25T14:28:00',
      });
    }

    const alphanumeric = foreignNumericReport.replace(
      '8 8 7 7 6 6 5 5 4 54',
      'A B 1 2 3 4 5 6 7 54'
    );
    expect(
      parseStatisticalDischargeEvidence(alphanumeric, { allowForeignDocument: true })
    ).toMatchObject({
      run: 'AB1234567',
      identifierKind: 'foreign-document',
    });

    // Never reads Field 5 code 2 (maternal RUN) as a foreign document.
    expect(
      parseStatisticalDischargeEvidence(foreignNumericReport.replace('5 5 6 SEXO', '5 2 6 SEXO'), {
        allowForeignDocument: true,
      })
    ).toBeNull();

    // Compact layout where 24 INGRESO and 25 1er TRASLADO follow Field 5 within 4 lines.
    const compactForeignReport = `
Informe Estadístico de Egreso Hospitalario
5 5 6 SEXO F
1.RUN:
-
N° de Pasaporte u otro documento
8 8 7 7 6 6 5 5 4 54 IDENTIDAD DE GÉNERO
24 INGRESO 1 6 - 4 1 2 4 - 0 7 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
25 1er TRASLADO - - -
29 EGRESO 1 4 - 2 8 2 5 - 0 7 - 2 6
`;
    expect(
      parseStatisticalDischargeEvidence(compactForeignReport, { allowForeignDocument: true })
    ).toMatchObject({
      run: '887766554',
      identifierKind: 'foreign-document',
      admissionAt: '2026-07-24T16:41:00',
      dischargeAt: '2026-07-25T14:28:00',
    });
  });
});

describe('syncBundleCancellationRuntime', () => {
  interface CancellationRuntime {
    CANCELLED_MESSAGE: string;
    MAX_TRACKED: number;
    create: () => {
      cancel: (requestId: unknown) => { ok: boolean };
      isCancelled: (requestId: string) => boolean;
      release: (requestId: string) => boolean;
      run: <T>(
        requestId: string,
        capture: () => Promise<T>
      ) => Promise<T | { error: string; cancelled: true }>;
    };
  }

  const runtime = (
    globalThis as typeof globalThis & { HhrSyncBundleCancellationRuntime: CancellationRuntime }
  ).HhrSyncBundleCancellationRuntime;

  /**
   * Cancelar desde HHR debe llegar al worker: la captura no arranca si el cancel llegó antes, su
   * resultado se descarta si llegó mientras leía, y la memoria del registro está acotada.
   */
  describe('sync bundle cancellation runtime', () => {
    it('skips a capture that was cancelled before it started', async () => {
      const registry = runtime.create();
      const capture = vi.fn().mockResolvedValue({ ok: true });
      expect(registry.cancel('sync-1')).toEqual({ ok: true });

      await expect(registry.run('sync-1', capture)).resolves.toEqual({
        error: runtime.CANCELLED_MESSAGE,
        cancelled: true,
      });
      expect(capture).not.toHaveBeenCalled();
      // The id is released so a reused request id could run again later.
      expect(registry.isCancelled('sync-1')).toBe(false);
    });

    it('drops the result when the cancellation arrived while the sources were being read', async () => {
      const registry = runtime.create();
      const capture = vi.fn(async () => {
        registry.cancel('sync-2');
        return { ok: true, snapshot: {}, bundle: {} };
      });

      await expect(registry.run('sync-2', capture)).resolves.toMatchObject({ cancelled: true });
      expect(registry.isCancelled('sync-2')).toBe(false);
    });

    it('returns the capture untouched when nobody cancelled', async () => {
      const registry = runtime.create();
      const result = { ok: true, snapshot: { encounters: [] }, bundle: { id: 'b' } };
      await expect(registry.run('sync-3', async () => result)).resolves.toBe(result);
    });

    it('rejects empty ids and evicts the oldest cancellations beyond the cap', () => {
      const registry = runtime.create();
      expect(registry.cancel('')).toEqual({ ok: false });
      expect(registry.cancel(undefined)).toEqual({ ok: false });
      registry.cancel('sync-old');
      for (let index = 0; index < runtime.MAX_TRACKED + 5; index += 1) {
        registry.cancel(`sync-bulk-${index}`);
      }
      expect(registry.isCancelled('sync-old')).toBe(false);
      expect(registry.isCancelled(`sync-bulk-${runtime.MAX_TRACKED + 4}`)).toBe(true);
    });
  });
});

describe('syncPolicyHonesty', () => {
  /**
   * Honestidad del flujo de sincronización ante una sesión sin permisos.
   *
   * Incidente del 01-09: el servidor estaba sano (cero errores en las functions,
   * ninguna llamada en la ventana de la corrida) pero la sesión había perdido sus
   * permisos. La app culpaba a la conexión, dejaba el botón habilitado para
   * gastar ~9 s de captura condenada, y archivaba la corrida como un genérico
   * «No se pudo aplicar el censo» — diagnosticarlo exigió leer Cloud Functions.
   */
  describe('sincronización · honestidad ante sesión sin permisos', () => {
    const permissionDenied = Object.assign(new Error('Missing or insufficient permissions'), {
      code: 'permission-denied',
    });

    describe('estado de la política', () => {
      it('no bloquea mientras está lista o cargando', () => {
        expect(resolveRayenPolicyBlockMessage('ready')).toBeNull();
        // `loading` no deshabilita el botón (evita el parpadeo en cada carga);
        // la compuerta del clic sigue protegiendo.
        expect(resolveRayenPolicyBlockMessage('loading')).toBeNull();
      });

      it('nombra el remedio real cuando la sesión perdió permisos', () => {
        const message = resolveRayenPolicyBlockMessage('unauthorized');
        expect(message).toBe(POLICY_SESSION_EXPIRED_MESSAGE);
        expect(message).toMatch(/vuelve a iniciar sesión/i);
        // El pecado original: mandar a esperar una conexión que nunca fue el problema.
        expect(message).not.toMatch(/conexión/i);
      });

      it('conserva los mensajes propios de los demás estados', () => {
        expect(resolveRayenPolicyBlockMessage('unconfigured')).toMatch(/no está configurada/i);
        expect(resolveRayenPolicyBlockMessage('migration-required')).toMatch(/migración a v2/i);
        expect(resolveRayenPolicyBlockMessage('fallback')).toMatch(/cuando haya conexión/i);
      });
    });

    describe('clasificación del error', () => {
      it('reconoce permission-denied por código y por mensaje', () => {
        expect(classifyRayenSyncError(permissionDenied)).toBe('permission_denied');
        expect(classifyRayenSyncError(new Error('Missing or insufficient permissions'))).toBe(
          'permission_denied'
        );
        expect(classifyRayenSyncError({ code: 'unauthenticated' })).toBe('permission_denied');
      });

      it('traduce la causa a la razón persistida en el historial', () => {
        expect(classifyRayenApplyFailureReason(permissionDenied)).toBe('apply_unauthorized');
        const conflict = Object.assign(new Error('modificado por otro usuario'), {
          name: 'ConcurrencyError',
        });
        expect(classifyRayenApplyFailureReason(conflict)).toBe('apply_conflict');
        // Lo que no sabemos nombrar sigue siendo genérico, no se inventa causa.
        expect(classifyRayenApplyFailureReason(new Error('boom'))).toBe('apply_failed');
      });

      it('distingue las tres causas en el historial en vez de un rótulo único', () => {
        expect(rayenFailureReasonLabel('apply_unauthorized')).toBe(
          'La sesión no tiene permiso para guardar'
        );
        expect(rayenFailureReasonLabel('apply_conflict')).toBe(
          'El censo cambió durante el guardado'
        );
        expect(rayenFailureReasonLabel('apply_failed')).toBe(
          'El censo de Eloísa todavía no se aplicó'
        );
      });
    });

    describe('banner de recuperación', () => {
      const failedRun = (failureReason: RayenSyncEvent['failureReason']): RayenSyncEvent =>
        ({
          id: 'run-1',
          startedAt: '2026-09-01T13:53:08.549Z',
          completedAt: '2026-09-01T13:53:22.150Z',
          by: 'Degaro Opisu Doliceg',
          status: 'failed',
          failureReason,
        }) as RayenSyncEvent;

      it('no ofrece un reintento condenado cuando el fallo fue de permisos', () => {
        const recovery = presentRayenSyncRecovery(failedRun('apply_unauthorized'), 'ready', false);

        expect(recovery).toMatchObject({
          title: 'Vuelve a iniciar sesión',
          action: null,
          actionLabel: null,
          level: 'review',
        });
        expect(recovery?.detail).toMatch(/inicia sesión de nuevo/i);
        // Con Eloísa sana el banner decía «Eloísa está operativa» y ofrecía
        // «Revisar censo»: cierto pero irrelevante, y el reintento volvía a fallar.
        expect(recovery?.detail).not.toMatch(/Eloísa está operativa/i);
      });

      it('mantiene el reintento para los fallos que sí pueden resolverse reintentando', () => {
        const recovery = presentRayenSyncRecovery(failedRun('apply_failed'), 'ready', false);
        expect(recovery?.action).toBe('retry_full');
        expect(recovery?.actionLabel).toBe('Revisar censo');
      });
    });
  });
});
