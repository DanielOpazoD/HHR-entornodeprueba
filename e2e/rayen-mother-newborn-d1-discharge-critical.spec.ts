import { expect, test, type Page } from '@playwright/test';
import { EMPTY_PATIENT } from '../src/constants/patient';
import { buildDischarge } from '../src/features/rayen-import/domain/applyCensusImportDiff';
import type { DailyRecord } from '../src/types/domain/dailyRecord';
import type { PatientData } from '../src/types/domain/patient';
import { resolveCurrentClinicalDay } from '../src/utils/clinicalDayAdmissionUtils';
import { getPreviousDay } from '../src/utils/clinicalDayScheduleUtils';
import {
  bootstrapSeededRecord,
  buildCanonicalE2ERecord,
  ensureAuthenticated,
} from './fixtures/auth';
import { installDailyRecordAuthorityRoute } from './fixtures/dailyRecordAuthorityRoute';

const CENSUS_DAY = resolveCurrentClinicalDay();
const DISCHARGE_DAY = getPreviousDay(CENSUS_DAY);
const BED_ID = 'H4C1';
const SHARED_RUN = '11.111.111-1';
const MOTHER_EPISODE = '910001';
const NEWBORN_EPISODE = '910080';

// The seeded E2E runtime deliberately selects the localStorage persistence adapter, not Dexie.
const readLocalCensusRecord = (page: Page, date: string) =>
  page.evaluate(targetDate => {
    const records = JSON.parse(localStorage.getItem('hanga_roa_hospital_data') || '{}');
    return records[targetDate] ?? null;
  }, date);

const buildMother = () => ({
  id: BED_ID,
  bedId: BED_ID,
  patientName: 'Paciente Materna Sintética',
  rut: SHARED_RUN,
  clinicalEpisodeId: MOTHER_EPISODE,
  admissionDate: DISCHARGE_DAY,
  admissionTime: '08:10',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  devices: [],
  status: 'Estable',
  pathology: 'Diagnóstico obstétrico sintético',
  specialty: 'Ginecobstetricia',
  age: '31',
  hasWristband: true,
  surgicalComplication: false,
  isUPC: false,
  clinicalCrib: {
    id: BED_ID,
    bedId: BED_ID,
    patientName: 'RN de Paciente Materna Sintética',
    rut: '',
    clinicalEpisodeId: NEWBORN_EPISODE,
    admissionDate: DISCHARGE_DAY,
    admissionTime: '08:45',
    isBlocked: false,
    bedMode: 'Cuna',
    hasCompanionCrib: false,
    devices: [],
    status: 'Estable',
    pathology: 'Recién nacido sintético',
    specialty: 'Pediatría',
    age: '0',
    hasWristband: false,
    surgicalComplication: false,
    isUPC: false,
  },
});

const buildRecord = (date: string) => {
  const record = buildCanonicalE2ERecord(date);
  const beds = record.beds as Record<string, Record<string, unknown>>;
  Object.values(beds).forEach(bed => {
    bed.bedMode = 'Cama';
    bed.admissionDate = '';
  });
  beds[BED_ID] = { ...beds[BED_ID], ...buildMother() };
  return { ...record, beds, discharges: (record.discharges ?? []) as DailyRecord['discharges'] };
};

