/**
 * What the production log can count about sync notices: each event goes the whole way, from the
 * producer through the browser sanitizer and the beacon to the Netlify ingest policy, and only
 * closed values survive.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { presentSyncOutcomeFeedback } from '@/hooks/controllers/dailyRecordSyncNotificationController';
import { parseOperationalTelemetryBody } from '@/shared/observability/operationalTelemetryIngestPolicy';

const beacons: Blob[] = [];

const ingestedEvents = async () =>
  Promise.all(
    beacons.map(async blob => {
      const parsed = parseOperationalTelemetryBody(await blob.text());
      if (!parsed.ok) throw new Error(`ingest refused the beacon: ${parsed.reason}`);
      return parsed.event;
    })
  );

describe('sync notices reach the production log as countable values', () => {
  beforeEach(() => {
    beacons.length = 0;
    vi.stubEnv('VITE_OPERATIONAL_TELEMETRY_ENDPOINT', '/.netlify/functions/operational-telemetry');
    Object.defineProperty(globalThis, 'navigator', {
      value: { sendBeacon: (_url: string, blob: Blob) => (beacons.push(blob), true) },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('counts the sync notice shown to the person by its kind, never by its text', async () => {
    const shown = vi.fn();
    presentSyncOutcomeFeedback(
      {
        channel: 'warning',
        kind: 'auto_merged',
        title: 'Cambio actualizado',
        message: 'El sistema integró los cambios recientes automáticamente.',
      },
      'Actualización',
      { success: vi.fn(), warning: shown, error: vi.fn() }
    );

    expect(shown).toHaveBeenCalledWith(
      'Cambio actualizado',
      'El sistema integró los cambios recientes automáticamente.'
    );
    await vi.waitFor(() => expect(beacons).toHaveLength(1));
    const [event] = await ingestedEvents();
    expect(event).toMatchObject({
      category: 'daily_record',
      status: 'degraded',
      operation: 'daily_record_sync_notice',
      context: { noticeKind: 'auto_merged' },
      issues: [],
    });
    expect(JSON.stringify(event)).not.toContain('integró');
  });

  it('keeps a routine confirmation and an unclassified notice out of the count', async () => {
    const channels = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
    presentSyncOutcomeFeedback(
      { channel: 'success', title: 'Cambio guardado', message: 'Confirmado.' },
      'Actualización',
      channels
    );
    presentSyncOutcomeFeedback(
      { channel: 'warning', title: 'Sincronización', message: 'Refresco parcial.' },
      'Sincronización',
      channels
    );

    expect(channels.success).toHaveBeenCalledTimes(1);
    expect(channels.warning).toHaveBeenCalledTimes(1);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(beacons).toHaveLength(0);
  });

  it('drops a notice kind that is not a closed value', async () => {
    presentSyncOutcomeFeedback(
      {
        channel: 'warning',
        // A crafted kind must not reach the log as free text.
        kind: 'Persona Sintetica' as 'auto_merged',
        title: 'x',
        message: 'y',
      },
      'Actualización',
      { success: vi.fn(), warning: vi.fn(), error: vi.fn() }
    );

    await vi.waitFor(() => expect(beacons).toHaveLength(1));
    const events = await ingestedEvents();
    expect(events.map(event => event.context)).toEqual([{}]);
    expect(JSON.stringify(events)).not.toContain('Persona');
  });
});
