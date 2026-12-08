// @vitest-environment jsdom
import {
  motherAndNewbornDiff,
  repository,
  resetPreviousDayAdmissionFixtures,
} from './previousDayAdmissionCorrections.fixtures';
import { ClinicalAntecedentDau } from '@/features/census/components/patient-row/ClinicalAntecedentDau';
import { resolveIsNewAdmissionForRecord } from '@/features/census/controllers/patientRowIndicatorsController';
import { decodeClinicalDauAuth } from '@/features/rayen-import/bridge/clinicalDauAuth';
import { RayenConnectionMonitor } from '@/features/rayen-import/components/RayenConnectionMonitor';
import { RayenImportPreviewModal } from '@/features/rayen-import/components/RayenImportPreviewModal';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type { RayenSyncBundle } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { ApplyResult } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/domain/historicalSnapshotReconstruction';
import { computePreviousDayEdits } from '@/features/rayen-import/domain/previousDayCorrections';
import type { RayenSyncRun } from '@/features/rayen-import/domain/rayenSyncHistory';
import {
  applyConfirmedRayenImport,
  hasSkippedPreviousDayCorrections,
} from '@/features/rayen-import/hooks/confirmRayenImport';
import { prepareRayenStructuralPlan } from '@/features/rayen-import/hooks/prepareRayenStructuralPlan';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ClinicalAntecedentDauLogin', () => {
  const flowId = '00000000-0000-4000-8000-000000000001';
  const extensionOrigin = `chrome-extension://${'a'.repeat(32)}`;
  const auth = { flowId, url: `${extensionOrigin}/urgency-login.html?flow=${flowId}` };
  const getFrame = () => {
    const frame = screen.getByTitle('Acceso seguro a Rayen Urgencias');
    if (!(frame instanceof HTMLIFrameElement)) throw new Error('Missing synthetic iframe');
    return frame;
  };
  const complete = (frame: HTMLIFrameElement, overrides = {}) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: frame.contentWindow,
        origin: extensionOrigin,
        data: { type: 'HHR_URGENCY_LOGIN_STATE', flowId, state: 'authenticated' },
        ...overrides,
      })
    );

  describe('DAU login remains beside the selected care', () => {
    it('embeds only the extension page and never renders a password input in HHR', async () => {
      const request = vi.fn(async () => ({ auth }));
      render(<ClinicalAntecedentDau request={request} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' }));
      });
      await screen.findByTitle('Acceso seguro a Rayen Urgencias');
      expect(getFrame()).toHaveAttribute('src', auth.url);
      expect(getFrame()).toHaveAttribute('referrerpolicy', 'no-referrer');
      expect(screen.queryByLabelText('Contraseña')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' })).toBeDisabled();
    });

    it('retries the original selected download only after authenticated completion', async () => {
      const request = vi
        .fn()
        .mockResolvedValueOnce({ auth })
        .mockResolvedValueOnce({ opened: true });
      render(<ClinicalAntecedentDau request={request} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' }));
      });
      await screen.findByTitle('Acceso seguro a Rayen Urgencias');
      act(() => {
        complete(getFrame());
      });
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(screen.queryByTitle('Acceso seguro a Rayen Urgencias')).not.toBeInTheDocument();
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' })
        ).not.toBeDisabled()
      );
    });

    it('ignores a completion from the host page, another origin or another flow', async () => {
      const request = vi.fn(async () => ({ auth }));
      render(<ClinicalAntecedentDau request={request} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' }));
      });
      await screen.findByTitle('Acceso seguro a Rayen Urgencias');
      act(() => {
        complete(getFrame(), { source: window });
        complete(getFrame(), { origin: 'https://untrusted.example' });
        complete(getFrame(), {
          data: { type: 'HHR_URGENCY_LOGIN_STATE', flowId: 'another-flow', state: 'authenticated' },
        });
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(getFrame()).toBeInTheDocument();
    });

    it('does not resume a cancelled login or a login belonging to an unmounted episode', async () => {
      const request = vi.fn(async () => ({ auth }));
      const view = render(<ClinicalAntecedentDau key="episode-1" request={request} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' }));
      });
      await screen.findByTitle('Acceso seguro a Rayen Urgencias');
      const previous = getFrame();
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar acceso' }));
      view.rerender(<ClinicalAntecedentDau key="episode-2" request={request} />);
      act(() => {
        complete(previous);
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(screen.queryByTitle('Acceso seguro a Rayen Urgencias')).not.toBeInTheDocument();
    });

    it('offers another native profile while preserving the definitive identity error after cancellation', async () => {
      const request = vi.fn(async () => ({
        error: 'La atención corresponde a otro establecimiento.',
        auth: { ...auth, reason: 'profile' as const },
      }));
      render(<ClinicalAntecedentDau request={request} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Descargar DAU oficial (PDF)' }));
      });
      await screen.findByRole('alert');
      expect(screen.queryByTitle('Acceso seguro a Rayen Urgencias')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con otro perfil' }));
      await screen.findByTitle('Acceso seguro a Rayen Urgencias');
      fireEvent.click(screen.getByRole('button', { name: 'Cerrar acceso' }));
      expect(screen.getByRole('alert')).toHaveTextContent(
        'La atención corresponde a otro establecimiento.'
      );
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  describe('credential frame boundary', () => {
    it('accepts the packaged login page and the exact single flow parameter', () => {
      expect(decodeClinicalDauAuth(auth)).toEqual(auth);
    });
    it.each([
      'https://untrusted.example/urgency-login.html',
      `${extensionOrigin}/another-page.html?flow=${flowId}`,
      `${extensionOrigin}/urgency-login.html?flow=${flowId}&extra=1`,
      `${extensionOrigin}/urgency-login.html?flow=another-flow`,
      `${extensionOrigin}/urgency-login.html?flow=${flowId}#fragment`,
    ])('rejects an untrusted or malformed login URL', url => {
      expect(decodeClinicalDauAuth({ flowId, url })).toBeUndefined();
    });
  });
});

describe('EloisaLinksRing', () => {
  const renderMonitor = () =>
    render(
      <RayenConnectionMonitor
        extension={{
          connection: 'ready',
          message: 'Extensión Eloísa operativa.',
          canSync: true,
          report: null,
          refresh: vi.fn(async () => ({
            connection: 'ready' as const,
            message: 'Extensión Eloísa operativa.',
            canSync: true,
            report: null,
          })),
          adoptReport: vi.fn(),
        }}
        working={false}
        lastSyncLine="Última 31-08-2026 · 17:37 h"
        open={false}
        onOpenChange={vi.fn()}
      />
    );

  const mark = () => screen.getByRole('button', { name: 'Accesos a Eloísa' });

  const openRing = async () => {
    fireEvent.click(mark());
    return screen.findByRole('menu', { name: 'Accesos a Eloísa' });
  };

  describe('Eloísa links ring', () => {
    it('opens from the Eloísa mark with its four pages, each in a new tab', async () => {
      renderMonitor();
      expect(mark()).toHaveAttribute('aria-expanded', 'false');

      const ring = await openRing();
      expect(mark()).toHaveAttribute('aria-expanded', 'true');
      expect(
        within(ring)
          .getAllByRole('menuitem')
          .map(item => item.getAttribute('aria-label'))
      ).toEqual([
        'Hospitalizados en Eloísa',
        'Gestión de camas en Eloísa',
        'Ambulatoria en Eloísa',
        'Urgencias en Eloísa',
      ]);
      const hospitalized = screen.getByTestId('eloisa-link-hospitalized');
      expect(hospitalized).toHaveAttribute(
        'href',
        'https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse'
      );
      expect(hospitalized).toHaveAttribute('target', '_blank');
      expect(hospitalized).toHaveAttribute('rel', 'noopener noreferrer');
      expect(screen.getByTestId('eloisa-link-beds')).toHaveAttribute(
        'href',
        'https://hospitalizado.rayensalud.cl/'
      );
      expect(screen.getByTestId('eloisa-link-outpatient')).toHaveAttribute(
        'href',
        'https://clinicohangaroa.eloisa.cl/'
      );
      expect(screen.getByTestId('eloisa-link-emergency')).toHaveAttribute(
        'href',
        'https://urgencia.saludenred.cl/'
      );
      expect(hospitalized).toHaveFocus();
    });

    it('moves by arrow towards each page and closes with Escape, back on the mark', async () => {
      renderMonitor();
      const ring = await openRing();

      fireEvent.keyDown(ring, { key: 'ArrowRight' });
      expect(screen.getByTestId('eloisa-link-beds')).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
      expect(screen.getByTestId('eloisa-link-emergency')).toHaveFocus();

      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
      expect(screen.queryByRole('menu')).toBeNull();
      expect(mark()).toHaveFocus();
    });

    it('closes after choosing a page or on an outside click', async () => {
      renderMonitor();

      fireEvent.click(within(await openRing()).getByTestId('eloisa-link-beds'));
      expect(screen.queryByRole('menu')).toBeNull();
      expect(mark()).toHaveFocus();

      const ring = await openRing();
      fireEvent.click(ring.previousElementSibling!);
      expect(screen.queryByRole('menu')).toBeNull();
    });
  });
});

describe('historicalResolvedSync', () => {
  const row: EgresoReportRow = {
    run: '12.345.678-5',
    patientName: 'Paciente Resuelto',
    bedLabel: 'H4C1',
    servicio: 'AMQI',
    edad: '40',
    destino: 'Domicilio',
    motivo: 'Alta',
    fechaEgreso: '24-07-2026 17:38',
  };
  const record = asStoredDailyRecordShape({
    date: '2026-07-24',
    beds: {},
    transfers: [],
    cma: [],
    discharges: [
      {
        id: 'resolved',
        bedId: 'H4C1',
        rut: row.run,
        patientName: row.patientName,
        clinicalEpisodeId: '142845',
        movementDate: '2026-07-24',
        time: '15:38',
        movementProvenance: { source: 'gestion_camas' },
      },
    ],
  });

  describe('resolved historical synchronization', () => {
    afterEach(() => vi.useRealTimers());

    it('does not reconstruct an administrative row whose exact discharge is already recorded', async () => {
      const lookupEgresos = vi.fn().mockResolvedValue([
        {
          run: row.run,
          encounterId: '142845',
          egreso: { id: '142845', hasAdministrativeDischarge: true },
        },
      ]);
      const fetchStatisticalDischarge = vi.fn().mockResolvedValue({ base64: 'QQ==' });
      const planningSnapshot = {
        capturedAt: '2026-07-25T13:00:00-06:00',
        facilityId: 1342,
        isComplete: true,
        encounters: [],
      };
      const result = await prepareRayenStructuralPlan({
        baseRecord: record,
        planningSnapshot,
        bundle: { egresoRows: [row] } as RayenSyncBundle,
        isHistoricalDay: true,
        invalidEpisodeIds: new Set<string>(),
        reportDate: record.date,
        dailyRecord: repository,
        isAdmin: true,
        counters: { requests: 0, cacheHits: 0, timeouts: 0 },
        measureEvidence: operation => operation(),
        evidenceClient: {
          lookupHospitalizations: vi.fn().mockResolvedValue({ ok: false }),
          lookupEgresos,
          fetchStatisticalDischarge,
          fetchPatientFlowReport: vi.fn(),
        },
        extractStatisticalText: async () => `Informe Estadístico de Egreso Hospitalario
1.RUN: 1 2 3 4 5 6 7 8 - 5
24 INGRESO 1 0 - 0 0 2 4 - 0 7 - 2 6 Área Médico Quirúrgico Cuidados Medios 4 0 4
25 1er TRASLADO - - -
26 2° TRASLADO - - -
27 3er TRASLADO - - -
28 4° TRASLADO - - -
29 EGRESO 1 5 - 3 8 2 4 - 0 7 - 2 6 1. Domicilio. 4 0 4`,
      });
      expect(lookupEgresos).toHaveBeenCalled();
      expect(fetchStatisticalDischarge).toHaveBeenCalledWith('142845');
      expect(result.diff.conflicts).toEqual([]);
      expect(result.diff.admissions).toEqual([]);
      expect(result.diff.reportEgresos).toEqual([]);
    });

    it.each([
      { fechaEgreso: '24-07-2026 17:39' },
      { encounterId: '142846', fechaEgreso: 'sin fecha verificable' },
      { bedLabel: 'H4C2' },
    ])('does not hide a different or unresolved episode: %j', async change => {
      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        {
          capturedAt: '2026-07-25T13:00:00-06:00',
          facilityId: 1342,
          isComplete: true,
          encounters: [],
        },
        record,
        [{ ...row, ...change }],
        { fetchReport: vi.fn() }
      );
      expect(result.conflicts).toHaveLength(1);
    });

    it('includes a verified, editable night admission in the ordinary confirmation', async () => {
      resetPreviousDayAdmissionFixtures();
      const plan = await computePreviousDayEdits(
        repository,
        motherAndNewbornDiff,
        '2026-07-26',
        false
      );
      expect(plan.edits[0]).toEqual(expect.objectContaining({ automaticNightAdmission: true }));
      const onConfirm = vi.fn();
      render(
        <RayenImportPreviewModal
          isOpen
          diff={{ ...motherAndNewbornDiff, previousDayEdits: plan.edits }}
          error={null}
          onConfirm={onConfirm}
          onCancel={vi.fn()}
        />
      );
      expect(screen.queryByLabelText('Acepto modificar los días previos indicados')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar e importar' }));
      expect(onConfirm).toHaveBeenCalledWith(false);
    });

    it.each([true, false])(
      'persists only automatic admissions and finalizes already-filed departures (remote=%s)',
      async updatedRemotely => {
        resetPreviousDayAdmissionFixtures();
        vi.mocked(repository.updatePartial).mockResolvedValue({
          date: '2026-07-25',
          savedHere: true,
          ...(updatedRemotely
            ? { state: 'confirmed', localCopy: 'current' }
            : { state: 'not_saved', reason: 'blocked' }),
        } as never);
        const plan = await computePreviousDayEdits(
          repository,
          motherAndNewbornDiff,
          '2026-07-26',
          false
        );
        const diff = {
          ...motherAndNewbornDiff,
          previousDayEdits: [
            ...plan.edits,
            {
              day: '2026-07-24',
              reason: 'discharge-day-correction' as const,
              patientNames: ['Otro Paciente'],
              recordExists: true,
              withinEditingWindow: true,
              isSigned: false,
            },
          ],
        };
        const base = { ...record, date: '2026-07-26' };
        const finalizeHistoricalDischarges = vi.fn(async (result: ApplyResult) => result);
        const result = await applyConfirmedRayenImport({
          applyPreviousDays: false,
          base,
          diff,
          dailyRecord: repository,
          isAdmin: false,
          ensureRun: () => ({ id: 'test-sync' }) as RayenSyncRun,
          applyDiff: vi.fn().mockResolvedValue({
            record: base,
            applied: {},
            skipped: [],
          } as unknown as ApplyResult),
          getFreshRecord: vi.fn(),
          replanDiff: vi.fn(),
          clinicalDay: '2026-07-26',
          createId: () => 'test-id',
          finalizeHistoricalDischarges,
        });
        expect(result.historicalCorrectionsPending).toBe(!updatedRemotely);
        expect(finalizeHistoricalDischarges).toHaveBeenCalledTimes(1);
        expect(repository.updatePartial).toHaveBeenCalled();
        expect(
          vi.mocked(repository.updatePartial).mock.calls.every(call => call[0] === '2026-07-25')
        ).toBe(true);
        expect(
          hasSkippedPreviousDayCorrections({ ...diff, previousDayEdits: plan.edits }, false)
        ).toBe(false);
        const admission = motherAndNewbornDiff.admissions[0].patient;
        expect(resolveIsNewAdmissionForRecord({ ...admission, recordDate: '2026-07-25' })).toBe(
          true
        );
        // A madrugada admission is also marked on the calendar day it happened.
        expect(resolveIsNewAdmissionForRecord({ ...admission, recordDate: '2026-07-26' })).toBe(
          true
        );
        expect(resolveIsNewAdmissionForRecord({ ...admission, recordDate: '2026-07-27' })).toBe(
          false
        );
      }
    );

    it('keeps protected or unavailable historical days behind review', async () => {
      resetPreviousDayAdmissionFixtures();
      vi.setSystemTime(new Date('2026-07-29T12:00:00Z'));
      const plan = await computePreviousDayEdits(
        repository,
        motherAndNewbornDiff,
        '2026-07-26',
        false
      );
      expect(plan.edits[0].automaticNightAdmission).toBeUndefined();
      expect(plan.edits[0].withinEditingWindow).toBe(false);
    });
  });
});