const installSyntheticEloisa = async (page: Page) => {
  await page.addInitScript(
    ({ censusDay, dischargeDay, sharedRun, motherEpisode }) => {
      localStorage.setItem(
        'hhr_e2e_rayen_import_policy',
        JSON.stringify({ mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 })
      );
      window.addEventListener('message', event => {
        if (event.origin !== window.location.origin || !event.data) return;
        const emptyResponses: Record<string, { type: string; payload: Record<string, unknown> }> = {
          HHR_RAYEN_CUDYR_CATEGORIES_REQUEST: {
            type: 'HHR_RAYEN_CUDYR_CATEGORIES_RESULT',
            payload: { items: [] },
          },
          HHR_RAYEN_EGRESO_LOOKUP_REQUEST: {
            type: 'HHR_RAYEN_EGRESO_LOOKUP_RESULT',
            payload: { results: [] },
          },
          HHR_RAYEN_PATIENT_FLOW_REQUEST: {
            type: 'HHR_RAYEN_PATIENT_FLOW_RESULT',
            payload: { base64: '', error: 'Sin evidencia adicional en el escenario E2E.' },
          },
          HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_REQUEST: {
            type: 'HHR_RAYEN_STATISTICAL_DISCHARGE_EVIDENCE_RESULT',
            payload: { base64: '', error: 'Sin evidencia adicional en el escenario E2E.' },
          },
        };
        // Keep the clinical read in flight until the test has checked editing after the review.
        if (event.data.type === 'HHR_RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST') {
          document.documentElement.dataset.clinicalRead = 'pending';
          window.addEventListener(
            'finish-clinical-read',
            () =>
              window.postMessage(
                {
                  type: 'HHR_RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT',
                  reqId: event.data.reqId,
                  devices: { entries: [] },
                  history: { events: [] },
                  forms: { forms: [] },
                  alerts: { alerts: [] },
                },
                window.location.origin
              ),
            { once: true }
          );
          return;
        }
        const emptyResponse = emptyResponses[event.data.type];
        if (emptyResponse) {
          window.postMessage(
            { type: emptyResponse.type, reqId: event.data.reqId, ...emptyResponse.payload },
            window.location.origin
          );
          return;
        }
        if (event.data.type === 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST') {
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
          return;
        }
        if (event.data.type !== 'HHR_RAYEN_REQUEST_SYNC_BUNDLE') return;
        const capturedAt = `${censusDay}T12:00:00-06:00`;
        window.postMessage(
          {
            type: 'HHR_RAYEN_CENSUS_SNAPSHOT',
            requestId: event.data.requestId,
            snapshot: {
              capturedAt,
              facilityId: 1342,
              encounters: [
                {
                  encounterId: '910002',
                  run: '22222222-2',
                  firstGivenName: 'Ingreso',
                  firstFamilyName: 'Sintético',
                  room: 'Recuperacion 2',
                  bed: 'R2',
                  admissionDatetime: `${censusDay}T10:00:00-05:00`,
                },
              ],
              isComplete: true,
              clinicalCoverage: {
                total: 1,
                completed: 1,
                errors: 0,
                headerErrors: 0,
                diagnosisErrors: 0,
                isolationErrors: 0,
              },
            },
            bundle: {
              id: `e2e-bundle-${event.data.requestId}`,
              startedAt: `${censusDay}T11:59:58-06:00`,
              completedAt: `${censusDay}T12:00:02-06:00`,
              facilityId: 1342,
              dateStart: event.data.dateStart,
              dateEnd: event.data.dateEnd,
              fichaMedicoCapturedAt: capturedAt,
              gestionCamasCapturedAt: capturedAt,
              sourceSkewMs: 0,
              egresoRows: [
                {
                  run: sharedRun,
                  encounterId: motherEpisode,
                  patientName: 'Paciente Materna Sintética',
                  bedLabel: 'H4C1',
                  servicio: 'Hospitalización',
                  edad: '31',
                  destino: 'Domicilio',
                  motivo: 'Alta médica',
                  fechaEgreso: `${dischargeDay} 14:44`,
                  correctedDay: dischargeDay,
                  correctedTime: '14:44',
                },
              ],
            },
          },
          window.location.origin
        );
      });
    },
    {
      censusDay: CENSUS_DAY,
      dischargeDay: DISCHARGE_DAY,
      sharedRun: SHARED_RUN,
      motherEpisode: MOTHER_EPISODE,
    }
  );
};

