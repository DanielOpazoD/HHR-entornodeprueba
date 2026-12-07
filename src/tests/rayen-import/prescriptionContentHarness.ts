import { resolveExtensionPath } from './extensionSourcePath';
import { readFileSync } from 'node:fs';
import { vi } from 'vitest';

import '~/eloisa-extension/message-contract.js';
import '~/eloisa-extension/hhr-ui.js';
import '~/eloisa-extension/hhr-center-styles.js';
import '~/eloisa-extension/hhr-center-shell-runtime.js';
import '~/eloisa-extension/hhr-document-preview-runtime.js';
import '~/eloisa-extension/hhr-prescription-center.js';
import '~/eloisa-extension/hhr-hospitalized-documents-center.js';
import '~/eloisa-extension/hhr-lab-request-patient.js';
import '~/eloisa-extension/hhr-lab-center.js';
import '~/eloisa-extension/hhr-clinical-write-client-runtime.js';
import '~/eloisa-extension/hhr-discharge-actions-runtime.js';
import '~/eloisa-extension/hhr-medication-actions-runtime.js';
import '~/eloisa-extension/hhr-connection-repair-controls.js';
import '~/eloisa-extension/hhr-connection-action-model.js';
import '~/eloisa-extension/hhr-connection-presentation.js';
import '~/eloisa-extension/hhr-connection-center-runtime.js';
import '~/eloisa-extension/prescription-print.js';
import '~/eloisa-extension/health-push-ordering-runtime.js';
import '~/eloisa-extension/hhr-prescription-content-runtime.js';
import '~/eloisa-extension/hhr-prescription-ui-lifecycle.js';

export const contentSource = readFileSync(
  resolveExtensionPath('content-prescription-print.js'),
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
