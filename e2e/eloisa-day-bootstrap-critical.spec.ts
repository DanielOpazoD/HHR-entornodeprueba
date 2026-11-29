import { expect, test, type Page } from '@playwright/test';
import { resolveCurrentClinicalDay } from '../src/utils/clinicalDayAdmissionUtils';
import { getPreviousDay } from '../src/utils/clinicalDayScheduleUtils';
import {
  bootstrapSeededRecord,
  buildCanonicalE2ERecord,
  ensureAuthenticated,
} from './fixtures/auth';

/**
 * Sin conexión ni copia local, el censo muestra el aviso de lectura y mantiene bloqueada
 * la creación hasta confirmar ausencia remota. Se usa el reloj real de Rapa Nui con el
 * navegador en hora continental. La creación después de confirmar se cubre en
 * censusEloisaBootstrap.integration.test.tsx.
 */

const BOOTSTRAP_DAY = resolveCurrentClinicalDay();
const PREVIOUS_DAY = getPreviousDay(BOOTSTRAP_DAY);

const installFakeExtensionHealth = async (page: Page) => {
  await page.addInitScript(() => {
    window.addEventListener('message', event => {
      if (
        event.origin !== window.location.origin ||
        event.data?.type !== 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST'
      ) {
        return;
      }
      window.postMessage(
        {
          type: 'HHR_RAYEN_EXTENSION_HEALTH_RESULT',
          reqId: event.data.reqId,
          report: {
            version: '0.48.61',
            protocolVersion: 5,
            capabilities: ['sync-preflight-verification'],
            syncPreflight: event.data.verifySessions === true,
            checkedAt: new Date().toISOString(),
            fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
            gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
          },
        },
        window.location.origin
      );
    });
  });
};

const seedPreviousCensus = (page: Page) =>
  bootstrapSeededRecord(page, {
    role: 'admin',
    date: PREVIOUS_DAY,
    record: buildCanonicalE2ERecord(PREVIOUS_DAY),
    useRuntimeOverride: true,
    forceEditableRecord: true,
    forceLocalOnlySync: true,
  });

const expectUnverifiedCensus = async (page: Page, timeout = 10_000) => {
  const recovery = page.getByRole('main').getByRole('alert').filter({
    hasText: 'No se pudo comprobar si existe un censo para esta fecha.',
  });
  await expect(recovery).toBeVisible({ timeout });
  await expect(page.getByTestId('census-table')).toHaveCount(0);
  await expect(page.getByTestId('census-empty-moa')).toHaveCount(0);
  await expect(page.getByTestId('create-from-rayen-btn')).toHaveCount(0);
  return recovery;
};

test.describe('Crear desde Eloísa · estado remoto incierto', () => {
  test('blocks creation on retry and keeps the previous census available offline', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await seedPreviousCensus(page);
    await page.goto(`/censo?date=${BOOTSTRAP_DAY}`);
    await ensureAuthenticated(page);

    const recovery = await expectUnverifiedCensus(page);
    await recovery.getByRole('button', { name: 'Reintentar' }).click();
    await expect(recovery).toBeHidden();
    await expectUnverifiedCensus(page, 20_000);

    await page.goto(`/censo?date=${PREVIOUS_DAY}`);
    await expect(page.getByTestId('census-table')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('create-from-rayen-btn')).toHaveCount(0);
  });

  test('does not let extension readiness bypass the remote census check', async ({ page }) => {
    test.setTimeout(90_000);
    await installFakeExtensionHealth(page);
    await seedPreviousCensus(page);
    await page.goto(`/censo?date=${PREVIOUS_DAY}`);
    await ensureAuthenticated(page);
    await expect(page.getByTestId('rayen-connection-monitor-trigger')).toContainText('Conectada', {
      timeout: 15_000,
    });

    await page.getByRole('button', { name: 'Ir a hoy' }).click();
    await expectUnverifiedCensus(page);
  });
});
