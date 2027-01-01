import { useEffect, useRef, useState } from 'react';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { prepareCudyrCensusApproval } from '@/services/cudyr/cudyrCensusApproval';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { readPendingCudyrEpisodes } from '@/features/cudyr/services/cudyrPendingRead';
import {
  approveCudyrReconstructedCensus,
  loadCudyrVerifiedContexts,
} from '@/features/cudyr/services/cudyrVerifiedContextService';

export const CudyrCensusApprovalButton = ({
  data,
  onApproved,
}: {
  data: CudyrReportDataset;
  onApproved: () => void;
}) => {
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState(
    // Neutral by default: a month may be approved without documentary reconciliation.
    'Censo HHR revisado: todos los días cerrados tienen CUDYR comprobado en Eloísa y no quedan filas por revisar. Se aprueba como población oficial del informe CUDYR.'
  );
  const approve = async () => {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    const startedScope = authoringSessionScope();
    const guard = guardAuthoringSession({
      signal: controller.signal,
      message: 'La sesión cambió. Vuelva a abrir el mes.',
    });
    const { check } = guard;
    setBusy(true);
    setError('');
    try {
      const days = await prepareCudyrCensusApproval(data);
      check();
      const month = data.from.slice(0, 7);
      const isPolicyV3 = data.policyVersion === 3 && data.monthRevision !== undefined;
      // P1-J: For Policy v3, bind approval to the exact documentary revision shown to the user
      // (avoiding a fresh read that could silently adopt a concurrent v2 approval).
      let expectedRevision = data.reviewRevision ?? 0;
      if (!isPolicyV3) {
        const reviews = await loadCudyrVerifiedContexts(data.from, data.to, controller.signal);
        check();
        const review = reviews.find(r => r.month === month);
        expectedRevision = review?.revision ?? 0;
      }
      // P1-G: Re-check author's local offline pending queue immediately before submitting approval.
      let pending: Awaited<ReturnType<typeof readPendingCudyrEpisodes>>;
      try {
        pending = await readPendingCudyrEpisodes();
      } catch {
        check();
        throw new Error(
          'No se pudo verificar la cola local de pendientes antes de aprobar el cierre oficial.'
        );
      }
      check();
      if (
        pending.some(
          item =>
            item.dates.some(date => date >= data.from && date <= data.to) ||
            (Boolean(item.contextUnknownBefore) &&
              item.contextUnknownBefore! >= data.from &&
              (!item.clinicalEpisodeId ||
                data.rows.some(
                  row =>
                    row.clinicalEpisodeId === item.clinicalEpisodeId &&
                    row.date <= item.contextUnknownBefore!
                )))
        )
      ) {
        throw new Error(
          'Hay guardados CUDYR pendientes en este dispositivo; sincronice y recargue antes de aprobar.'
        );
      }
      await approveCudyrReconstructedCensus(
        {
          month,
          expectedRevision,
          ...(isPolicyV3
            ? { expectedMonthRevision: data.monthRevision, policyVersion: 3 as const }
            : {}),
          operationId: crypto.randomUUID(),
          reason,
          days,
        },
        guard
      );
      onApproved();
      setOpen(false);
    } catch (caught) {
      // R15-04 & R16-02: Propagate server `data-loss` from approval to shared cache invalidation
      // BEFORE returning on unmount abort, strictly preserving the original session scope!
      const code =
        caught && typeof caught === 'object' && 'code' in caught
          ? String((caught as { code?: unknown }).code)
          : '';
      if (
        (code === 'functions/data-loss' || code === 'data-loss') &&
        startedScope &&
        authoringSessionScope() === startedScope
      ) {
        cudyrReportCache(loadCudyrReport, startedScope, true).requireFullAudit(
          data.from.slice(0, 7)
        );
      }
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : 'No se pudo guardar el cierre.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  if (!open)
    return (
      <button type="button" className="text-teal-800 underline" onClick={() => setOpen(true)}>
        Aprobar censo reconstruido
      </button>
    );
  return (
    <div className="space-y-2 rounded border border-teal-100 bg-teal-50 p-3">
      <p>
        Se aprueba la población reconstruida de {data.from.slice(0, 7)} para el informe CUDYR. Se
        conserva el cotejo original como respaldo.
      </p>
      <label className="block">
        Motivo del cierre
        <textarea
          className="mt-1 block w-full rounded border bg-white p-2"
          value={reason}
          onChange={e => setReason(e.target.value)}
          disabled={busy}
          maxLength={1800}
        />
      </label>
      <div className="flex gap-3">
        <button
          type="button"
          disabled={busy || reason.trim().length < 20}
          onClick={() => void approve()}
          className="rounded bg-teal-700 px-3 py-1 text-white disabled:opacity-40"
        >
          {busy ? 'Guardando…' : 'Confirmar cierre oficial'}
        </button>
        <button type="button" disabled={busy} onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
      {error && (
        <p role="alert" className="text-red-800">
          {error}
        </p>
      )}
    </div>
  );
};
