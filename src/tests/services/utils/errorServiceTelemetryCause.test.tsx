// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { ErrorBoundary } from 'react-error-boundary';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';
import * as indexedDbErrorLogService from '@/services/storage/indexeddb/indexedDbErrorLogService';
import * as operationalTelemetryExternalAdapter from '@/services/observability/operationalTelemetryExternalAdapter';
import { reportCaughtRenderError } from '@/services/observability/renderCrashReporter';
import {
  buildOperationalTelemetryAlert,
  shouldAlertOperationalTelemetry,
} from '@/shared/observability/operationalTelemetryIngestPolicy';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { errorService } from '@/services/utils/errorService';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

const PATIENT_TEXT = 'Paciente Juan Pérez 12.345.678-5';

let dispatchExternalSpy: ReturnType<typeof vi.spyOn>;

const mailForLastError = async () => {
  await vi.waitFor(() => expect(dispatchExternalSpy).toHaveBeenCalled());
  const sent = dispatchExternalSpy.mock.calls.at(-1)![0];
  const event = sanitizeOperationalTelemetryEvent(sent);
  expect(shouldAlertOperationalTelemetry(event)).toBe(true);
  return buildOperationalTelemetryAlert(event, 'HHR').body;
};

const rejectUnhandled = (reason: unknown) => {
  const event = new Event('unhandledrejection');
  Object.defineProperty(event, 'reason', { value: reason });
  window.dispatchEvent(event);
};

