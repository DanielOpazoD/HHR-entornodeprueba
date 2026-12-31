import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import path from 'node:path';
import { DATE, hospital, db, open, record, screenshot } from './fixtures/cudyrReport';

const { Workbook } = ExcelJS;

test('verifies daily CUDYR table, Egresados chip, Excel mensual, and Alta real audit from Movements', async ({
  page,
}) => {
  test.setTimeout(90000);
  const { requests, errors } = await open(page, 'admin');
  const clinicalWrites = () =>
    requests.filter(
      r => r.endpoint === 'archiveCudyrHistorySantiago' && r.kind !== 'save-read-view'
    );

  // Retired statistical explorer button must not appear.
  await expect(page.getByRole('button', { name: 'Explorar reporte estadístico' })).toHaveCount(0);

  const filters = page.getByRole('group', { name: 'Filtrar casos CUDYR' });
  const dailySummary = page.getByRole('group', { name: 'Cumplimiento del día' });
  await expect(filters.getByRole('button', { name: /^Todos 4/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Elegibles 2/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Excluidos 2/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Egresados 1/ })).toBeVisible();
  await expect(dailySummary).toContainText('50%');
  await expect(dailySummary).toContainText('1 / 2 elegibles');
  await expect(page.getByText('PACIENTE EGRESADO SINTÉTICO')).toHaveCount(0);
  await screenshot(page, 'cudyr-control-diario-escritorio');

  // Egresados chip exposes the real synthetic departure without altering active counts or compliance.
  await filters.getByRole('button', { name: /^Egresados 1/ }).click();
  await expect(page.getByText('PACIENTE EGRESADO SINTÉTICO', { exact: true })).toBeVisible();
  await expect(page.getByText('PACIENTE SINTÉTICO R1', { exact: true })).toHaveCount(0);
  await expect(dailySummary).toContainText('50%');

  // Keyboard Escape: Alta real -> Movimientos -> closed restores focus to the Movements trigger.
  const departedMovementsBtn = page.getByRole('button', {
    name: 'Movimientos de PACIENTE EGRESADO SINTÉTICO',
  });
  await departedMovementsBtn.click();
  await expect(page.getByRole('dialog')).toContainText('Egreso y alta real');
  await expect(page.getByRole('dialog')).toContainText('2026-02-20 16:00');
  await page.getByRole('button', { name: 'Verificar o corregir alta real' }).click();
  await expect(page.getByTestId('cudyr-actual-discharge-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cudyr-actual-discharge-dialog')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toContainText('Movimientos de camas');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(departedMovementsBtn).toBeFocused();

  // Save Alta real on the departed patient and confirm audit + preserved system discharge + unchanged active totals.
  expect(clinicalWrites()).toHaveLength(0);
  await departedMovementsBtn.click();
  await page.getByRole('button', { name: 'Verificar o corregir alta real' }).click();
  await page.getByLabel('Fecha real de alta').fill('2026-02-19');
  await page.getByLabel('Hora, si está confirmada').fill('15:30');
  await page
    .getByLabel('Motivo y respaldo de la corrección')
    .fill('Alta física verificada en egreso sintético.');
  await expect(page.getByRole('button', { name: 'Guardar alta real' })).toBeDisabled();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Guardar alta real' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 30000 });
  await expect(departedMovementsBtn).toBeFocused();
  await expect(filters.getByRole('button', { name: /^Todos 4/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Elegibles 2/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Excluidos 2/ })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^Egresados 1/ })).toBeVisible();
  await expect(dailySummary).toContainText('50%');
  expect((await db.collection(hospital + '/cudyrDischargeAudit').get()).size).toBe(1);
  expect((await db.doc(hospital + '/dailyRecords/' + DATE).get()).data()?.discharges).toEqual(
    record().discharges
  );
  await departedMovementsBtn.click();
  await expect(page.getByRole('dialog')).toContainText('2026-02-19 15:30');
  await page.keyboard.press('Escape');

  await filters.getByRole('button', { name: /^Todos 4/ }).click();
  await expect(page.getByText('PACIENTE SINTÉTICO R1', { exact: true })).toBeVisible();

  // Download Excel mensual and validate daily sheet totals before active-row correction.
  const initialDownloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel mensual', exact: true }).click();
  const initialDownload = await initialDownloadEvent;
  const initialWorkbook = new Workbook();
  await initialWorkbook.xlsx.readFile((await initialDownload.path())!);
  expect(initialWorkbook.getWorksheet('20-02-2026')!.getCell('B11').value).toBe(1);
  expect(initialWorkbook.getWorksheet('20-02-2026')!.getCell('C15').value).toBe(0);
  if (process.env.CUDYR_QA_OUTPUT)
    await initialDownload.saveAs(
      path.join(process.env.CUDYR_QA_OUTPUT, 'CUDYR_Mensual_EJEMPLO_SINTETICO.xlsx')
    );

  // Active row Alta real correction -> verifies updated active Excel mensual and audit log.
  await page.getByRole('button', { name: 'Movimientos de PACIENTE SINTÉTICO R1' }).click();
  await expect(page.getByRole('dialog')).toContainText('Egreso y alta real');
  await screenshot(page, 'cudyr-movimientos-escritorio');
  await page.getByRole('button', { name: 'Verificar o corregir alta real' }).click();
  await page.getByLabel('Fecha real de alta').fill('2026-02-19');
  await page.getByLabel('Hora, si está confirmada').fill('12:00');
  await page
    .getByLabel('Motivo y respaldo de la corrección')
    .fill('Salida física comprobada en prueba sintética.');
  await expect(page.getByRole('button', { name: 'Guardar alta real' })).toBeDisabled();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Guardar alta real' }).click();

  await expect(filters.getByRole('button', { name: /^Excluidos 3/ })).toBeVisible({
    timeout: 30000,
  });
  expect(clinicalWrites()).toEqual([
    { endpoint: 'archiveCudyrHistorySantiago', kind: 'correct-discharge' },
    { endpoint: 'archiveCudyrHistorySantiago', kind: 'correct-discharge' },
  ]);
  expect((await db.collection(hospital + '/cudyrDischargeAudit').get()).size).toBe(2);
  expect((await db.doc(hospital + '/dailyRecords/' + DATE).get()).data()?.discharges).toEqual(
    record().discharges
  );

  await filters.getByRole('button', { name: /^Excluidos 3/ }).click();
  await expect(page.getByText('PACIENTE SINTÉTICO R1', { exact: true })).toBeVisible();

  const updatedDownloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel mensual', exact: true }).click();
  const updated = new Workbook();
  await updated.xlsx.readFile((await (await updatedDownloadEvent).path())!);
  expect(updated.getWorksheet('20-02-2026')!.getCell('B19').value).toBe(1);
  expect(errors).toEqual([]);
});

test('retains the verified copy and blocks Excel mensual on a failed reload refresh, then recovers', async ({
  page,
}) => {
  test.setTimeout(90000);
  const { errors } = await open(page, 'admin');
  const excelButton = page.getByRole('button', { name: 'Excel mensual', exact: true });
  await expect(excelButton).toBeEnabled();

  const fail = async (route: import('@playwright/test').Route) => {
    await route.fulfill({
      status: 503,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
      json: { error: { status: 'UNAVAILABLE', message: 'Fallo sintético de lectura' } },
    });
  };
  await page.route('**/readCudyrHistorySantiago', fail);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'CUDYR · control diario' })).toBeVisible({
    timeout: 30000,
  });
  await expect(page.getByText(/Lectura incompleta de Firebase/)).toBeVisible({ timeout: 30000 });
  await expect(excelButton).toBeDisabled();
  await expect(page.getByText('PACIENTE SINTÉTICO R1', { exact: true })).toBeVisible();

  await page.unroute('**/readCudyrHistorySantiago', fail);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(excelButton).toBeEnabled({ timeout: 30000 });
  await expect(page.getByText(/Lectura incompleta de Firebase/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
