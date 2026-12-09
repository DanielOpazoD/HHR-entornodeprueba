import { ONLINE_ONLY_PRECACHE_PATTERNS } from '../../../scripts/config/onlineOnlyAssets.mjs';
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const read = (path: string) => fs.readFileSync(path, 'utf8');

describe('census measurement release gate', () => {
  it('keeps production fixtures isolated from secrets', () => {
    const server = read('scripts/census-startup-performance-server.mjs');
    expect(server).toContain('envDir: false');
    expect(server).toContain('delete process.env[key]');
    expect(server).not.toContain('.env.production');
    const spec = read('e2e/census-startup.measurement.ts');
    expect(spec).toContain("route.abort('blockedbyclient')");
    expect(spec).not.toContain('previewFirebase');
  });
  it('retains production latency ceilings and structural bundle budget invariants', () => {
    const flow = JSON.parse(read('scripts/config/flow-performance-budgets.json'));
    expect(flow.flows.censoVisibleMs.enforcedMaxMs).toBe(2000);
    expect(flow.flows.censoRecordReadyMs.enforcedMaxMs).toBe(5000);
    const bundle = JSON.parse(read('scripts/config/bundle-budget.json'));
    // Exact byte ceilings live solely in scripts/config/bundle-budget.json; this
    // test guards the blocking structural contract without duplicating literals.
    expect(Number.isInteger(bundle.precacheMaxBytes) && bundle.precacheMaxBytes > 0).toBe(true);
    const shellBudget = bundle.startupChunkBudgets.find(
      (b: { label: string }) => b.label === 'app-authenticated-shell'
    );
    expect(shellBudget).toMatchObject({ severity: 'error' });
    expect(Number.isInteger(shellBudget.maxBytes) && shellBudget.maxBytes > 0).toBe(true);
    expect(shellBudget.maxBytes).toBeLessThan(bundle.chunkMaxBytes);
    expect(ONLINE_ONLY_PRECACHE_PATTERNS).not.toContain('^assets/censusStartupPerf-.*\\.js$');
  });
});

describe('combined census measurement configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(['development', 'production'])(
    'keeps standalone %s startup measurements',
    async environment => {
      vi.stubEnv('CENSUS_PERF_ENV', environment);
      vi.stubEnv('CENSUS_PERF_INCLUDE_INTERACTIONS', '0');
      vi.resetModules();
      const { default: config } = await import('../../../playwright.census-performance.config');
      expect(config.projects?.map(project => project.name)).toEqual([
        'census-performance-chromium',
      ]);
      expect(config.webServer).toMatchObject({
        command: `node scripts/census-startup-performance-server.mjs ${environment}`,
        reuseExistingServer: false,
      });
    }
  );

  it('runs production interactions after startup against the same fresh server', async () => {
    vi.stubEnv('CENSUS_PERF_ENV', 'production');
    vi.stubEnv('CENSUS_PERF_INCLUDE_INTERACTIONS', '1');
    vi.stubEnv('CENSUS_PERF_READINESS_TIMEOUT_MS', '45000');
    vi.resetModules();
    const {
      default: config,
      MEASURED_READINESS_MS,
      WARMUP_READINESS_MS,
    } = await import('../../../playwright.census-performance.config');
    expect(config.projects).toHaveLength(2);
    expect(config.projects?.[0].testMatch).toBe('census-startup.measurement.ts');
    expect(config.projects?.[1]).toMatchObject({
      testMatch: 'census-interaction.measurement.ts',
      dependencies: ['census-performance-chromium'],
      timeout: 180_000,
      expect: { timeout: 5000 },
      outputDir: 'test-results/census-interactions',
    });
    expect(Array.isArray(config.webServer)).toBe(false);
    expect(config.webServer).toMatchObject({ reuseExistingServer: false });
    expect(config.retries).toBe(0);
    expect(config.forbidOnly).toBe(true);
    expect(config.use).toMatchObject({
      trace: 'retain-on-failure',
      screenshot: 'only-on-failure',
    });
    expect(MEASURED_READINESS_MS).toBe(45_000);
    expect(WARMUP_READINESS_MS).toBe(135_000);
  });

  it('runs standalone production interactions via CENSUS_PERF_INTERACTIONS_ONLY', async () => {
    vi.stubEnv('CENSUS_PERF_ENV', 'production');
    vi.stubEnv('CENSUS_PERF_INTERACTIONS_ONLY', '1');
    vi.resetModules();
    const { default: config } = await import('../../../playwright.census-performance.config');
    expect(config.projects).toHaveLength(1);
    expect(config.projects?.[0]).toMatchObject({
      name: 'census-interactions-chromium',
      testMatch: 'census-interaction.measurement.ts',
      timeout: 180_000,
      outputDir: 'test-results/census-interactions',
    });
    expect(config.projects?.[0]?.dependencies).toBeUndefined();
  });

  it('rejects combined development measurements', async () => {
    vi.stubEnv('CENSUS_PERF_ENV', 'development');
    vi.stubEnv('CENSUS_PERF_INCLUDE_INTERACTIONS', '1');
    vi.resetModules();
    await expect(import('../../../playwright.census-performance.config')).rejects.toThrow(
      'Combined census measurements require production'
    );
  });
});
