import { expect, test } from '@playwright/test';
import {
  PREVIEW_BOOTSTRAP_DATE,
  expectSeededPatientVisible,
  seedPersistedSessionAndRecord,
} from './fixtures/previewBootstrap';

for (const pending of [false, true]) {
  test(`offline logout after reload with ${pending ? 'a pending handoff' : 'an empty queue'}`, async ({
    page,
    context,
  }) => {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/, route => route.abort());
    await seedPersistedSessionAndRecord(page);
    await page.addInitScript(() => localStorage.setItem('hhr_e2e_force_local_only_sync', 'true'));
    await page.goto('/census?date=' + PREVIEW_BOOTSTRAP_DATE);
    await expectSeededPatientVisible(page);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectSeededPatientVisible(page);
    await page.getByRole('button', { name: /Entrega Turno Enfermer/i }).click();
    await expect(page.getByText('Observaciones', { exact: true }).first()).toBeVisible();

    // The preview fixture bypasses the actual outbox. Exercise the real session cleanup on disk.
    const inspect = (seed = false) =>
      page.evaluate(
        async ({ date, pending, seed }) => {
          const read = <T>(request: IDBRequest<T>) =>
            new Promise<T>((resolve, reject) => {
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
          const db = await read(indexedDB.open('HangaRoaDB'));
          try {
            const tx = db.transaction(
              ['dailyRecords', 'syncQueue'],
              seed ? 'readwrite' : 'readonly'
            );
            const days = tx.objectStore('dailyRecords');
            const queue = tx.objectStore('syncQueue');
            if (seed) {
              const payload = { date, beds: { R1: { handoffNote: 'Nota sintética' } } };
              await read(days.put(payload));
              if (pending) {
                const { uid } = JSON.parse(localStorage.getItem('hhr_e2e_bootstrap_user') || '{}');
                if (!uid) throw new Error('Missing preview user');
                await read(
                  queue.add({
                    type: 'UPDATE_DAILY_RECORD',
                    ownerKey: 'user:' + uid,
                    opId: 'preview-handoff',
                    key: 'daily:' + date,
                    payload,
                    status: 'PENDING',
                    syncContract: { changedPaths: ['beds.R1.handoffNote'] },
                    timestamp: Date.now(),
                    retryCount: 0,
                  })
                );
              }
            }
            return {
              days: await read(days.count()),
              queue: (await read(queue.getAll())).map(task => task.status),
              cleanupPending: localStorage.getItem('hhr_session_cleanup_pending_v1') === '1',
            };
          } finally {
            db.close();
          }
        },
        { date: PREVIEW_BOOTSTRAP_DATE, pending, seed }
      );
    expect(await inspect(true)).toMatchObject({ days: 1, queue: pending ? ['PENDING'] : [] });
    await page.getByTestId('authenticated-user-menu-button').click();
    await page.getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    if (pending) await page.getByRole('button', { name: /Salir igual/ }).click();
    await expect(page.getByRole('button', { name: 'Ingresar', exact: true })).toBeEnabled();
    await expect
      .poll(() => inspect())
      .toEqual({
        days: 0,
        queue: pending ? ['FAILED'] : [],
        cleanupPending: false,
      });
  });
}
