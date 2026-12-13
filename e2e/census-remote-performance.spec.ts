import { applyNetworkProfile, networkProfile } from './fixtures/censusNetworkProfile';
import { expect, test, type Page } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { buildCanonicalE2ERecord } from './fixtures/auth';
import type { CensusPerfSnapshot } from '../src/shared/runtime/censusPerfModel';
import { resolveCurrentClinicalDay } from '../src/utils/clinicalDayUtils';

type AuditWindow = Window & { __HHR_CENSUS_PERF__?: CensusPerfSnapshot };

// Observational complement to census-startup.measurement.ts. This uses an actual
// Firebase Auth session and a server-confirmed Firestore emulator document.
// Development/Vite timings must not be compared with the production synthetic gate.
const date = '2026-02-20';
const uid = `hhrn_${randomUUID()}`;
const email = `${uid}@accounts.hhr.invalid`;
const password = randomBytes(18).toString('base64url');
const patientName = 'SYNTHETIC REMOTE CENSUS';
const todayPatientName = 'SYNTHETIC CURRENT CENSUS';
const projectId = 'demo-hhr-e2e';
const firebaseConfig = {
  apiKey: 'fake',
  authDomain: 'demo-hhr.firebaseapp.com',
  projectId,
  appId: '1:1234567890:web:abcdef123456',
};

const waitForConfirmedCensus = async (page: Page, expectedName: string) => {
  const input = page.locator(
    '[data-testid="patient-row"][data-bed-id="R1"] input[name="patientName"]'
  );
  await expect(input).toHaveValue(expectedName, { timeout: 30_000 });
  await page.waitForFunction(() => {
    const audit = (window as AuditWindow).__HHR_CENSUS_PERF__;
    const events = audit?.visits.at(-1)?.events;
    return (
      Number.isFinite(events?.remote_confirmed) && Number.isFinite(events?.table_paint_opportunity)
    );
  });
};

const fillSignIn = async (page: Page) => {
  await page.getByLabel('Usuario', { exact: true }).fill('111111111');
  await page.getByLabel('Contraseña', { exact: true }).fill(password);
  return page.getByRole('button', { name: 'Ingresar', exact: true });
};

const signOutToLogin = async (page: Page) => {
  await page.getByTestId('authenticated-user-menu-button').click();
  await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId('census-table')).not.toBeAttached();
};

