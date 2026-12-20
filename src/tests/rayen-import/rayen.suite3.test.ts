import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { RAYEN_EXTENSION_PROTOCOL_VERSION } from '@/features/rayen-import/bridge/extensionHealthBridge';
import type { RayenExtensionHealthReport } from '@/features/rayen-import/bridge/extensionHealthBridge';
import { deriveRayenRecoveryAction } from '@/features/rayen-import/bridge/rayenRecoveryAction';
import type {
  CensusImportDiff,
  ConflictEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { classifyRayenSnapshotError } from '@/features/rayen-import/domain/rayenSnapshotErrorClassification';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('rayenPreviousCensusContinuity', () => {
  // Entirely synthetic: the old episode disappeared before today's first sync.
  // Neither an empty bulk report nor absence from Ficha proves an administrative egreso.
  const TODAY = '2026-09-02';
  const YESTERDAY = '2026-09-01';
  const BED_ID = 'H4C1';
  const OLD_EPISODE = 'continuity-old-episode';
  const NEW_EPISODE = 'continuity-new-episode';
  const patient: PatientData = {
    ...EMPTY_PATIENT,
    bedId: BED_ID,
    patientName: 'Paciente Continuidad Sintetica',
    rut: '11.111.111-1',
    clinicalEpisodeId: OLD_EPISODE,
    admissionDate: '2026-08-30',
    admissionTime: '10:00',
  };

  const makeRecord = (date: string, beds: DailyRecord['beds'] = {}): DailyRecord => ({
    date,
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: `${date}T15:00:00.000Z`,
  });

  const makeEncounter = (encounterId: string): RayenEncounter => ({
    encounterId,
    run: patient.rut,
    firstGivenName: 'Paciente',
    firstFamilyName: 'Continuidad',
    secondFamilyName: 'Sintetica',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H4',
    bed: 'C2',
    admissionDatetime: `${TODAY}T10:00:00-06:00`,
  });

  const addRecordedDeparture = (
    record: DailyRecord,
    kind: 'discharge' | 'transfer',
    episodeId = OLD_EPISODE
  ): void => {
    const movement = {
      id: `recorded-${kind}-${episodeId}`,
      movementDate: record.date,
      admissionDate: patient.admissionDate,
      bedName: BED_ID,
      bedId: BED_ID,
      bedType: 'Cama',
      patientName: patient.patientName,
      rut: patient.rut,
      clinicalEpisodeId: episodeId,
      diagnosis: 'Diagnóstico sintético',
      time: '11:00',
    };
    if (kind === 'discharge') {
      record.discharges.push({
        ...movement,
        status: 'Vivo',
        dischargeType: 'Domicilio (Habitual)',
      });
    } else {
      record.transfers.push({ ...movement, evacuationMethod: 'Avión', receivingCenter: 'Otro' });
    }
  };

  const setup = (
    previous: DailyRecord | null = makeRecord(YESTERDAY, { [BED_ID]: { ...patient } })
  ) => {
    const getAuthoritativeForDate = vi.fn(async (day: string) =>
      day === YESTERDAY ? previous : null
    );
    // The non-authoritative view is deliberately empty; it cannot replace the D-1 authority read.
    const getForDate = vi.fn().mockResolvedValue(null);
    const repository = {
      getAuthoritativeForDate,
      getForDate,
      getLocalForDateWithMeta: vi.fn().mockResolvedValue({
        record: null,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none',
      }),
    } as unknown as DailyRecordRepositoryPort;
    const dependencies = {
      dailyRecord: repository,
      isAdmin: false,
      fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      lookupEgresos: vi.fn().mockResolvedValue([]),
    };
    return {
      getAuthoritativeForDate,
      replan: (current = makeRecord(TODAY), encounters: RayenEncounter[] = []) =>
        replanRayenStructure(
          current,
          {
            sourceSnapshot: {
              capturedAt: `${TODAY}T14:00:00-06:00`,
              facilityId: 1342,
              encounters,
              isComplete: true,
            },
            egresoRows: [],
            reportDate: TODAY,
            isHistoricalDay: false,
            invalidEpisodeIds: new Set<string>(),
          },
          dependencies
        ),
    };
  };

  const expectUnresolvedPreviousPatient = (diff: CensusImportDiff): void => {
    // Use the existing ConflictEntry shape, not a fake admission or a new production contract.
    const identity: Pick<ConflictEntry, 'bedId' | 'rut' | 'patientName'> = {
      // The previous bed may belong to a new occupant today: this cannot be isolated there.
      bedId: null,
      rut: patient.rut,
      patientName: patient.patientName,
    };
    expect(diff.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ...identity, reason: expect.stringMatching(/\S/) }),
      ])
    );
    expect(diff.summary.conflicts).toBe(diff.conflicts.length);
  };

  const expectNoInventedDeparture = (diff: CensusImportDiff): void => {
    expect(diff.discharges).toEqual([]);
    expect(diff.reportEgresos ?? []).toEqual([]);
    expect(diff.previousDayEdits ?? []).toEqual([]);
  };

  describe('Rayen previous census continuity without bulk egreso rows', () => {
    it('always reads authoritative yesterday even when today and Ficha are empty', async () => {
      const { replan, getAuthoritativeForDate } = setup();
      await replan();
      expect(getAuthoritativeForDate).toHaveBeenCalledWith(YESTERDAY);
    });

    it('surfaces the disappeared D-1 patient as an unresolved conflict, never an inferred discharge', async () => {
      const previous = makeRecord(YESTERDAY, { [BED_ID]: { ...patient } });
      const current = makeRecord(TODAY);
      const beforePrevious = structuredClone(previous);
      const beforeCurrent = structuredClone(current);
      const diff = await setup(previous).replan(current);

      expectNoInventedDeparture(diff);
      expect(diff.admissions).toEqual([]);
      expect(current).toEqual(beforeCurrent);
      expect(previous).toEqual(beforePrevious);
      const applied = applyCensusImportDiff(current, diff, {
        idFactory: () => 'synthetic-continuity-movement',
        now: new Date(`${TODAY}T20:00:00Z`),
        syncRunId: 'synthetic-continuity-run',
      });
      expect(applied.record.beds).toEqual({});
      expect(applied.record.discharges).toEqual([]);
      expect(applied.record.transfers).toEqual([]);
      expectUnresolvedPreviousPatient(diff);
    });

    it('treats authoritative yesterday not existing as no prior patient, but still checks it', async () => {
      const { replan, getAuthoritativeForDate } = setup(null);
      const diff = await replan();
      expect(diff.conflicts).toEqual([]);
      expectNoInventedDeparture(diff);
      expect(getAuthoritativeForDate).toHaveBeenCalledWith(YESTERDAY);
    });

    it.each([
      ['yesterday', 'discharge'],
      ['yesterday', 'transfer'],
      ['today', 'discharge'],
      ['today', 'transfer'],
    ] as const)('excludes the exact old episode already recorded as %s %s', async (day, kind) => {
      const previous = makeRecord(YESTERDAY, { [BED_ID]: { ...patient } });
      const current = makeRecord(TODAY);
      addRecordedDeparture(day === 'yesterday' ? previous : current, kind);
      const diff = await setup(previous).replan(current);
      expect(diff.conflicts).toEqual([]);
      expectNoInventedDeparture(diff);
    });

    it.each(['discharge', 'transfer'] as const)(
      'does not let a same-RUN %s for a new episode explain the missing old episode',
      async kind => {
        const current = makeRecord(TODAY);
        addRecordedDeparture(current, kind, NEW_EPISODE);
        const diff = await setup().replan(current);
        expectNoInventedDeparture(diff);
        expectUnresolvedPreviousPatient(diff);
      }
    );

    it('does not let a same-RUN new active episode in both HHR and Ficha explain the old episode', async () => {
      const current = makeRecord(TODAY, {
        H4C2: { ...patient, bedId: 'H4C2', clinicalEpisodeId: NEW_EPISODE, admissionDate: TODAY },
      });
      const diff = await setup().replan(current, [makeEncounter(NEW_EPISODE)]);
      expectNoInventedDeparture(diff);
      expectUnresolvedPreviousPatient(diff);
    });

    it('does not invent a continuity gap for the exact episode still present today in another bed', async () => {
      const current = makeRecord(TODAY, { H4C2: { ...patient, bedId: 'H4C2' } });
      const diff = await setup().replan(current, [makeEncounter(OLD_EPISODE)]);
      expect(diff.conflicts).toEqual([]);
      expectNoInventedDeparture(diff);
    });
  });
});

