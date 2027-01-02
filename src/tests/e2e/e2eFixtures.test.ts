import { describe, expect, it, vi } from 'vitest';
import type { Page } from '@playwright/test';
import {
  bootstrapSeededRecord,
  buildCanonicalE2ERecord,
  setupE2EContext,
} from '../../../e2e/fixtures/auth';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';

const fixturePage = () => {
  const surface = { waitFor: vi.fn().mockResolvedValue(undefined) };
  const census = {};
  const filter = vi.fn().mockReturnValue({ first: () => surface });
  const login = {
    isVisible: vi.fn().mockResolvedValue(false),
    or: vi.fn().mockReturnValue({ filter }),
  };
  const page = {
    addInitScript: vi.fn(),
    goto: vi.fn(),
    evaluate: vi.fn(),
    reload: vi.fn(),
    waitForLoadState: vi.fn().mockImplementation(async state => {
      if (state === 'networkidle') throw new Error('Firestore connection is still open');
    }),
    getByTestId: vi
      .fn()
      .mockImplementation(id => (id === 'authenticated-user-menu-button' ? census : login)),
    getByRole: vi.fn(),
  };
  return { page: page as unknown as Page, surface, census, login, filter };
};

describe.each([
  ['context', (page: Page) => setupE2EContext(page, 'admin')],
  ['seeded record', (page: Page) => bootstrapSeededRecord(page, { record: {} })],
] as const)('%s fixture readiness', (_name, bootstrap) => {
  it('requires a visible login or authenticated surface without waiting for network silence', async () => {
    const { page, surface, census, login, filter } = fixturePage();
    await bootstrap(page);
    expect(page.getByTestId).toHaveBeenCalledWith('authenticated-user-menu-button');
    expect(login.or).toHaveBeenCalledWith(census);
    expect(filter).toHaveBeenCalledWith({ visible: true });
    expect(surface.waitFor).toHaveBeenCalledWith({ state: 'visible', timeout: 15000 });
    expect(page.waitForLoadState).not.toHaveBeenCalledWith('networkidle', expect.anything());
  });

  it('fails when no auth surface becomes visible instead of swallowing the timeout', async () => {
    const { page, surface } = fixturePage();
    surface.waitFor.mockRejectedValue(new Error('Auth UI never mounted'));
    await expect(bootstrap(page)).rejects.toThrow('Auth UI never mounted');
  });
});

const date = '2026-09-27';

describe('E2E census fixtures use the runtime record contract', () => {
  it('validates every canonical bed without dropping it during hydration', () => {
    const record = buildCanonicalE2ERecord(date);
    const parsed = DailyRecordSchema.parse(record);
    expect(Object.keys(parsed.beds)).toHaveLength(18);
    expect(Object.values(parsed.beds).every(bed => bed.bedMode === 'Cama')).toBe(true);
    expect(parsed.beds.R1.bedMode).toBe('Cama');
  });

  it.each([false, true])('validates the injected context with populated=%s', async populate => {
    const surface = { waitFor: vi.fn().mockResolvedValue(undefined) };
    const page = {
      addInitScript: vi.fn(),
      goto: vi.fn(),
      reload: vi.fn(),
      waitForLoadState: vi.fn().mockResolvedValue(undefined),
      getByTestId: () => ({
        isVisible: vi.fn().mockResolvedValue(false),
        or: () => ({ filter: () => ({ first: () => surface }) }),
      }),
      getByRole: vi.fn(),
      evaluate: async (callback: (args: unknown) => void, args: unknown) => callback(args),
    } as unknown as Page;
    await setupE2EContext(page, 'editor', populate, date);
    const raw = JSON.parse(localStorage.getItem('hanga_roa_hospital_data') || '{}')[date];
    const parsed = DailyRecordSchema.parse(raw);
    expect(Object.keys(parsed.beds)).toHaveLength(18);
    expect(parsed.beds.R1.patientName).toBe(populate ? 'MOCK PATIENT' : '');
    expect(Object.values(parsed.beds).every(bed => bed.bedMode === 'Cama')).toBe(true);
  });
});