test('measures authenticated census readiness after a real emulator read', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('Both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST are required');
  }
  for (const host of [
    process.env.FIRESTORE_EMULATOR_HOST,
    process.env.FIREBASE_AUTH_EMULATOR_HOST,
  ]) {
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) {
      throw new Error('Performance test requires loopback-only emulator endpoints');
    }
  }

  const app =
    getApps().find(existing => existing.name === 'census-remote-performance') ??
    initializeApp({ projectId }, 'census-remote-performance');
  const auth = getAuth(app);
  const db = getFirestore(app);
  const today = resolveCurrentClinicalDay();
  const record = buildCanonicalE2ERecord(date);
  const beds = record.beds as Record<string, Record<string, unknown>>;
  beds.R1 = {
    ...beds.R1,
    patientName,
    pathology: 'SYNTHETIC',
    status: 'Estable',
    age: '40',
  };

  const user = await auth.createUser({
    uid,
    email,
    password,
    emailVerified: true,
  });
  const accessRef = db.collection('hhr_account_access').doc(user.uid);
  const collection = db.collection('hospitals').doc('hanga_roa').collection('dailyRecords');
  const recordRef = collection.doc(date);
  const todayRecordRef = collection.doc(today);
  const todayRecord = buildCanonicalE2ERecord(today, {
    beds: { ...beds, R1: { ...beds.R1, patientName: todayPatientName } },
  });
  try {
    // Password sessions require managed authority, not a legacy email-role grant.
    await auth.setCustomUserClaims(user.uid, { hhrAccountVersion: 1 });
    await Promise.all([
      accessRef.set({ status: 'active', role: 'nurse_hospital', version: 1 }),
      recordRef.set(record),
      todayRecordRef.set(todayRecord),
    ]);

    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const isSignIn =
        url.pathname.endsWith('/signInWithRut') || url.pathname.endsWith('/signInWithRutSantiago');
      if (
        isSignIn ||
        url.pathname.endsWith('/checkUserRoleSantiago') ||
        url.pathname.endsWith('/checkUserRole')
      ) {
        const requestedHeaders = route.request().headers()['access-control-request-headers'];
        if (route.request().method() === 'OPTIONS') {
          return route.fulfill({
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-headers': requestedHeaders || 'authorization, content-type',
              'access-control-allow-methods': 'POST, OPTIONS',
            },
          });
        }
        if (route.request().method() !== 'POST') {
          throw new Error('Unexpected account callable method');
        }
        return route.fulfill({
          json: {
            result: {
              role: 'nurse_hospital',
              ...(isSignIn ? { credentialEmail: email, uid } : {}),
            },
          },
          headers: {
            'access-control-allow-origin': '*',
          },
        });
      }
      if (['127.0.0.1', 'localhost'].includes(url.hostname)) return route.continue();
      return route.abort('blockedbyclient');
    });

    await page.addInitScript(config => {
      localStorage.setItem('hhr_perf_audit', '1');
      localStorage.setItem('hhr_firebase_config', JSON.stringify(config));
    }, firebaseConfig);
    await page.goto(`/?date=${date}`);
    // Focusing the form starts preloading. Include that work in the network profile.
    await page.getByLabel('Usuario', { exact: true }).waitFor();
    const profile = await applyNetworkProfile(page);
    const submit = await fillSignIn(page);
    await submit.evaluate(button => {
      button.addEventListener('click', () => performance.mark('rut-submit'), { once: true });
    });
    await submit.click();
    await waitForConfirmedCensus(page, patientName);
    const result = await page.evaluate(networkProfile => {
      const audit = (window as AuditWindow).__HHR_CENSUS_PERF__;
      const visit = audit?.visits.find(item => Number.isFinite(item.events.remote_confirmed));
      const submittedAt = performance.getEntriesByName('rut-submit', 'mark')[0]?.startTime;
      const subscriptionAt = visit?.events.subscription_start;
      const remoteConfirmedAt = visit?.events.remote_confirmed;
      const tablePaintAt = visit?.events.table_paint_opportunity;
      if (
        !audit ||
        submittedAt === undefined ||
        subscriptionAt === undefined ||
        remoteConfirmedAt === undefined ||
        tablePaintAt === undefined
      ) {
        throw new Error('No server-confirmed census in the original sign-in navigation');
      }
      return {
        fixture: 'firebase-auth-and-firestore-emulator',
        build: 'vite-development',
        networkProfile,
        authMeasured: 'managed-rut-sign-in',
        authorization: 'managed-firestore-rules-with-stubbed-account-callables',
        remoteMeasured: true,
        submitToAuthorizedMs: audit.navigationEvents['auth:ready'] - submittedAt,
        subscriptionToRemoteConfirmedMs: remoteConfirmedAt - subscriptionAt,
        submitToRemoteConfirmedMs: remoteConfirmedAt - submittedAt,
        submitToTablePaintMs: tablePaintAt - submittedAt,
        authorizedToRemoteConfirmedMs: remoteConfirmedAt - audit.navigationEvents['auth:ready'],
      };
    }, networkProfile);
    await profile?.detach();
    expect(result.submitToRemoteConfirmedMs).toBeGreaterThanOrEqual(result.submitToAuthorizedMs);
    expect(result.submitToTablePaintMs).toBeGreaterThanOrEqual(result.submitToAuthorizedMs);
    expect(result.subscriptionToRemoteConfirmedMs).toBeGreaterThanOrEqual(0);
    expect(result.submitToAuthorizedMs).toBeGreaterThanOrEqual(0);
    await testInfo.attach('census-remote-performance.json', {
      body: JSON.stringify(result, null, 2),
      contentType: 'application/json',
    });

    await page.reload();
    await waitForConfirmedCensus(page, patientName);
    const timeOrigin = await page.evaluate(() => performance.timeOrigin);

    await signOutToLogin(page);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);

    // Sign-out clears diagnostic consent too. Opt back in for the second synthetic session.
    await page.evaluate(() => localStorage.setItem('hhr_perf_audit', '1'));
    // The next session on the same workstation opens the hospital's current day.
    await (await fillSignIn(page)).click();
    await waitForConfirmedCensus(page, todayPatientName);
    await expect(page).toHaveURL(new RegExp(`\\bdate=${today}$`));

    await signOutToLogin(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    await expect(page.getByTestId('census-table')).not.toBeAttached();
  } finally {
    await Promise.all([
      recordRef.delete(),
      todayRecordRef.delete(),
      accessRef.delete(),
      auth.deleteUser(user.uid),
    ]);
  }
});
