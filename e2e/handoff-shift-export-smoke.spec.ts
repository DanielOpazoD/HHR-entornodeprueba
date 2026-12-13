import { expect, test, type Page } from '@playwright/test';

import {
  bootstrapSeededRecord,
  buildCanonicalE2ERecord,
  ensureAuthenticated,
} from './fixtures/auth';
import { installPreviewFirebaseRuntime } from './fixtures/previewFirebase';

const E2E_DATE = process.env.E2E_FIXED_DATE ?? '2026-02-20';

const buildHandoffExportRecord = (date: string) => {
  const canonical = buildCanonicalE2ERecord(date);
  const beds = canonical.beds as Record<string, Record<string, unknown>>;

  return buildCanonicalE2ERecord(date, {
    beds: {
      ...beds,
      R2: {
        ...beds.R2,
        patientName: 'SEGUNDO TEST',
        rut: '11.111.111-1',
        pathology: 'Prueba',
        status: 'Estable',
        age: '55',
        admissionDate: date,
        specialty: 'Medicina',
      },
      R1: {
        ...beds.R1,
        patientName: 'HANDOFF EXPORT',
        rut: '12.345.678-5',
        pathology: 'Neumonia en control',
        specialty: 'Medicina',
        status: 'Estable',
        age: '64',
        admissionDate: date,
        handoffObservations: 'Controlar saturometria y balance.',
      },
    },
    nursesDayShift: ['Enfermero/a Dia'],
    nursesNightShift: ['Enfermero/a Noche'],
    handoffNightReceives: ['Enfermero/a Receptor'],
  });
};

const openNursingHandoff = async (page: Page) => {
  await bootstrapSeededRecord(page, {
    role: 'admin',
    date: E2E_DATE,
    record: buildHandoffExportRecord(E2E_DATE),
    useRuntimeOverride: true,
    forceEditableRecord: true,
  });

  await page.goto(`/censo?date=${E2E_DATE}`);
  await ensureAuthenticated(page);
  await expect(page.getByTestId('census-table')).toBeVisible({ timeout: 20000 });

  await page.getByTestId('nav-tab-nursing-handoff').click();
  await expect(page).toHaveURL(/\/nursing-handoff/, { timeout: 20000 });
  await expect(page.getByTestId('handoff-shift-day-button')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('main')).toContainText('HANDOFF EXPORT');
};

test.describe('Handoff shift export smoke', () => {
  test('reflows long observations and preserves each shift after editing the night copy', async ({
    page,
  }) => {
    await installPreviewFirebaseRuntime(page);
    await page.route('https://**/*', route => route.abort());
    await page.setViewportSize({ width: 1488, height: 833 });
    await openNursingHandoff(page);

    const day = page.getByTestId('handoff-shift-day-button');
    const night = page.getByTestId('handoff-shift-night-button');
    const notes = page.getByRole('textbox', { name: 'Observaciones del paciente' }).first();
    const longNote = 'Nota de prueba para el cambio de turno. '.repeat(12).trim();
    await day.click();
    await notes.fill(longNote);
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect
      .poll(() => notes.evaluate(field => field.scrollHeight - field.clientHeight))
      .toBeLessThanOrEqual(1);

    await night.click();
    await expect(night).toHaveAttribute('aria-pressed', 'true');
    await expect(notes).toHaveValue(longNote);
    await notes.fill('Observación del turno nocturno.');
    await day.click();
    await expect(notes).toHaveValue(longNote);
    await night.click();
    await expect(notes).toHaveValue('Observación del turno nocturno.');
  });

  test('moves between observations without losing pending text or changing the caret on save', async ({
    page,
  }) => {
    await installPreviewFirebaseRuntime(page);
    await page.route('https://**/*', route => route.abort());
    await page.setViewportSize({ width: 1488, height: 833 });
    await openNursingHandoff(page);
    await page.getByTestId('handoff-shift-day-button').click();
    const notes = page.getByRole('textbox', { name: 'Observaciones del paciente' });
    const first = notes.first();
    const second = notes.nth(1);
    await first.fill('Primera línea');
    await first.press('Enter');
    await first.pressSequentially('Segunda');
    await first.press('Alt+ArrowDown');
    await expect(second).toBeFocused();
    await second.fill('Otra nota');
    await second.press('Alt+ArrowUp');
    await expect(first).toBeFocused();
    await expect(first).toHaveValue('Primera línea\nSegunda');
    await expect(second).toHaveValue('Otra nota');
    const start = 'Primera línea\n'.length;
    await first.evaluate(
      (field, index) => (field as HTMLTextAreaElement).setSelectionRange(index, index),
      start
    );
    await first.pressSequentially('A');
    await expect(first.locator('..').locator('div.print\\:block')).toHaveText(
      'Primera línea ASegunda'
    );
    await expect(first).toBeFocused();
    expect(await first.evaluate(field => (field as HTMLTextAreaElement).selectionStart)).toBe(
      start + 1
    );
  });

  test('prints and backs up the active nursing handoff PDF in one click', async ({ page }) => {
    const { storageBucket } = await installPreviewFirebaseRuntime(page);
    await page.route('https://**/*', route => route.abort());
    const uploads: string[] = [];
    await page.route('https://firebasestorage.googleapis.com/**', route => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fulfill({ status: 404, json: {} });
      const name = new URL(request.url()).searchParams.get('name');
      if (name && request.postDataBuffer()?.includes('%PDF-')) uploads.push(name);
      return route.fulfill({
        json: { bucket: storageBucket, name, contentType: 'application/pdf' },
      });
    });
    await openNursingHandoff(page);
    await page.getByTestId('handoff-shift-day-button').click();
    await page.getByRole('button', { name: 'Imprimir y respaldar PDF' }).click();

    const printFrame = page.locator('iframe[aria-hidden="true"][src^="blob:"]');
    await expect(printFrame).toHaveCount(1);
    const pdf = await printFrame.evaluate(async frame => {
      const response = await fetch((frame as HTMLIFrameElement).src);
      const file = await response.blob();
      return { type: file.type, header: await file.slice(0, 5).text() };
    });
    expect(pdf).toEqual({ type: 'application/pdf', header: '%PDF-' });
    await expect(page.locator('[data-save-status="archived"]')).toBeVisible();
    expect(uploads).toEqual([expect.stringMatching(/^entregas-enfermeria\/.*Turno Largo\.pdf$/)]);
    await expect(page.locator('main')).toContainText('HANDOFF EXPORT');
  });
});