describe('rayenRecoveryAction', () => {
  const report = (
    ficha: RayenExtensionHealthReport['fichaMedico'],
    camas: RayenExtensionHealthReport['gestionCamas']
  ): RayenExtensionHealthReport => ({
    version: '0.48.61',
    protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
    checkedAt: '2026-09-30T12:00:00.000Z',
    fichaMedico: ficha,
    gestionCamas: camas,
    hhr: { status: 'ready', reason: 'connected', message: 'HHR vigente.' },
  });

  const ready = { status: 'ready' as const, reason: 'connected' as const, message: 'Vigente.' };

  describe('deriveRayenRecoveryAction', () => {
    it.each([
      ['todo vigente', 'ready', report(ready, ready), 'none', undefined],
      [
        'solo falta Gestión de Camas',
        'blocked',
        report(ready, { status: 'missing', reason: 'tab_missing', message: 'No abierta.' }),
        'connect-gc',
        'Abrir Gestión de Camas',
      ],
      [
        'sesión de Camas vencida',
        'blocked',
        report(ready, { status: 'stale', reason: 'session_expired', message: 'Vencida.' }),
        'connect-gc',
        'Iniciar sesión en Gestión de Camas',
      ],
      [
        'sesión de Camas guardada pero no verificada',
        'blocked',
        report(ready, {
          status: 'stale',
          reason: 'session_unverified',
          message: 'Sin verificar.',
          connectionSource: 'session',
        }),
        'connect-gc',
        'Renovar Gestión de Camas',
      ],
      [
        'Ficha pertenece a otra generación',
        'blocked',
        report({ status: 'stale', reason: 'outdated_tab', message: 'Antigua.' }, ready),
        'repair',
        'Abrir conexión limpia',
      ],
      [
        'relé desconectado',
        'blocked',
        report({ status: 'stale', reason: 'relay_disconnected', message: 'Sin relé.' }, ready),
        'repair',
        'Restablecer enlaces',
      ],
    ] as const)(
      '%s produce una única acción contextual',
      (_name, connection, currentReport, kind, label) => {
        expect(
          deriveRayenRecoveryAction({ connection, report: currentReport, working: false })
        ).toMatchObject({ kind, ...(label ? { label } : {}) });
      }
    );

    it('prioriza renovar Ficha Médico antes que una sesión de Camas también próxima a vencer', () => {
      expect(
        deriveRayenRecoveryAction({
          connection: 'blocked',
          working: false,
          report: report({ ...ready, remainingSeconds: 120 }, { ...ready, remainingSeconds: 120 }),
        })
      ).toEqual({ kind: 'repair', label: 'Abrir conexión limpia' });
    });

    it('prioriza Ficha Médico por vencer aunque Gestión de Camas todavía no esté abierta', () => {
      expect(
        deriveRayenRecoveryAction({
          connection: 'blocked',
          working: false,
          report: report(
            { ...ready, remainingSeconds: 120 },
            { status: 'missing', reason: 'tab_missing', message: 'No abierta.' }
          ),
        })
      ).toEqual({ kind: 'repair', label: 'Abrir conexión limpia' });
    });
  });
});

