import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { vi } from 'vitest';
import { resolveExtensionPath } from './extensionSourcePath';

import '~/eloisa-extension/contratos/message-contract.js';
import '~/eloisa-extension/contratos/eloisa-map.js';
import '~/eloisa-extension/ficha/hhr-ficha-themes.js';

// Use the shipped startup order and the actual deferred Centro bundle.
const read = (file: string) => readFileSync(resolveExtensionPath(file), 'utf8');
const manifest = JSON.parse(read('manifest.json')) as { content_scripts: { js: string[] }[] };
const entry = 'contenido/content-prescription-print.js';
const scripts = manifest.content_scripts.find(script => script.js.includes(entry))!.js;
const load = (file: string) => vm.runInThisContext(read(file), { filename: file });
for (const file of scripts.slice(0, scripts.indexOf(entry))) {
  if (!file.endsWith('nursing-handoff-preference.js')) load(file);
}
const { files } = (
  globalThis as typeof globalThis & { HhrCenterBundleContract: { files: string[] } }
).HhrCenterBundleContract;
files.forEach(load);
export const storage = {
  local: {
    get: async (_: string, done?: (result: object) => void) => {
      done?.({});
      return {};
    },
  },
  onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
};

export const contentSource = readFileSync(
  resolveExtensionPath('contenido/content-prescription-print.js'),
  'utf8'
);
export const NativeMutationObserver = globalThis.MutationObserver;
export const contentObservers = new Set<MutationObserver>();
const contentTimeouts = new Set<ReturnType<typeof globalThis.setTimeout>>();
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis);

export const setupContent = () => {
  vi.spyOn(window, 'setTimeout').mockImplementation((handler, timeout, ...args) => {
    const timeoutId = nativeSetTimeout(handler, timeout, ...args);
    contentTimeouts.add(timeoutId);
    return timeoutId;
  });
};

export const cleanupContent = () => {
  (
    globalThis as typeof globalThis & { __hhrPrescriptionPrintWaiter?: MutationObserver }
  ).__hhrPrescriptionPrintWaiter?.disconnect();
  delete (globalThis as typeof globalThis & { __hhrPrescriptionPrintWaiter?: MutationObserver })
    .__hhrPrescriptionPrintWaiter;
  contentObservers.forEach(observer => observer.disconnect());
  contentObservers.clear();
  contentTimeouts.forEach(timeoutId => globalThis.clearTimeout(timeoutId));
  contentTimeouts.clear();
  delete (globalThis as typeof globalThis & { __hhrPrescriptionPrintInjected?: boolean })
    .__hhrPrescriptionPrintInjected;
  delete (globalThis as typeof globalThis & { __hhrPrescriptionPrintRuntime?: unknown })
    .__hhrPrescriptionPrintRuntime;
  document.body.innerHTML = '';
  document.documentElement.removeAttribute('data-hhr-prescription-print-script');
  document.documentElement.removeAttribute('data-hhr-prescription-print-state');
  document.documentElement.removeAttribute('data-hhr-ui-active-instance');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
};