describe('an error-service alert says what failed without the message', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(indexedDbErrorLogService, 'saveErrorLog').mockResolvedValue(undefined);
    dispatchExternalSpy = vi
      .spyOn(operationalTelemetryExternalAdapter, 'dispatchOperationalTelemetryExternally')
      .mockResolvedValue(true);
    // Touch the singleton so its window handlers are installed.
    expect(errorService).toBeDefined();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names an unhandled Firestore rejection by source and class', async () => {
    rejectUnhandled(
      Object.assign(new Error(`Missing or insufficient permissions. ${PATIENT_TEXT}`), {
        name: 'FirebaseError',
      })
    );

    const body = await mailForLastError();
    expect(body).toContain('- auth_issue');
    expect(body).toContain('- errorSource: unhandled_rejection');
    expect(body).toContain('- errorName: FirebaseError');
    expect(body).not.toContain('Juan');
  });

  it('keeps the Firebase code of a logged Firebase failure', async () => {
    errorService.logError({
      message: 'Firebase saveRecord failed: permission-denied',
      severity: 'high',
      error: { code: 'permission-denied' },
      context: { operation: 'saveRecord', firebaseCode: 'permission-denied' },
    });

    const body = await mailForLastError();
    expect(body).toContain('- errorSource: logged');
    expect(body).toContain('- errorCode: permission-denied');
  });

  it('names an uncaught error', async () => {
    window.dispatchEvent(
      // Chrome prefixes the class to the message of an uncaught error.
      new ErrorEvent('error', {
        message: `Uncaught TypeError: ${PATIENT_TEXT}`,
        error: new TypeError(PATIENT_TEXT),
      })
    );

    const body = await mailForLastError();
    expect(body).toContain('- errorSource: uncaught_error');
    expect(body).toContain('- errorName: TypeError');
    expect(body).not.toContain('Juan');
  });

  it('names a screen that broke while rendering in GlobalErrorBoundary without duplicating alerts', async () => {
    const Broken = (): never => {
      throw new RangeError(PATIENT_TEXT);
    };
    const consoleSpies = suppressConsole(['error']);
    try {
      render(
        <GlobalErrorBoundary>
          <Broken />
        </GlobalErrorBoundary>,
        { onCaughtError: reportCaughtRenderError }
      );
    } finally {
      restoreConsole(consoleSpies);
    }

    const body = await mailForLastError();
    expect(dispatchExternalSpy).toHaveBeenCalledTimes(1);
    expect(body).toContain('- errorSource: render_crash');
    expect(body).toContain('- errorName: RangeError');
    expect(body).not.toContain('Juan');
  });

  it('reports crashes caught by SectionErrorBoundary and react-error-boundary via onCaughtError', async () => {
    const BrokenSection = (): never => {
      throw new TypeError(PATIENT_TEXT);
    };
    const BrokenPanel = (): never => {
      throw new ReferenceError(PATIENT_TEXT);
    };
    const consoleSpies = suppressConsole(['error']);
    try {
      render(
        <GlobalErrorBoundary>
          <SectionErrorBoundary sectionName="Censo">
            <BrokenSection />
          </SectionErrorBoundary>
        </GlobalErrorBoundary>,
        { onCaughtError: reportCaughtRenderError }
      );
    } finally {
      restoreConsole(consoleSpies);
    }

    const sectionBody = await mailForLastError();
    expect(dispatchExternalSpy).toHaveBeenCalledTimes(1);
    expect(sectionBody).toContain('- errorSource: render_crash');
    expect(sectionBody).toContain('- errorName: TypeError');
    expect(sectionBody).not.toContain('Juan');

    vi.clearAllMocks();
    const panelConsoleSpies = suppressConsole(['error']);
    try {
      render(
        <ErrorBoundary fallback={<div>fallback</div>}>
          <BrokenPanel />
        </ErrorBoundary>,
        { onCaughtError: reportCaughtRenderError }
      );
    } finally {
      restoreConsole(panelConsoleSpies);
    }

    const panelBody = await mailForLastError();
    expect(dispatchExternalSpy).toHaveBeenCalledTimes(1);
    expect(panelBody).toContain('- errorSource: render_crash');
    expect(panelBody).toContain('- errorName: ReferenceError');
    expect(panelBody).not.toContain('Juan');
  });

  it('ignores ChunkLoadError caught by an error boundary so stale deploys do not trigger alerts', async () => {
    const BrokenChunk = (): never => {
      const error = new Error('Failed to fetch dynamically imported module');
      error.name = 'ChunkLoadError';
      throw error;
    };
    const logErrorSpy = vi.spyOn(errorService, 'logError');
    const consoleSpies = suppressConsole(['error']);
    try {
      render(
        <SectionErrorBoundary sectionName="Ruta">
          <BrokenChunk />
        </SectionErrorBoundary>,
        { onCaughtError: reportCaughtRenderError }
      );
      await new Promise(resolve => setTimeout(resolve, 0));
    } finally {
      restoreConsole(consoleSpies);
    }

    expect(logErrorSpy).not.toHaveBeenCalled();
    expect(dispatchExternalSpy).not.toHaveBeenCalled();
    logErrorSpy.mockRestore();
  });

  it('reports an unknown error class without echoing its name', async () => {
    rejectUnhandled(Object.assign(new Error('x'), { name: 'JuanPerezError' }));

    const body = await mailForLastError();
    expect(body).toContain('- errorName: other_error');
    expect(body).not.toContain('Juan');
  });

  it('ignores browser-extension errors, opaque Script error., stale ChunkLoadError, and benign session aborts', async () => {
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Uncaught TypeError: extension crash',
        filename: 'chrome-extension://abcdef/content.js',
        error: new TypeError('extension crash'),
      })
    );
    window.dispatchEvent(
      new ErrorEvent('error', {
        message: 'Script error.',
      })
    );
    rejectUnhandled(
      Object.assign(new Error('Failed to fetch dynamically imported module'), {
        name: 'ChunkLoadError',
      })
    );
    rejectUnhandled(
      Object.assign(new Error('La sesión o la observación cambió durante la admisión.'), {
        name: 'IndexedDbAdmissionSupersededError',
      })
    );
    rejectUnhandled(
      Object.assign(new Error('La sesión cambió durante la lectura de pendientes.'), {
        name: 'SyncSessionChangedError',
      })
    );

    await new Promise(resolve => setTimeout(resolve, 10));
    expect(dispatchExternalSpy).not.toHaveBeenCalled();
  });
});
