// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extensionPackageRoot } from './extensionSourcePath';
import '~/eloisa-extension/centro/hhr-ui-styles.js';
import '~/eloisa-extension/centro/hhr-ui.js';
import {
  isRayenExtensionHealthReport,
  RAYEN_EXTENSION_HEALTH_PUSH_TYPE,
  RAYEN_EXTENSION_PROTOCOL_VERSION,
  RAYEN_EXTENSION_HEALTH_REQUEST_TYPE,
  RAYEN_EXTENSION_HEALTH_RESULT_TYPE,
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
  requestRayenExtensionHealth,
  subscribeToRayenExtensionHealthPush,
} from '@/features/rayen-import/bridge/extensionHealthBridge';
import type { RayenExtensionHealthReport } from '@/features/rayen-import/bridge/extensionHealthBridge';
import {
  RAYEN_GC_CONNECT_REQUEST_TYPE,
  RAYEN_GC_CONNECT_RESULT_TYPE,
  requestGestionCamasConnect,
} from '@/features/rayen-import/bridge/gestionCamasConnectChannel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('extensionHealthBridge', () => {
  const report: RayenExtensionHealthReport = {
    version: '0.48.61',
    runtimeGeneration: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    runtimeStartedAt: 1_788_445_690_306,
    protocolVersion: 1,
    capabilities: ['patient-flow-report'],
    checkedAt: '2026-07-14T05:00:00.000Z',
    fichaMedico: { status: 'ready', reason: 'connected', message: 'Ficha Médico disponible.' },
    gestionCamas: { status: 'ready', reason: 'connected', message: 'Gestión de Camas disponible.' },
    hhr: { status: 'ready', reason: 'connected', message: 'HHR enlazado.' },
  };

  describe('extensionHealthBridge', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('validates a complete capability report', () => {
      expect(isRayenExtensionHealthReport(report)).toBe(true);
      expect(isRayenExtensionHealthReport({ ...report, buildId: 'a'.repeat(64) })).toBe(true);
      expect(isRayenExtensionHealthReport({ ...report, buildId: 'reused-version' })).toBe(false);
      expect(isRayenExtensionHealthReport({ ...report, fichaMedico: { status: 'unknown' } })).toBe(
        false
      );
      expect(isRayenExtensionHealthReport({ ...report, protocolVersion: '1' })).toBe(false);
      expect(isRayenExtensionHealthReport({ ...report, syncPreflight: true })).toBe(true);
      expect(isRayenExtensionHealthReport({ ...report, syncPreflight: 'true' })).toBe(false);
      expect(
        isRayenExtensionHealthReport({
          ...report,
          fichaMedico: { ...report.fichaMedico, reason: 'invented' },
        })
      ).toBe(false);
      expect(isRayenExtensionHealthReport({ ...report, capabilities: [false] })).toBe(false);
    });

    it('agrees with the installed extension contract', () => {
      const contract = JSON.parse(
        readFileSync(join(extensionPackageRoot, 'contracts', 'bridge-protocol.json'), 'utf8')
      );
      expect(contract).toMatchObject({
        schemaVersion: 1,
        consumer: 'HHR',
        protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
        clinicalDataInRelease: false,
      });
    });

    it('rejects invalid clocks and malformed session metadata', () => {
      expect(isRayenExtensionHealthReport({ ...report, checkedAt: '2026-02-30T18:00:00Z' })).toBe(
        false
      );
      for (const fields of [
        { remainingSeconds: NaN },
        { expiresAt: Infinity },
        { identity: { fullName: [] } },
      ]) {
        expect(
          isRayenExtensionHealthReport({
            ...report,
            fichaMedico: { ...report.fichaMedico, ...fields },
          })
        ).toBe(false);
      }
    });

    it('settles offline without leaking a transport error or leaving a pending timer', async () => {
      vi.useFakeTimers();
      vi.spyOn(window, 'postMessage').mockImplementation(() => {
        throw new Error('transport detail');
      });
      await expect(requestRayenExtensionHealth()).resolves.toEqual({
        report: null,
        error: 'Sin conexión con Eloísa. Puedes seguir trabajando en HHR.',
      });
      expect(vi.getTimerCount()).toBe(0);
    });

    it('a relay error overrides an attached green report', async () => {
      const post = vi.spyOn(window, 'postMessage');
      const pending = requestRayenExtensionHealth(1000, { verifySessions: true });
      const { reqId } = post.mock.calls[0][0] as { reqId: string };
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE,
            reqId,
            report,
            error: 'transport detail',
          },
        })
      );
      await expect(pending).resolves.toEqual({
        report: null,
        error: 'Sin conexión con Eloísa. Puedes seguir trabajando en HHR.',
      });
    });

    it('correlates the health response and returns the extension report', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenExtensionHealth(1000);
      const payload = postMessageSpy.mock.calls[0]?.[0] as { reqId: string; type: string };

      expect(payload.type).toBe(RAYEN_EXTENSION_HEALTH_REQUEST_TYPE);

      let settled = false;
      void request.then(() => {
        settled = true;
      });
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: { type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE, reqId: payload.reqId, report },
        })
      );
      await Promise.resolve();
      expect(settled).toBe(false);

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE, reqId: payload.reqId, report },
        })
      );

      await expect(request).resolves.toEqual({ report });
    });

    it('requests authenticated source verification only for an active preflight', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenExtensionHealth(1000, { verifySessions: true });
      const payload = postMessageSpy.mock.calls[0]?.[0] as {
        reqId: string;
        verifySessions: boolean;
      };
      expect(payload.verifySessions).toBe(true);
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE, reqId: payload.reqId, report },
        })
      );
      await expect(request).resolves.toEqual({ report });
    });

    it.each([5_000, 20_000])(
      'accepts a valid synchronization preflight after %i ms',
      async delayMs => {
        vi.useFakeTimers();
        const postMessageSpy = vi.spyOn(window, 'postMessage');
        const request = requestRayenExtensionHealth(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS);
        const payload = postMessageSpy.mock.calls[0]?.[0] as { reqId: string };

        setTimeout(() => {
          window.dispatchEvent(
            new MessageEvent('message', {
              origin: window.location.origin,
              source: window,
              data: { type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE, reqId: payload.reqId, report },
            })
          );
        }, delayMs);

        await vi.advanceTimersByTimeAsync(delayMs);

        await expect(request).resolves.toEqual({ report });
      }
    );

    it('ignores a late response whose reqId belongs to an earlier request', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestRayenExtensionHealth(1_000);
      const payload = postMessageSpy.mock.calls[0]?.[0] as { reqId: string };
      let settled = false;
      void request.then(() => {
        settled = true;
      });

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE,
            reqId: `${payload.reqId}-anterior`,
            report,
          },
        })
      );
      await Promise.resolve();
      expect(settled).toBe(false);

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { type: RAYEN_EXTENSION_HEALTH_RESULT_TYPE, reqId: payload.reqId, report },
        })
      );
      await expect(request).resolves.toEqual({ report });
    });

    it('entrega los reportes empujados por la extensión al suscriptor', () => {
      const received: RayenExtensionHealthReport[] = [];
      const unsubscribe = subscribeToRayenExtensionHealthPush(pushed => received.push(pushed));
      const pushedReport = { ...report, capabilities: ['health-push'] };

      const push = (data: Record<string, unknown>, origin = window.location.origin) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            origin,
            source: window,
            data: { type: RAYEN_EXTENSION_HEALTH_PUSH_TYPE, ...data },
          })
        );
      push({ report: pushedReport }, 'https://otro-origen.example');
      push({ report: { version: 42 } });
      push({ report: pushedReport, errorCode: 'session_required' });
      push({ report: pushedReport, ok: false });
      expect(received).toEqual([]);

      push({ report: pushedReport });
      expect(received).toEqual([pushedReport]);

      unsubscribe();
      push({ report: pushedReport });
      expect(received).toHaveLength(1);
    });

    it('ends a synchronization preflight at its explicit bounded timeout', async () => {
      vi.useFakeTimers();
      const request = requestRayenExtensionHealth(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS);

      await vi.advanceTimersByTimeAsync(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS + 1);

      await expect(request).resolves.toEqual({
        report: null,
        error: 'Sin conexión con Eloísa. Puedes seguir trabajando en HHR.',
      });
    });
  });

  describe('extension health report · vigencia absoluta', () => {
    it('acepta expiresAt (epoch ms o null) en cada fuente y rechaza otros tipos', async () => {
      const { isRayenExtensionHealthReport, RAYEN_EXTENSION_PROTOCOL_VERSION } =
        await import('@/features/rayen-import/bridge/extensionHealthBridge');
      const base = {
        version: '0.48.61',
        protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
        checkedAt: '2026-09-02T13:41:09.361Z',
        fichaMedico: {
          status: 'ready',
          message: 'ok',
          expiresAt: 1_788_445_690_306,
          remainingSeconds: 82_800,
        },
        gestionCamas: { status: 'ready', message: 'ok', expiresAt: null, remainingSeconds: null },
      };
      expect(isRayenExtensionHealthReport(base)).toBe(true);
      expect(
        isRayenExtensionHealthReport({
          ...base,
          fichaMedico: { ...base.fichaMedico, expiresAt: 'mañana' },
        })
      ).toBe(false);
    });
  });
});

