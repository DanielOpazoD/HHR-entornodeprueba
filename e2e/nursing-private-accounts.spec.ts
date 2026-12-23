import { test, expect } from '@playwright/test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createAuthHelpers } = require('../functions/lib/auth/authHelpersFactory.js');
const { createAuthFunctions } = require('../functions/lib/auth/authFunctionsFactory.js');
const { createAccountFunctions } = require('../functions/lib/accounts/accountFunctions.js');

test('initial RUT access, password visibility, mandatory setup and email recovery preserve account boundaries', async ({
  page,
}) => {
  for (const key of ['FIREBASE_AUTH_EMULATOR_HOST', 'FIRESTORE_EMULATOR_HOST']) {
    expect(process.env[key]).toMatch(/^(127\.0\.0\.1|localhost):\d+$/);
  }
  const app = initializeApp({ projectId: 'demo-hhr-nursing-accounts' }, 'nursing-browser');
  const auth = getAuth(app);
  const firestore = getFirestore(app);
  try {
    await page.clock.install();
    let adminContext: { uid: string; token: DecodedIdToken } | undefined;
    let createdNurseUid = '';
    let recoveryCode = '';
    const revokedUids = new Set<string>();
    let successfulRoleChecks = 0;
    let holdRoleCheck = false;
    let pendingRoleChecks = 0;
    let releaseRoleCheck: () => void = () => {};
    const roleGate = new Promise<void>(resolve => {
      releaseRoleCheck = resolve;
    });
    const sendMail = async ({ email, code }: { email: string; code: string }) => {
      expect(email).toBe('nurse@example.invalid');
      recoveryCode = code;
    };
    const helpers = createAuthHelpers({ auth, firestore });
    const api = {
      ...createAuthFunctions({ auth, helpers }),
      ...createAccountFunctions({ auth, firestore, helpers, sendMail }),
    };
    // Firebase Auth Emulator's securetoken endpoint never enforces revokeRefreshTokens
    // (validSince), so a revoked-but-active account could otherwise refresh a v+1 token
    // during a permission-storm probe. Mirror production TOKEN_EXPIRED for revoked UIDs.
    await page.route(/\/securetoken\.googleapis\.com\/v1\/token/, async route => {
      if (route.request().method() === 'OPTIONS') {
        await route.continue();
        return;
      }
      const rawBody = route.request().postData() || '';
      let refreshToken = '';
      try {
        const json = JSON.parse(rawBody) as { refreshToken?: string; refresh_token?: string };
        refreshToken = json.refreshToken || json.refresh_token || '';
      } catch {
        const params = new URLSearchParams(rawBody);
        refreshToken = params.get('refresh_token') || params.get('refreshToken') || '';
      }
      let localId = '';
      if (refreshToken) {
        try {
          const decoded = JSON.parse(Buffer.from(refreshToken, 'base64').toString('utf8')) as {
            localId?: string;
          };
          localId = decoded.localId || '';
        } catch {
          localId = '';
        }
      }
      if (localId && revokedUids.has(localId)) {
        await route.fulfill({
          status: 400,
          headers: {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
          },
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 400,
              message: 'TOKEN_EXPIRED',
              status: 'INVALID_ARGUMENT',
            },
          }),
        });
        return;
      }
      await route.continue();
    });
    // Real production handlers and real emulator identity verification. This is an in-process
    // callable transport, not a deployed Functions/CORS or real Google OAuth claim.
    await page.route(/https:\/\/[^/]+\.cloudfunctions\.net\/[^/?]+/, async route => {
      const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      };
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers });
        return;
      }
      const name = new URL(route.request().url()).pathname.slice(1);
      try {
        if (name === 'deliverNursingPasswordRecoverySantiago' || !api[name]?.run)
          throw new Error('Not available in this account scenario');
        const bearer = route
          .request()
          .headers()
          .authorization?.replace(/^Bearer /, '');
        const decoded = bearer ? await auth.verifyIdToken(bearer, true) : null;
        if (decoded?.email === 'daniel.opazo@hospitalhangaroa.cl') {
          if (!adminContext) {
            // This browser scenario must also run without another suite seeding its policy.
            await firestore.doc('config/individualAccounts').set(
              {
                enabled: true,
                protectedGoogle: { [decoded.email]: decoded.uid },
              },
              { merge: true }
            );
          }
          adminContext = { uid: decoded.uid, token: decoded };
        }
        const isCheckUserRole = name === 'checkUserRoleSantiago';
        if (isCheckUserRole && holdRoleCheck) {
          pendingRoleChecks += 1;
          await roleGate;
        }
        const callData = route.request().postDataJSON()?.data;
        const callContext = {
          auth: decoded ? { uid: decoded.uid, token: decoded } : undefined,
          rawRequest: { ip: '127.0.0.1' },
        };
        const result =
          api[name].__endpoint?.platform === 'gcfv2'
            ? await api[name].run({ data: callData, ...callContext })
            : await api[name].run(callData, callContext);
        if (name === 'createNursingAccountSantiago') {
          createdNurseUid = result.uid;
          expect(result).not.toHaveProperty('initialPassword');
        }
        await route.fulfill({
          headers,
          contentType: 'application/json',
          body: JSON.stringify({ result }),
        });
        if (isCheckUserRole && result.role === 'nurse_hospital') successfulRoleChecks += 1;
        if (name === 'requestNursingPasswordRecoverySantiago') {
          // Explicit simulation of the Firestore Gen 2 onDocumentCreated delivery, after the public response.
          await api.deliverNursingPasswordRecoverySantiago.run({
            params: { challengeId: result.challengeId },
          });
        }
      } catch {
        await route.fulfill({
          status: 403,
          headers,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { status: 'PERMISSION_DENIED', message: 'No se pudo validar el acceso.' },
          }),
        });
      }
    });
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const googleToken = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: 'synthetic-admin', email: 'daniel.opazo@hospitalhangaroa.cl', email_verified: true, iss: 'https://accounts.google.com', aud: 'synthetic-client', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    const openAdmin = async () => {
      await page.goto('/');
      await expect(page.getByTestId('login-google-button')).toBeVisible();
      await page.evaluate(async idToken => {
        const path = '/src/services/auth/authGoogleFlow.ts';
        const { signInWithGoogle } = await import(path);
        await signInWithGoogle({ googleCredential: { idToken, isCurrent: () => true } });
      }, googleToken);
      await expect(page.getByTestId('authenticated-user-menu-button')).toBeVisible();
      await page.goto('/role-management');
      await expect(page.getByRole('heading', { name: 'Usuarios del equipo' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Nuevo usuario' })).toBeEnabled();
    };
    await openAdmin();
    await page.getByRole('button', { name: 'Nuevo usuario' }).click();
    await page.getByLabel('Nombre completo', { exact: true }).fill('Enfermera Navegador Sintética');
    await page.getByLabel('RUT con dígito verificador', { exact: true }).fill('222222222');
    await page
      .getByLabel('Observación de verificación (opcional)')
      .fill('Padrón sintético de prueba');
    await page.getByRole('checkbox', { name: /Confirmé la identidad/ }).check();
    await page.getByRole('button', { name: 'Crear usuario', exact: true }).click();
    await expect(page.getByText(/Cuenta creada\. Usuario: 222222222/)).toBeVisible();
    await expect(page.getByText(/Clave inicial: RUT sin dígito verificador/)).toBeVisible();
    await page.getByRole('searchbox', { name: 'Buscar funcionario' }).fill('22.222.222-2');
    const row = page.getByRole('row').filter({ hasText: 'Enfermera Navegador Sintética' });
    await expect(row.getByText('Primer ingreso pendiente')).toBeVisible();
    await expect(row.getByRole('button', { name: 'Aprobar' })).toHaveCount(0);
    await page.getByRole('button', { name: /^Pendientes/ }).click();
    await expect(row.getByRole('button', { name: 'Reiniciar primer ingreso' })).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar', exact: true }).click();

    await page.getByTestId('authenticated-user-menu-button').click();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByTestId('login-google-button')).toBeVisible();
    await page.getByLabel('Usuario', { exact: true }).fill('222222222');
    await page.getByLabel('Contraseña', { exact: true }).fill('22222222');
    await page.getByRole('button', { name: 'Mostrar contraseña' }).click();
    await expect(page.getByLabel('Contraseña', { exact: true })).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Ocultar contraseña' }).click();
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(page.getByText('Primer ingreso: cambia tu clave')).toBeVisible();
    await expect(page.getByTestId('authenticated-user-menu-button')).not.toBeVisible();
    await page.getByLabel('Correo de recuperación').fill('nurse@example.invalid');
    await page.getByLabel('Elige tu clave personal').fill('Private browser phrase 854!');
    await page.getByLabel('Repite tu nueva clave').fill('Private browser phrase 854!');
    await page.getByRole('button', { name: 'Guardar y solicitar aprobación' }).click();
    await expect(page.getByText('Registro guardado. Pendiente de aprobación.')).toBeVisible();
    await expect(page.getByTestId('authenticated-user-menu-button')).toHaveCount(0);
    expect((await auth.getUser(createdNurseUid)).disabled).toBe(true);
    await openAdmin();
    await page.getByRole('button', { name: /^Por aprobar/ }).click();
    await expect(row.getByText('nurse@example.invalid')).toBeVisible();
    const table = page.getByRole('region', { name: 'Lista de funcionarios' });
    const approve = row.getByRole('button', { name: 'Aprobar', exact: true });
    await expect(approve).toBeEnabled();
    const desktop = page.viewportSize()!;
    for (const width of [desktop.width, 800, 390, 320]) {
      await page.setViewportSize({ width, height: desktop.height });
      await expect(row.getByText('22222222-2')).toBeVisible();
      expect(
        await approve.evaluate(
          button =>
            button.scrollHeight <= button.clientHeight + 1 &&
            button.scrollWidth <= button.clientWidth + 1
        )
      ).toBe(true);
      await expect(row.getByRole('button', { name: 'Eliminar', exact: true })).toBeVisible();
      expect(await table.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true
      );
    }
    await page.setViewportSize(desktop);
    await approve.click();
    await page.getByRole('button', { name: 'Aprobar cuenta', exact: true }).click();
    await expect(page.getByText(/Cuenta aprobada. Ya puede ingresar/)).toBeVisible();
    await page.getByTestId('authenticated-user-menu-button').click();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByTestId('login-google-button')).toBeVisible();
    await page.getByLabel('Usuario', { exact: true }).fill('222222222');
    await page.getByLabel('Contraseña', { exact: true }).fill('Private browser phrase 854!');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();

    const menu = page.getByTestId('authenticated-user-menu-button');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('title', 'Enfermera Navegador Sintética');
    await menu.click();
    await page.getByRole('button', { name: 'Mi cuenta', exact: true }).click();
    await page.getByRole('tab', { name: 'Clave', exact: true }).click();
    await page.getByLabel('Clave actual').fill('Private browser phrase 854!');
    await page.getByLabel('Nueva clave', { exact: true }).fill('Changed browser phrase 629!');
    await page.getByLabel('Repite la nueva clave').fill('Changed browser phrase 629!');
    await page.getByRole('button', { name: 'Cambiar clave', exact: true }).click();
    await expect(page.getByText(/Clave cambiada/)).toBeVisible();
    await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
    await menu.click();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByTestId('login-google-button')).toBeVisible();
    await page.getByLabel('Usuario', { exact: true }).fill('222222222');
    const checksBeforeRutSignIn = successfulRoleChecks;
    await page.getByLabel('Contraseña', { exact: true }).fill('Changed browser phrase 629!');
    await page.getByRole('button', { name: 'Ingresar', exact: true }).click();
    await expect(menu).toBeVisible();
    await page.clock.runFor(100);
    expect(successfulRoleChecks).toBe(checksBeforeRutSignIn);
    expect(
      await page.evaluate(() =>
        JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } })
      )
    ).not.toContain('browser phrase');

    await menu.click();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await expect(page.getByTestId('login-google-button')).toBeVisible();
    await page.getByRole('button', { name: 'Olvidé mi contraseña' }).click();
    await page.getByLabel('Usuario', { exact: true }).fill('222222222');
    await page.getByRole('button', { name: 'Enviar código de recuperación' }).click();
    await expect(page.getByLabel('Código de recuperación')).toBeVisible();
    await expect.poll(() => recoveryCode).toMatch(/^\d{8}$/);
    await page.getByLabel('Código de recuperación').fill(recoveryCode);
    await page.getByLabel('Elige tu clave personal').fill('Recuperada1');
    await page.getByLabel('Repite tu nueva clave').fill('Recuperada1');
    await page.getByRole('button', { name: 'Establecer clave e ingresar' }).click();
    await expect(menu).toBeVisible();
    const checksBeforeReload = successfulRoleChecks;
    holdRoleCheck = true;
    await page.reload();
    // The actual shell must be usable while the restored account's server check is held.
    await expect(menu).toBeVisible();
    await expect.poll(() => pendingRoleChecks).toBe(1);
    expect(successfulRoleChecks).toBe(checksBeforeReload);
    holdRoleCheck = false;
    releaseRoleCheck();
    // Bootstrap and the initial monitor share one authorization; polling stays fresh below.
    await expect.poll(() => successfulRoleChecks).toBe(checksBeforeReload + 1);
    await page.clock.runFor(100);
    expect(successfulRoleChecks).toBe(checksBeforeReload + 1);

    // A live revocation must use canonical logout: hide the clinical session,
    // clear private caches, and preserve pending work under its original owner.
    expect(createdNurseUid).toMatch(/^hhrn_/);
    const nurse = await auth.getUser(createdNurseUid);
    expect(nurse.displayName).toBe('Enfermera Navegador Sintética');
    const pendingId = await page.evaluate(async uid => {
      const storagePath = '/src/services/storage/indexeddb/indexedDbCore.ts';
      const cachePath = '/src/config/queryClient.ts';
      const { hospitalDB } = await import(storagePath);
      const { queryClient } = await import(cachePath);
      const authPath = '/src/services/firebase-runtime/authRuntime.ts';
      const { defaultAuthRuntime } = await import(authPath);
      if (defaultAuthRuntime.getCurrentUser()?.uid !== uid)
        throw new Error('Unexpected synthetic session owner');
      queryClient.setQueryData(['synthetic-private-session'], { owner: uid });
      return hospitalDB.syncQueue.add({
        type: 'UPDATE_DAILY_RECORD',
        payload: { date: '2026-01-01', synthetic: 'preserved pending work' },
        timestamp: Date.now(),
        retryCount: 0,
        status: 'FAILED',
        opId: 'synthetic-revocation-test',
        ownerKey: `user:${uid}`,
        syncContract: {
          changedPaths: ['nursesDayShift'],
          expectedVersion: 'synthetic-original-version',
        },
      });
    }, nurse.uid);
    expect(adminContext).toBeDefined();
    revokedUids.add(nurse.uid);
    await api.manageNursingAccountSantiago.run({
      data: { uid: nurse.uid, action: 'revoke' },
      auth: adminContext,
    });
    // Steady-state nursing session revocation polling runs every 180 s (U2).
    await page.clock.fastForward(181_000);
    await expect(
      page.getByRole('button', { name: 'Ingresar con Google', exact: true })
    ).toBeVisible();
    const afterRevocation = await page.evaluate(async id => {
      const storagePath = '/src/services/storage/indexeddb/indexedDbCore.ts';
      const cachePath = '/src/config/queryClient.ts';
      const { hospitalDB } = await import(storagePath);
      const { queryClient } = await import(cachePath);
      return {
        task: await hospitalDB.syncQueue.get(id),
        privateCache: queryClient.getQueryData(['synthetic-private-session']) ?? null,
      };
    }, pendingId);
    expect(afterRevocation.privateCache).toBeNull();
    expect(afterRevocation.task).toMatchObject({
      ownerKey: `user:${nurse.uid}`,
      status: 'FAILED',
      payload: { date: '2026-01-01', synthetic: 'preserved pending work' },
      syncContract: {
        changedPaths: ['nursesDayShift'],
        expectedVersion: 'synthetic-original-version',
      },
    });
  } finally {
    await firestore.terminate();
    await deleteApp(app);
  }
});