describe('rayenSnapshotErrorClassification', () => {
  /**
   * Los strings de estos tests son los que producen de verdad la extensión y su
   * transporte (fichamedico-transport-runtime.js envuelve TODO error del lector
   * con el mismo prefijo + «Detalle: …»). Clasificar sobre el envoltorio
   * etiquetaba cualquier fallo como pestaña inactiva.
   */
  const WRAP =
    'No se pudo leer Rayen. Recarga la pestaña de Ficha Médico (Cmd+R) para activar la extensión y reintenta. Detalle: ';

  describe('classifyRayenSnapshotError', () => {
    it('uses a known timeout boundary without trusting the free-text detail', () => {
      const main = classifyRayenSnapshotError('detalle con identificador 123', 'ficha_main_relay');
      expect(main.reason).toBe('snapshot_timeout');
      expect(main.message).toContain('El lector de Ficha Médico');
      expect(main.message).not.toContain('123');

      const tab = classifyRayenSnapshotError('texto no clasificado', 'ficha_tab_relay');
      expect(tab.reason).toBe('snapshot_timeout');
      expect(tab.message).toContain('pestaña de Ficha Médico');

      expect(classifyRayenSnapshotError('Failed to fetch', 'origen_desconocido').reason).toBe(
        'snapshot_network_error'
      );
    });

    it('un fallo de red no demuestra que la sesión haya vencido', () => {
      const classified = classifyRayenSnapshotError(`${WRAP}Failed to fetch`);

      expect(classified.reason).toBe('snapshot_network_error');
      expect(classified.message).toContain('Esto no confirma que la sesión haya vencido');
      expect(classified.message).not.toContain('Failed to fetch');
      expect(classified.technicalDetail).toBe('Failed to fetch');
    });

    it('el mismo fallo, ya descrito por la extensión con el endpoint, y el mensaje de salud de lectura bloqueada', () => {
      expect(
        classifyRayenSnapshotError(
          `${WRAP}Failed to fetch al consultar https://fichamedicoback.rayensalud.cl/encounter/list/filter`
        ).reason
      ).toBe('snapshot_network_error');
      expect(
        classifyRayenSnapshotError(
          'Ficha Médico no puede leer datos desde esta pestaña (fallo de red al consultar Eloísa). Recarga la pestaña (Cmd+R).'
        ).reason
      ).toBe('snapshot_network_error');
    });

    it('prioriza una sesión explícitamente vencida sobre un detalle de red', () => {
      expect(classifyRayenSnapshotError('La sesión clínica venció. Failed to fetch').reason).toBe(
        'ficha_medico_unavailable'
      );
    });

    it.each([502, 503, 504])('clasifica HTTP %s agotado como fallo de conexión', status => {
      expect(classifyRayenSnapshotError(`${WRAP}HTTP ${status}`).reason).toBe(
        'snapshot_network_error'
      );
    });

    it('un 500 del backend o una lista ajena a la identidad NO son pestaña inactiva: causa genérica, el detalle real queda como detalle técnico y la lista ajena conserva «Recarga Eloísa»', () => {
      const http = classifyRayenSnapshotError(`${WRAP}500 en /encounter/list/filter`);
      expect(http.reason).toBe('snapshot_error');
      expect(http.message).toContain('Revisa las pestañas de Eloísa');
      expect(http.technicalDetail).toBe('500 en /encounter/list/filter');

      const identity = classifyRayenSnapshotError(
        `${WRAP}La lista abierta no corresponde a la identidad clínica actual. Recarga Eloísa.`
      );
      expect(identity.reason).toBe('snapshot_error');
      expect(identity.check).toBe(http.check);
      expect(identity.message).toBe(
        'La lista abierta en Eloísa es de otra sesión. Recarga Eloísa y vuelve a sincronizar.'
      );
      expect(identity.technicalDetail).toBe(
        'La lista abierta no corresponde a la identidad clínica actual. Recarga Eloísa.'
      );
    });

    it('sesión clínica ausente o vencida en Ficha Médico: causa «no disponible» con la instrucción de iniciar sesión', () => {
      const missing = classifyRayenSnapshotError(
        `${WRAP}La sesión clínica de Eloísa no está disponible. Inicia sesión y reintenta.`
      );
      expect(missing.reason).toBe('ficha_medico_unavailable');
      expect(missing.message).toContain('Inicia sesión en Ficha Médico');
      expect(missing.technicalDetail).toBe(
        'La sesión clínica de Eloísa no está disponible. Inicia sesión y reintenta.'
      );
      expect(
        classifyRayenSnapshotError(
          `${WRAP}La sesión clínica cambió o venció. Inicia sesión nuevamente antes de continuar.`
        ).reason
      ).toBe('ficha_medico_unavailable');
      expect(
        classifyRayenSnapshotError(
          'No hay una pestaña de Rayen (Ficha Médico) abierta. Ábrela e inicia sesión.'
        ).reason
      ).toBe('ficha_medico_unavailable');
    });

    it('Gestión de Camas: su sesión, su descarga de reportes (aunque falle en red) y su timeout no mandan a recargar Ficha Médico', () => {
      expect(classifyRayenSnapshotError('La sesión de Gestión de Camas venció.').reason).toBe(
        'gestion_camas_unavailable'
      );
      const report = classifyRayenSnapshotError('Falló la descarga del reporte: Failed to fetch');
      expect(report.reason).toBe('gestion_camas_unavailable');
      expect(report.message).not.toContain('Ficha Médico');
      expect(
        classifyRayenSnapshotError('Tiempo de espera agotado consultando Gestión de Camas.').reason
      ).toBe('snapshot_timeout');
      expect(
        classifyRayenSnapshotError(
          'La pestaña de Gestión de Camas no respondió dentro del tiempo esperado.'
        ).reason
      ).toBe('snapshot_timeout');
    });

    it('establecimientos distintos: causa genérica con el remedio de la misma sede (no «conectar GC»)', () => {
      const classified = classifyRayenSnapshotError(
        'Ficha Médico y Gestión de Camas no corresponden al mismo establecimiento.'
      );
      expect(classified.reason).toBe('snapshot_error');
      expect(classified.message).toContain('mismo establecimiento');
      expect(classified.message).not.toContain('Conecta');
      expect(classified.technicalDetail).toBe(
        'Ficha Médico y Gestión de Camas no corresponden al mismo establecimiento.'
      );
    });

    it('timeout del mundo principal de Ficha Médico envuelto por el transporte', () => {
      const classified = classifyRayenSnapshotError(
        `${WRAP}Tiempo de espera agotado (Ficha Médico).`
      );
      expect(classified.reason).toBe('snapshot_timeout');
      expect(classified.technicalDetail).toBe('Tiempo de espera agotado (Ficha Médico).');
    });

    it('acota el detalle técnico largo en un límite de palabra y vuelve al genérico sin texto', () => {
      const long = classifyRayenSnapshotError(`${WRAP}${'palabra '.repeat(80)}`);
      expect(long.technicalDetail!.length).toBeLessThanOrEqual(301);
      expect(long.technicalDetail!.endsWith('…')).toBe(true);
      expect(long.technicalDetail).not.toMatch(/palabr…$/);

      expect(classifyRayenSnapshotError('').message).toContain('Revisa las pestañas de Eloísa');
      expect(classifyRayenSnapshotError('').technicalDetail).toBeUndefined();
      expect(classifyRayenSnapshotError(undefined).reason).toBe('snapshot_error');
    });

    it('un lector de otra versión (inject que sobrevivió a la recarga de la extensión, 0.48.8) es pestaña inactiva', () => {
      const classified = classifyRayenSnapshotError(
        `${WRAP}Recarga la pestaña de Ficha Médico (Cmd+R): el lector cargado es de una versión anterior de la extensión.`
      );

      expect(classified.reason).toBe('ficha_medico_stale');
      expect(classified.message).toContain('Recárgala (Cmd+R)');
      expect(classified.technicalDetail).toContain('versión anterior de la extensión');
    });
  });
});