describe('gestionCamasConnectChannel', () => {
  describe('gestionCamasConnectChannel', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('correlaciona la respuesta por reqId y entrega el resultado de apertura', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const request = requestGestionCamasConnect({ renew: true });
      const payload = postMessageSpy.mock.calls[0]?.[0] as {
        type: string;
        reqId: string;
        renew: boolean;
      };

      expect(payload.type).toBe(RAYEN_GC_CONNECT_REQUEST_TYPE);
      expect(payload.renew).toBe(true);

      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { type: RAYEN_GC_CONNECT_RESULT_TYPE, reqId: `${payload.reqId}-otro`, ok: false },
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: { type: RAYEN_GC_CONNECT_RESULT_TYPE, reqId: payload.reqId, ok: true },
        })
      );

      await expect(request).resolves.toEqual({ ok: true });
    });

    it('propaga el error de la extensión y degrada con timeout acotado', async () => {
      const postMessageSpy = vi.spyOn(window, 'postMessage');
      const failing = requestGestionCamasConnect();
      const payload = postMessageSpy.mock.calls[0]?.[0] as { reqId: string };
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: RAYEN_GC_CONNECT_RESULT_TYPE,
            reqId: payload.reqId,
            ok: false,
            error: 'No se pudo abrir Gestión de Camas.',
          },
        })
      );
      await expect(failing).resolves.toEqual({
        ok: false,
        error: 'No se pudo abrir Gestión de Camas.',
      });

      vi.useFakeTimers();
      const timedOut = requestGestionCamasConnect({}, 5_000);
      await vi.advanceTimersByTimeAsync(5_001);
      await expect(timedOut).resolves.toEqual({
        ok: false,
        error: 'La extensión no respondió al abrir Gestión de Camas. Vuelve a comprobar.',
      });
    });
  });
});