test.describe('Eloísa · egreso madre y RN en D−1', () => {
  for (const alreadyFiled of [false, true]) {
    test(
      alreadyFiled
        ? 'concilia alta ya registrada con cuna vacía sin duplicar egresos'
        : 'persiste ambos episodios históricos tras la revisión explícita',
      async ({ page }) => {
        test.setTimeout(90_000);
        const currentRecord = buildRecord(CENSUS_DAY);
        const historicalRecord = buildRecord(DISCHARGE_DAY);
        if (alreadyFiled) {
          currentRecord.beds[BED_ID].clinicalCrib = { ...EMPTY_PATIENT, bedId: BED_ID };
          delete historicalRecord.beds[BED_ID].clinicalCrib;
          historicalRecord.discharges = [
            buildDischarge(
              historicalRecord.beds[BED_ID] as unknown as PatientData,
              {
                bedId: BED_ID,
                rut: SHARED_RUN,
                patientName: 'Paciente Materna Sintética',
                encounterId: MOTHER_EPISODE,
                kind: 'alta',
                status: 'Vivo',
                reason: 'administrative-discharge',
                correctedDay: DISCHARGE_DAY,
                correctedTime: '15:00',
              },
              historicalRecord as unknown as DailyRecord,
              {
                idFactory: () => 'already-filed-movement',
                now: new Date(),
                syncRunId: 'previous-run',
              }
            ),
          ];
        }
        const authority = await installDailyRecordAuthorityRoute(page, {
          [CENSUS_DAY]: currentRecord,
          [DISCHARGE_DAY]: historicalRecord,
        });
        await installSyntheticEloisa(page);
        await bootstrapSeededRecord(page, {
          role: 'admin',
          date: CENSUS_DAY,
          record: currentRecord,
          useRuntimeOverride: true,
          // Respect read-only cells instead of forcing the test user past the sync restriction.
          forceEditableRecord: false,
          forceLocalOnlySync: false,
          seedRemoteAuthority: true,
        });
        await page.goto(`/censo?date=${CENSUS_DAY}`);
        await ensureAuthenticated(page);
        await page.evaluate(
          ({ date, record }) => {
            const records = JSON.parse(localStorage.getItem('hanga_roa_hospital_data') || '{}');
            records[date] = record;
            localStorage.setItem('hanga_roa_hospital_data', JSON.stringify(records));
            const runtime = window as Window & {
              __HHR_E2E_OVERRIDE__?: Record<string, unknown>;
              __HHR_E2E_SET_REMOTE_AUTHORITY__?: (date: string, record: unknown) => void;
            };
            runtime.__HHR_E2E_SET_REMOTE_AUTHORITY__?.(date, record);
          },
          { date: DISCHARGE_DAY, record: historicalRecord }
        );

        const table = page.getByTestId('census-table');
        await expect(table).toBeVisible({ timeout: 20_000 });
        // Admission and discharge change the body height, but must not shift the header
        // or resize any column while the source or one of the writes is pending.
        const readColumns = () =>
          table.locator('thead th').evaluateAll(headers =>
            headers.map(header => {
              const { x, y, width, height } = header.getBoundingClientRect();
              return [x, y, width, height].map(Math.round);
            })
          );
        const syncButton = page.getByTestId('rayen-import-button');
        await expect(syncButton).toBeEnabled({ timeout: 30_000 });
        await page.evaluate(() => document.fonts.ready);
        const columns = await readColumns();
        expect(columns.length).toBeGreaterThan(0);
        const initialHeight = await table.evaluate(el => el.getBoundingClientRect().height);
        const nurse = page.locator('#staff-nurse-day-0');
        const editDiagnosis = table.getByTitle('Editar diagnóstico');
        await expect(editDiagnosis.first()).toBeVisible();
        await expect(nurse).toBeEnabled();
        await syncButton.click();
        await expect(nurse).toBeDisabled();

        const preview = page.getByTestId('rayen-import-preview');
        await expect(preview).toBeVisible({ timeout: 30_000 });
        await expect(editDiagnosis).toHaveCount(0);
        await expect(table.getByTitle('Ver diagnóstico').first()).toBeVisible();
        await expect(table.getByTitle('Ver historial detallado de dispositivos')).toHaveCount(0);
        await expect(page.getByText('Eloísa · Solo lectura')).toBeVisible();
        await expect(nurse).toBeDisabled();
        expect(await readColumns()).toEqual(columns);
        expect(await table.evaluate(el => el.getBoundingClientRect().height)).toBe(initialHeight);
        if (!alreadyFiled) {
          const originalViewport = page.viewportSize();
          const reviewScroll = preview.getByTestId('rayen-import-review-scroll');
          const confirmBtn = preview.getByRole('button', {
            name: 'Confirmar solo censo seleccionado',
          });

          try {
            // At desktop height (900px), the modal body stays compact below its 70vh (630px) cap.
            await page.setViewportSize({ width: 1280, height: 900 });
            const compactBodyHeight = await reviewScroll.evaluate(
              el => el.parentElement?.getBoundingClientRect().height ?? 0
            );
            const compactList = await reviewScroll.evaluate(el => ({
              height: el.clientHeight,
              scrolls: el.scrollHeight > el.clientHeight + 1,
            }));
            expect(compactBodyHeight).toBeGreaterThan(0);
            expect(compactBodyHeight).toBeLessThan(900 * 0.7);
            expect(compactList.height).toBeGreaterThan(0);
            expect(compactList.scrolls).toBe(false);

            await reviewScroll.evaluate(el => {
              const firstChild = el.firstElementChild as HTMLElement | null;
              if (firstChild) firstChild.style.minHeight = '2000px';
            });

            for (const viewport of [
              { width: 1280, height: 640 },
              { width: 375, height: 667 },
            ]) {
              await page.setViewportSize(viewport);
              await expect(confirmBtn).toBeInViewport();
              const metrics = await preview.evaluate(dialog => {
                const list = dialog.querySelector('[data-testid="rayen-import-review-scroll"]');
                const body = list?.parentElement;
                const button = Array.from(dialog.querySelectorAll('button')).find(candidate =>
                  candidate.textContent?.includes('Confirmar solo censo seleccionado')
                );
                if (!list || !body || !button) return null;
                const dialogRect = dialog.getBoundingClientRect();
                const buttonRect = button.getBoundingClientRect();
                return {
                  listHasRoom: list.clientHeight >= 80,
                  listScrolls: list.scrollHeight > list.clientHeight,
                  bodyOverflows: body.scrollHeight > body.clientHeight + 1,
                  buttonInsideBottom: buttonRect.bottom <= dialogRect.bottom + 1,
                  buttonInsideRight: buttonRect.right <= dialogRect.right + 1,
                };
              });
              expect(metrics).toEqual({
                listHasRoom: true,
                listScrolls: true,
                bodyOverflows: false,
                buttonInsideBottom: true,
                buttonInsideRight: true,
              });
            }
          } finally {
            await reviewScroll
              .evaluate(el => {
                const firstChild = el.firstElementChild as HTMLElement | null;
                if (firstChild) firstChild.style.minHeight = '';
              })
              .catch(() => undefined);
            if (originalViewport) {
              await page.setViewportSize(originalViewport).catch(() => undefined);
            }
          }
        }
        if (alreadyFiled) await expect(preview.getByText(/ya registrado el/)).toBeVisible();
        await expect(preview).toContainText('Modificar días previos (1)');
        await expect(preview).toContainText('Paciente Materna Sintética');
        await preview.getByLabel('Acepto modificar los días previos indicados').check();
        // The mother and crib must keep their place while editing is paused for the write.
        const patientRows = page
          .getByTestId('patient-row')
          .filter({ hasText: 'Paciente Materna Sintética' });
        await expect(patientRows).toHaveCount(alreadyFiled ? 1 : 2);
        const rowHeights = () =>
          patientRows.evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
        const heightsBeforeWrite = await rowHeights();
        await preview.getByRole('button', { name: 'Confirmar censo y días previos' }).click();

        const currentWrite = await authority.nextCall();
        expect(currentWrite.payload.date).toBe(CENSUS_DAY);
        await expect(patientRows.getByTitle('Acciones', { exact: true })).toHaveCount(0);
        expect(await rowHeights()).toEqual(heightsBeforeWrite);
        expect(await readColumns()).toEqual(columns);
        await currentWrite.succeed();

        // Authority must receive the movements and vacated bed together: a split patch would
        // temporarily leave a discharged episode occupying the historical census.
        const historicalWrite = await authority.nextCall();
        expect(historicalWrite.payload.date).toBe(DISCHARGE_DAY);
        const historicalRecordSaved = historicalWrite.payload.record as unknown as DailyRecord;
        expect(historicalRecordSaved.beds[BED_ID]).toMatchObject({ patientName: '' });
        expect(historicalRecordSaved.beds[BED_ID].clinicalCrib).toBeNull();
        expect(
          historicalRecordSaved.discharges.map(entry => entry.clinicalEpisodeId).sort()
        ).toEqual(alreadyFiled ? [MOTHER_EPISODE] : [MOTHER_EPISODE, NEWBORN_EPISODE]);
        expect(historicalRecordSaved.discharges.filter(entry => entry.isNested)).toHaveLength(
          alreadyFiled ? 0 : 1
        );
        if (alreadyFiled) {
          expect(historicalRecordSaved.discharges[0]).toMatchObject({
            id: 'already-filed-movement',
            time: '15:00',
          });
        }
        expect(historicalWrite.payload.patch).toEqual({});
        expect(await readColumns()).toEqual(columns);
        await historicalWrite.succeed();

        const clearCarriedOccupants = await authority.nextCall();
        expect(clearCarriedOccupants.payload.date).toBe(CENSUS_DAY);
        expect(Object.keys(clearCarriedOccupants.payload.patch)).toEqual([`beds.${BED_ID}`]);
        expect(clearCarriedOccupants.payload.intentionalBedClear).toMatchObject({
          bedId: BED_ID,
          confirmedAssociatedCrib: alreadyFiled
            ? { presenceOnly: true }
            : { clinicalEpisodeId: NEWBORN_EPISODE },
        });
        expect(await readColumns()).toEqual(columns);
        await clearCarriedOccupants.succeed();

        await expect(preview).not.toBeVisible({ timeout: 20_000 });
        await expect(page.locator('html')).toHaveAttribute('data-clinical-read', 'pending');
        await expect(nurse).toBeDisabled();
        if (!alreadyFiled) {
          await page.getByTestId('nav-tab-nursing-handoff').click();
          await expect(page.getByTestId('handoff-shift-day-button')).toBeVisible();
          await expect(page.getByText('Eloísa · Solo lectura')).toBeVisible();
          await expect(
            page.locator(
              'main textarea:enabled:not([readonly]), main input:enabled:not([readonly]):not([type=hidden])'
            )
          ).toHaveCount(0);
        }
        await page.evaluate(() => {
          window.dispatchEvent(new Event('finish-clinical-read'));
        });
        const completeAuditWrite = await authority.nextCall();
        expect(completeAuditWrite.payload.date).toBe(CENSUS_DAY);
        expect(Object.keys(completeAuditWrite.payload.patch).sort()).toEqual([
          'rayenSync',
          'rayenSyncHistory',
        ]);
        await completeAuditWrite.succeed();
        await expect(page.getByText('Eloísa · Solo lectura')).toBeHidden({ timeout: 20_000 });
        if (!alreadyFiled) {
          await expect(page.locator('main textarea:enabled:not([readonly])').first()).toBeVisible();
          await page.getByRole('button', { name: 'Censo Diario', exact: true }).click();
        }
        await expect(nurse).toBeEnabled();
        await expect
          .poll(async () => {
            const stored = (await readLocalCensusRecord(page, CENSUS_DAY)) as {
              beds?: Record<string, ReturnType<typeof buildMother>>;
              discharges?: unknown[];
            };
            const bed = (stored?.beds as Record<string, ReturnType<typeof buildMother>>)?.[BED_ID];
            return {
              exists: Boolean(stored),
              occupied: Boolean(bed?.patientName),
              crib: Boolean(bed?.clinicalCrib),
              discharges: (stored?.discharges as unknown[] | undefined)?.length ?? 0,
            };
          })
          .toEqual({ exists: true, occupied: false, crib: false, discharges: 0 });
        await expect
          .poll(async () => {
            const stored = (await readLocalCensusRecord(page, DISCHARGE_DAY)) as {
              beds?: Record<string, ReturnType<typeof buildMother>>;
              discharges?: Array<{ clinicalEpisodeId?: string; isNested?: boolean }>;
            } | null;
            return {
              exists: Boolean(stored),
              episodes: (stored?.discharges ?? []).map(entry => entry.clinicalEpisodeId).sort(),
              nested: (stored?.discharges ?? []).filter(entry => entry.isNested).length,
              occupied: Boolean(stored?.beds?.[BED_ID]?.patientName),
              crib: Boolean(stored?.beds?.[BED_ID]?.clinicalCrib),
            };
          })
          .toEqual({
            exists: true,
            episodes: alreadyFiled ? [MOTHER_EPISODE] : [MOTHER_EPISODE, NEWBORN_EPISODE],
            nested: alreadyFiled ? 0 : 1,
            occupied: false,
            crib: false,
          });
      }
    );
  }
});
