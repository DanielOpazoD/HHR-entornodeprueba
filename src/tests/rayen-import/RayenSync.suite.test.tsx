// @vitest-environment jsdom
import { RayenSyncHistoryModal } from '@/features/rayen-import/components/RayenSyncHistoryModal';
import { RayenSyncStatusLine } from '@/features/rayen-import/components/RayenSyncStatusLine';
import { RayenSyncTechnicalMetricsPanel } from '@/features/rayen-import/components/RayenSyncTechnicalMetricsPanel';
import { RayenSyncEventSchema } from '@/schemas/zod/dailyRecord';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('RayenSyncHistoryModal.cudyrRecovery', () => {
  const eventWith = (kind: string, reason = 'source_unavailable', cause?: string) =>
    RayenSyncEventSchema.parse({
      id: 'synthetic-documentary-recovery',
      sourceDate: '2026-10-27',
      startedAt: '2026-10-28T01:00:00.000Z',
      by: 'Operador sintético',
      status: 'partial',
      coverage: {
        total: 1,
        completed: 1,
        errors: 0,
        sourceErrors: 1,
        completedAt: '2026-10-28T01:01:00.000Z',
        issues: [
          {
            bedId: '*',
            source: 'cudyr',
            reason,
            ...(cause ? { cause } : {}),
            cudyrRecovery: { kind, targetDate: '2026-10-26' },
          },
        ],
      },
    });

  const showEvent = (event: ReturnType<typeof eventWith>) => {
    render(
      <RayenSyncHistoryModal
        isOpen
        onClose={vi.fn()}
        history={[event]}
        targetDate="2026-10-27"
        recovery={null}
        recoveryBusy={false}
        onRecoveryAction={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('Qué quedó pendiente en la información clínica'));
  };
  const show = (kind: string, reason?: string) => showEvent(eventWith(kind, reason));

  describe('documentary CUDYR outcomes in synchronization history', () => {
    it.each([
      { kind: 'attribution_unreliable', text: /atribuir.*episodio/ },
      { kind: 'documentary_inconclusive', text: /recuperar una categoría/ },
      { kind: 'read_failed', text: /el informe todavía no se consultó/i },
    ])('shows $kind with the night to review after rereading history', ({ kind, text }) => {
      show(kind);
      expect(screen.getByText(text)).toBeVisible();
      expect(screen.getByRole('link', { name: 'Ver censo · 26-10-2026' })).toHaveAttribute(
        'href',
        '/census?date=2026-10-26'
      );
      expect(screen.queryByText(/guardado quedó sin confirmar/)).not.toBeInTheDocument();
      expect(screen.queryByText(/No registrado/)).not.toBeInTheDocument();
    });

    it('does not ask to retry when Eloísa delivered a report HHR cannot read', () => {
      showEvent(eventWith('read_failed', 'source_unavailable', 'invalid_response'));
      expect(
        screen.getByText(
          /HHR todavía no puede leer el informe mensual de Eloísa; reintentar no lo resuelve, avisa al administrador de HHR/
        )
      ).toBeVisible();
      expect(screen.queryByText(/el informe todavía no se consultó/)).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ver censo · 26-10-2026' })).toBeVisible();
    });

    it('distinguishes an unconfirmed source archive from an unconfirmed clinical write', () => {
      show('archive_unconfirmed', 'historical_archive_failed');
      expect(screen.getByText(/respaldo documental quedó sin confirmar/)).toBeVisible();
      expect(screen.queryByText(/guardado quedó sin confirmar/)).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Ver censo · 26-10-2026' })).toHaveAttribute(
        'href',
        '/census?date=2026-10-26'
      );
    });

    it('keeps an event with an unknown future detail readable using the existing reason', () => {
      const event = eventWith('future-recovery-detail');
      expect(event.coverage?.issues).toEqual([
        expect.objectContaining({ source: 'cudyr', reason: 'source_unavailable' }),
      ]);
      expect(JSON.parse(JSON.stringify(event)).coverage.issues[0]).not.toHaveProperty(
        'cudyrRecovery'
      );
      show('future-recovery-detail');
      expect(screen.getByText(/falta leer esta información/)).toBeVisible();
    });

    it('reports unavailable census context without guessing a night or linking a bed', () => {
      const event = eventWith('read_failed', 'record_load_failed');
      event.coverage!.issues![0].cudyrRecovery!.targetDate = null;
      showEvent(event);
      expect(screen.getByText(/contexto censal sin comprobar/)).toBeVisible();
      expect(screen.queryByRole('link', { name: /Ver censo/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/el informe todavía no se consultó/)).not.toBeInTheDocument();
    });

    it.each(['2026-02-30', '2026-13-01', 'not-a-date'])(
      'keeps the historical issue readable when its target date is malformed: %s',
      targetDate => {
        const event = eventWith('documentary_inconclusive');
        event.coverage!.issues![0].cudyrRecovery!.targetDate = targetDate;
        const reread = RayenSyncEventSchema.parse(JSON.parse(JSON.stringify(event)));
        expect(reread.coverage!.issues![0].cudyrRecovery).toBeUndefined();
        showEvent(reread);
        expect(screen.getByText(/falta leer esta información/)).toBeVisible();
        expect(screen.getByRole('link', { name: 'Ver censo · 27-10-2026' })).toHaveAttribute(
          'href',
          '/census?date=2026-10-27'
        );
      }
    );
  });
});

describe('RayenSyncHistoryModal.recovery', () => {
  it('shows actionable missing information before expandable technical metrics', async () => {
    render(
      <RayenSyncHistoryModal
        isOpen
        onClose={vi.fn()}
        recovery={null}
        recoveryBusy={false}
        onRecoveryAction={vi.fn()}
        history={[
          {
            id: 'synthetic-partial',
            startedAt: '2026-09-05T20:00:00Z',
            by: 'Operador de prueba',
            status: 'partial',
            source: {
              extensionVersion: '0.48.55',
              protocolVersion: 1,
              fichaMedico: 'ready',
              gestionCamas: 'ready',
            },
            coverage: {
              total: 2,
              completed: 1,
              errors: 1,
              sourceErrors: 1,
              completedAt: '2026-09-05T20:00:30Z',
              issues: [{ bedId: 'R1', source: 'devices', reason: 'source_unavailable' }],
            },
            performance: {
              stagesMs: { clinicalReads: 100 },
              counters: { requests: 3, cacheHits: 0, patches: 0, retries: 1, timeouts: 0 },
            },
          },
        ]}
      />
    );
    const issue = screen.getByText(/Cama R1 · Dispositivos: falta leer/);
    const technical = screen.getByTestId('rayen-sync-technical-report');
    expect(issue).not.toBeVisible();
    fireEvent.click(screen.getByText('Qué quedó pendiente en la información clínica'));
    expect(issue).toBeVisible();
    expect(technical).not.toHaveAttribute('open');
    expect(
      issue.compareDocumentPosition(technical) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Datos clínicos' })).toContainElement(issue);
    expect(screen.queryByRole('region', { name: 'Enfermería y TENS' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('rayen-sync-technical-metrics')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Reporte técnico'));
    expect(technical).toHaveAttribute('open');
    expect(screen.getByText(/Conexiones al iniciar: Ficha ✓ · Camas ✓/)).toBeVisible();
    expect(await screen.findByText(/3 solicitudes Eloísa/)).toBeVisible();
    expect(screen.getByText('Lecturas clínicas')).toBeVisible();
  });
});

describe('RayenSyncHistoryModal.staffing', () => {
  describe('RayenSyncHistoryModal staffing observations', () => {
    it('keeps staffing activity out of census history while retaining clinical coverage', () => {
      render(
        <RayenSyncHistoryModal
          isOpen
          onClose={vi.fn()}
          recovery={null}
          recoveryBusy={false}
          onRecoveryAction={vi.fn()}
          history={[
            {
              id: 'run-1',
              startedAt: '2026-07-26T10:52:00.000Z',
              completedAt: '2026-07-26T10:54:00.000Z',
              by: 'Enfermera prueba',
              status: 'complete',
              changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 12 },
              coverage: {
                total: 12,
                completed: 12,
                errors: 0,
                sourceErrors: 0,
                completedAt: '2026-07-26T10:54:00.000Z',
              },
              staffingObservation: {
                ambiguousSections: ['nurse_night'],
                ignoredBoundaryRecords: 2,
                ignoredBoundaryEvidence: [
                  {
                    section: 'tens_night',
                    name: 'Jimena Yáñez',
                    role: 'Paramédico',
                    recordedAt: '2026-07-26T20:35:00',
                    source: 'medication-administration',
                    boundary: 'night_start',
                  },
                  {
                    section: 'nurse_night',
                    name: 'Camila Soto',
                    role: 'Enfermera(o)',
                    recordedAt: '2026-07-26T20:48:00',
                    source: 'vital-signs',
                    boundary: 'night_start',
                  },
                ],
              },
            },
          ]}
        />
      );

      expect(screen.queryByTestId('rayen-staffing-observation')).not.toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Enfermería y TENS' })).not.toBeInTheDocument();
      expect(screen.getByText('Duración 2 min')).toBeVisible();
      expect(screen.getByText(/Cobertura clínica: 12\/12 completa/)).toBeVisible();
    });

    it('does not render staffing evidence in the census history', () => {
      const repeatedEvidence = {
        section: 'nurse_night' as const,
        name: 'Camila Soto',
        role: 'Enfermera(o)',
        recordedAt: '2026-07-26T20:48:00',
        source: 'vital-signs' as const,
        boundary: 'night_start' as const,
      };
      render(
        <RayenSyncHistoryModal
          isOpen
          onClose={vi.fn()}
          recovery={null}
          recoveryBusy={false}
          onRecoveryAction={vi.fn()}
          history={[
            {
              id: 'run-repeated-evidence',
              startedAt: '2026-07-26T10:52:00.000Z',
              completedAt: '2026-07-26T10:54:00.000Z',
              by: 'Enfermera prueba',
              status: 'complete',
              staffingObservation: {
                ambiguousSections: [],
                ignoredBoundaryRecords: 3,
                ignoredBoundaryEvidence: [repeatedEvidence, repeatedEvidence],
              },
            },
          ]}
        />
      );

      expect(screen.queryByText('Actividad de relevo')).not.toBeInTheDocument();
      expect(screen.queryByText(/Camila Soto/)).not.toBeInTheDocument();
    });
  });
});

describe('RayenSyncStatusLine', () => {
  const renderLine = (pending: React.ComponentProps<typeof RayenSyncStatusLine>['pending']) => {
    const onOpen = vi.fn();
    render(
      <RayenSyncStatusLine pending={pending} onOpen={onOpen}>
        <span>Actualizado</span>
      </RayenSyncStatusLine>
    );
    return onOpen;
  };

  it('shows sends that go out by themselves as a calm pending save', () => {
    const onOpen = renderLine('info');
    const indicator = screen.getByRole('button', { name: 'Guardado pendiente · Ver detalle' });

    expect(indicator).toHaveAttribute('title', 'Guardado pendiente · Ver detalle');
    expect(indicator.querySelector('.lucide-cloud-upload')).not.toBeNull();
    expect(indicator.className).not.toMatch(/(?:red|rose|amber|orange|yellow)-\d/);
    fireEvent.click(indicator);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('gives stopped sends a distinct shape and says what to do, without an alarm color', () => {
    renderLine('action');
    const indicator = screen.getByRole('button', { name: 'Guardado pendiente · Ver detalle' });

    expect(indicator).toHaveAttribute('title', 'Hay cambios sin enviar · Revisa el detalle');
    expect(indicator.querySelector('.lucide-circle-alert')).not.toBeNull();
    expect(indicator.querySelector('.lucide-cloud-upload')).toBeNull();
    expect(indicator.className).toContain('text-slate-900');
    expect(indicator.className).not.toMatch(/(?:red|rose|amber|orange|yellow)-\d/);
  });

  it('hides the indicator when nothing local needs attention', () => {
    renderLine(null);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('RayenSyncTechnicalMetricsPanel', () => {
  describe('RayenSyncTechnicalMetricsPanel', () => {
    it('keeps aggregate telemetry collapsed and exposes every measured stage on demand', () => {
      render(
        <RayenSyncTechnicalMetricsPanel
          performance={{
            stagesMs: {
              preflight: 120,
              dualCapture: 1_500,
              captureHealthBefore: 30,
              captureFichaMedico: 120,
              fichaContext: 4,
              fichaListsAndCatalog: 10,
              fichaPatientReads: 72,
              fichaDiagnosisCoding: 3,
              captureGestionCamas: 450,
              captureHealthAfter: 20,
              reconciliation: 2_000,
              historicalEvidence: 700,
              reviewWait: 45_000,
              structuralPersistence: 2_100,
              clinicalReads: 3_500,
              writeQueueWait: 80,
              persistence: 400,
              currentClinicalPersistence: 250,
              historicalCudyrPersistence: 150,
            },
            counters: { requests: 14, cacheHits: 3, patches: 2, retries: 1, timeouts: 0 },
            coordination: {
              target: 'historical',
              structuralReplans: 2,
              confirmedEpisodes: 10,
              omittedEpisodes: 1,
              clinicalRetries: 1,
            },
            persistenceTrace: {
              current: { callableAttempts: 1, clientRetries: 0, transactionRetries: 0 },
              historical: { callableAttempts: 2, clientRetries: 1, transactionRetries: 1 },
            },
            sourceQuality: {
              treatingPhysicians: {
                encounters: 11,
                catalogEntries: 14,
                assignedEncounters: 8,
                sourceResolvedNames: 6,
                plannedResolvedNames: 8,
              },
            },
          }}
        />
      );

      const panel = screen.getByTestId('rayen-sync-technical-metrics');
      expect(panel).not.toHaveAttribute('open');
      fireEvent.click(screen.getByText('Detalle técnico'));

      expect(screen.getByRole('group', { name: 'Telemetría técnica agregada' })).toBeVisible();
      expect(panel).toHaveTextContent('Preflight');
      expect(panel).toHaveTextContent('Captura dual');
      expect(panel).toHaveTextContent('Ficha: lecturas por paciente');
      for (const label of [
        'Conexión previa incluida',
        'Ficha Médico incluida',
        'Gestión de Camas incluida',
        'Conexión posterior incluida',
      ]) {
        expect(panel).toHaveTextContent(label);
      }
      expect(panel).toHaveTextContent('Las fuentes se leen en paralelo');
      expect(panel).toHaveTextContent('Evidencia histórica incluida');
      expect(panel).toHaveTextContent('Revisión humana');
      expect(panel).toHaveTextContent('Guardado estructural');
      expect(panel).toHaveTextContent('Espera interna sumada');
      expect(panel).toHaveTextContent('Persistencia sumada');
      expect(panel).toHaveTextContent('Persistencia clínica actual');
      expect(panel).toHaveTextContent('Persistencia CUDYR histórica');
      expect(panel).toHaveTextContent(
        'Las esperas y persistencias se suman entre pacientes; pueden superar la duración total'
      );
      expect(panel).toHaveTextContent(
        '14 solicitudes Eloísa · 3 aciertos de caché · 2 parches · 1 reintento · 0 timeouts'
      );
      expect(panel).toHaveTextContent(
        'Contexto histórico · 2 replanteamientos estructurales · 10 episodios confirmados · 1 omitidos · 1 reintento clínico'
      );
      expect(panel).toHaveTextContent(
        'Persistencia autoritativa: 1 actual · 2 históricas · 1 reintento cliente · 1 reintento Firestore'
      );
      expect(panel).toHaveTextContent(
        'Médicos tratantes: 8 asignados · 6 nombres desde Eloísa · 8 disponibles para sincronizar · 14 en catálogo · 11 encuentros'
      );
      expect(panel).toHaveTextContent(
        'no contiene pacientes, camas, episodios, nombres profesionales'
      );
    });

    it('explains overlap when only Gestión de Camas timing is available', () => {
      render(
        <RayenSyncTechnicalMetricsPanel
          performance={{
            stagesMs: { dualCapture: 1000, captureGestionCamas: 700 },
            counters: { requests: 0, cacheHits: 0, patches: 0, retries: 0, timeouts: 0 },
          }}
        />
      );
      fireEvent.click(screen.getByText('Detalle técnico'));
      expect(screen.getByText(/Las fuentes se leen en paralelo/)).toBeVisible();
    });

    it('renders nothing for legacy events without technical telemetry', () => {
      const { container } = render(<RayenSyncTechnicalMetricsPanel />);
      expect(container).toBeEmptyDOMElement();
    });

    it('does not mislabel legacy retry telemetry without a temporal target as current', () => {
      render(
        <RayenSyncTechnicalMetricsPanel
          performance={{
            stagesMs: {},
            counters: { requests: 0, cacheHits: 0, patches: 0, retries: 0, timeouts: 0 },
            coordination: {
              structuralReplans: 0,
              confirmedEpisodes: 0,
              omittedEpisodes: 0,
              clinicalRetries: 1,
            },
          }}
        />
      );

      fireEvent.click(screen.getByText('Detalle técnico'));

      expect(screen.queryByText(/Contexto actual/)).not.toBeInTheDocument();
      expect(screen.getByText(/1 reintento clínico/)).toBeVisible();
    });

    it('renders singular and plural inflections and embedded mode without summary disclosure', () => {
      render(
        <RayenSyncTechnicalMetricsPanel
          embedded
          performance={{
            stagesMs: {
              closeWait: 95,
              staffRegistration: 40,
              cudyrArchive: 1_200,
              cudyrArchivePlacementReads: 300,
              cudyrArchiveWrites: 400,
            },
            counters: { requests: 1, cacheHits: 1, patches: 1, retries: 2, timeouts: 1 },
            coordination: {
              target: 'current',
              structuralReplans: 1,
              confirmedEpisodes: 4,
              omittedEpisodes: 0,
              clinicalRetries: 2,
            },
            persistenceTrace: {
              historical: { callableAttempts: 1, clientRetries: 2, transactionRetries: 2 },
            },
          }}
        />
      );

      const panel = screen.getByTestId('rayen-sync-technical-metrics');
      expect(panel.tagName).toBe('DIV');
      expect(screen.queryByText('Detalle técnico')).not.toBeInTheDocument();
      expect(panel).toHaveTextContent('Espera del cierre tras el guardado');
      expect(panel).toHaveTextContent('Registro del personal incluido');
      expect(panel).toHaveTextContent('Archivo CUDYR: ubicaciones sumadas');
      expect(panel).toHaveTextContent('Archivo CUDYR: escrituras sumadas');
      expect(panel).toHaveTextContent(
        '1 solicitud Eloísa · 1 acierto de caché · 1 parche · 2 reintentos · 1 timeout'
      );
      expect(panel).toHaveTextContent(
        'Persistencia autoritativa: 0 actuales · 1 histórica · 2 reintentos cliente · 2 reintentos Firestore'
      );
      expect(panel).toHaveTextContent(
        'Contexto actual · 1 replanteamiento estructural · 4 episodios confirmados · 0 omitidos · 2 reintentos clínicos'
      );
    });
  });
});