describe('operationsBarUi', () => {
  type Controller = {
    closeMenu: (restoreFocus?: boolean) => void;
    scheduleIdle: () => void;
    setActive: (module: string) => void;
    setCollapsed: (collapsed: boolean, persist?: boolean) => void;
  };

  const ui = () =>
    (
      globalThis as unknown as {
        HhrUI: {
          createOperationsBarController: (options: Record<string, unknown>) => Controller;
          enableRovingFocus: (root: ShadowRoot) => void;
        };
      }
    ).HhrUI;

  const makeBar = (storedCollapsed = false, deferRestore = false) => {
    const host = document.createElement('aside');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
    <button class="brand"></button>
    <div class="modules"><button class="module hhr-ops-recipes"></button>
      <button class="module hhr-ops-exams" aria-expanded="false"></button>
      <button class="module hhr-ops-favorites"></button></div>
    <button class="session hhr-ops-session"></button><button class="collapse"></button>
    <div class="exams-menu" hidden><button role="menuitem" data-module="lab">Lab</button>
      <button role="menuitem" data-module="imaging">Imágenes</button></div>`;
    document.body.appendChild(host);
    const stored: boolean[] = [];
    const selected: string[] = [];
    const opened = vi.fn();
    let restore = () => {};
    const controller = ui().createOperationsBarController({
      root,
      host,
      onOpenBrand: opened,
      onExamSelect: (module: string) => selected.push(module),
      storageArea: {
        get: (_key: string, callback: (value: object) => void) => {
          restore = () => callback({ hhrOperationsBarCollapsed: storedCollapsed });
          if (!deferRestore) restore();
        },
        set: (value: { hhrOperationsBarCollapsed: boolean }) =>
          stored.push(value.hhrOperationsBarCollapsed),
      },
    });
    ui().enableRovingFocus(root);
    return { host, root, controller, stored, selected, opened, restore: () => restore() };
  };

  describe('HHR operations bar UI controller', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      document.body.innerHTML = '';
    });

    it('restores collapse and expands from the logo without opening the center', () => {
      const { host, root, stored, opened } = makeBar(true);
      expect(host.classList.contains('is-collapsed')).toBe(true);
      (root.querySelector('.brand') as HTMLButtonElement).click();
      expect(host.classList.contains('is-collapsed')).toBe(false);
      expect(stored).toEqual([false]);
      expect(opened).not.toHaveBeenCalled();
      (root.querySelector('.brand') as HTMLButtonElement).click();
      expect(opened).toHaveBeenCalledOnce();
    });

    it('does not let a late preference restore overwrite an immediate brand action', () => {
      const { host, root, opened, restore } = makeBar(true, true);
      (root.querySelector('.brand') as HTMLButtonElement).click();
      expect(opened).not.toHaveBeenCalled();
      restore();
      expect(host.classList.contains('is-collapsed')).toBe(false);
      expect(opened).not.toHaveBeenCalled();
    });

    it('opens Exámenes by keyboard, routes the choice and returns focus on Escape', () => {
      const { root, selected } = makeBar();
      const trigger = root.querySelector('.hhr-ops-exams') as HTMLButtonElement;
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(root.activeElement?.getAttribute('data-module')).toBe('lab');
      root.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(root.activeElement).toBe(trigger);
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      expect(root.activeElement?.getAttribute('data-module')).toBe('lab');
      root.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
      );
      trigger.click();
      (root.querySelector('[data-module="imaging"]') as HTMLButtonElement).click();
      expect(selected).toEqual(['imaging']);
      trigger.click();
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    });

    it('keeps the compact mobile control within the viewport', () => {
      const styles = (globalThis as unknown as { HhrUI: { barCss: string } }).HhrUI.barCss;
      expect(styles).toContain('@media(max-width:560px)');
      expect(styles).toContain('max-width:calc(100vw - 32px)');
      expect(styles).toContain('@media(max-width:340px)');
      expect(styles).toContain('.module { width:28px; padding:0 5px; }');
    });

    it('skips responsive-hidden controls during roving keyboard focus', () => {
      const { root } = makeBar();
      const exams = root.querySelector('.hhr-ops-exams') as HTMLButtonElement;
      (root.querySelector('.hhr-ops-favorites') as HTMLButtonElement).style.display = 'none';
      (root.querySelector('.session') as HTMLButtonElement).style.display = 'none';
      exams.focus();
      exams.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      expect(root.activeElement).toBe(root.querySelector('.collapse'));
    });

    it('suspends roving focus while the bar is collapsed', () => {
      const { root, controller } = makeBar();
      const brand = root.querySelector('.brand') as HTMLButtonElement;
      controller.setCollapsed(true, false);
      brand.focus();
      const event = new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      });
      brand.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(root.activeElement).toBe(brand);
    });

    it('skips a disabled laboratory item and maps both exam modules to one active button', () => {
      const { root, controller, selected } = makeBar();
      const lab = root.querySelector('[data-module="lab"]') as HTMLButtonElement;
      lab.setAttribute('aria-disabled', 'true');
      lab.click();
      expect(selected).toEqual([]);
      (root.querySelector('.hhr-ops-exams') as HTMLButtonElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
      );
      expect(root.activeElement?.getAttribute('data-module')).toBe('imaging');
      controller.setActive('lab');
      expect(root.querySelector('.hhr-ops-exams')?.classList.contains('is-active')).toBe(true);
      controller.setActive('recipes');
      expect(root.querySelector('.hhr-ops-recipes')?.classList.contains('is-active')).toBe(true);
      controller.setActive('connection');
      expect(root.querySelector('.session')?.classList.contains('is-active')).toBe(true);
      expect(root.querySelector('.session')?.getAttribute('aria-current')).toBe('page');
      controller.setActive('recipes');
      expect(root.querySelector('.session')?.classList.contains('is-active')).toBe(false);
      expect(root.querySelector('.session')?.hasAttribute('aria-current')).toBe(false);
      controller.setActive('connection');
      const collapse = root.querySelector('.collapse') as HTMLButtonElement;
      collapse.focus();
      collapse.click();
      expect(root.activeElement).toBe(root.querySelector('.brand'));
    });

    it('dims only while idle and never when the connection is offline', () => {
      const { host, root, controller } = makeBar();
      vi.advanceTimersByTime(4000);
      expect(host.classList.contains('is-idle')).toBe(true);
      host.dispatchEvent(new Event('pointerenter'));
      expect(host.classList.contains('is-idle')).toBe(false);
      root.querySelector('.session')?.classList.add('is-offline');
      controller.scheduleIdle();
      vi.advanceTimersByTime(4000);
      expect(host.classList.contains('is-idle')).toBe(false);
    });
  });
});
