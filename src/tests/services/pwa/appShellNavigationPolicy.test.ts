// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  APP_SHELL_PRECACHE_URL,
  isAppShellPrecacheNavigation,
} from '@/services/pwa/appShellNavigationPolicy';

const ORIGIN = 'https://hhr-hospitalizados.app';

const check = (url: string, mode: RequestMode = 'navigate') =>
  isAppShellPrecacheNavigation(new URL(url), { mode }, ORIGIN);

describe('appShellNavigationPolicy', () => {
  it('targets /index.html as the revision-locked precache shell', () => {
    expect(APP_SHELL_PRECACHE_URL).toBe('/index.html');
  });

  it('serves standard SPA navigations from precache', () => {
    expect(check(`${ORIGIN}/`)).toBe(true);
    expect(check(`${ORIGIN}/?date=2026-12-03`)).toBe(true);
    expect(check(`${ORIGIN}/census?date=2026-12-03`)).toBe(true);
    expect(check(`${ORIGIN}/nursing-handoff`)).toBe(true);
    expect(check(`${ORIGIN}/wound-care/mobile-upload/session-123`)).toBe(true);
    expect(check(`${ORIGIN}/recetas/upload`)).toBe(true);
  });

  it('keeps routes with custom headers, server endpoints, or file extensions on NetworkFirst', () => {
    expect(check(`${ORIGIN}/documentos/escanear-demo`)).toBe(false);
    expect(check(`${ORIGIN}/documentos/escanear-demo/test`)).toBe(false);
    expect(check(`${ORIGIN}/api/entrega-turno`)).toBe(false);
    expect(check(`${ORIGIN}/.netlify/functions/firebase-config`)).toBe(false);
    expect(check(`${ORIGIN}/offline.html`)).toBe(false);
    expect(check(`${ORIGIN}/version.json`)).toBe(false);
    expect(check(`${ORIGIN}/assets/index.js`)).toBe(false);
  });

  it('ignores non-navigation and cross-origin requests', () => {
    expect(check(`${ORIGIN}/census`, 'cors')).toBe(false);
    expect(check(`${ORIGIN}/census`, 'same-origin')).toBe(false);
    expect(check('https://accounts.google.com/o/oauth2/auth', 'navigate')).toBe(false);
  });
});
