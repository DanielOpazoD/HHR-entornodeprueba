import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkClinicalClock } from '../check-clinical-clock.mjs';

const GUARD = path.resolve('scripts/check-clinical-clock.mjs');
const CLOCK_SOURCE = "export const CLINICAL_TIME_ZONE = 'Pacific/Easter';\n";
const roots = [];

const createRepository = files => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-clinical-clock-'));
  roots.push(root);
  for (const [relativePath, content] of Object.entries({
    'src/utils/clinicalTimeZone.ts': CLOCK_SOURCE,
    ...files,
  })) {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  }
  return root;
};

const runGuard = files => {
  const result = checkClinicalClock(createRepository(files), {});
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-clinical-clock', () => {
  it('prints and exits as the command exactly what it decides in process', () => {
    for (const [source, status] of [
      ['export const a = 1;\n', 0],
      ["\nconst zone = 'Pacific/Easter';\n", 1],
    ]) {
      const root = createRepository({ 'src/features/a.ts': source });
      const result = spawnSync(process.execPath, [GUARD], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, FOLDER_BOOK_BASE: '' },
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, status);
      assert.deepEqual(
        { status: result.status, stdout: result.stdout, stderr: result.stderr },
        checkClinicalClock(root, {})
      );
    }
  });

  it('passes code that reads every date and time on the hospital clock', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        "const time = (iso: string) => new Date(iso).toLocaleTimeString('es-CL', {",
        "  timeZone: CLINICAL_TIME_ZONE, hour: '2-digit',",
        '});',
        "const day = (ms: number) => new Date(ms).toLocaleDateString('es-CL', { ...opts, timeZone: 'UTC' });",
        "const count = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 1 });",
      ].join('\n'),
      'src/tests/a.test.ts': 'const hour = new Date().getHours();\n',
    });

    assert.ok(output.includes('Clinical clock checks passed'));
    assert.equal(status, 0);
  });

  it('reports the zone literal anywhere but the clock source, Playwright configs included', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': "\nconst zone = 'Pacific/Easter';\n",
      'e2e/a.spec.ts': "test.use({ timezoneId: 'Pacific/Easter' });\n",
      'playwright.census.config.ts': "export default { use: { timezoneId: 'Pacific/Easter' } };\n",
    });

    assert.equal(status, 1);
    assert.ok(output.includes('[zone-literal] src/features/a.ts:2'));
    assert.ok(output.includes('[zone-literal] e2e/a.spec.ts:1'));
    assert.ok(output.includes('[zone-literal] playwright.census.config.ts:1'));
    assert.ok(!output.includes('src/utils/clinicalTimeZone.ts'));
  });

  it('reports every UTC "today" in production, unit tests and e2e specs', () => {
    const utcToday = cut => ['new Date()', 'toISOString()', cut].join('.');
    const { output } = runGuard({
      'src/features/a.ts': `const today = ${utcToday("split('T')[0]")};\n`,
      'src/tests/a.test.ts': `const a = ${utcToday('slice(0, 10)')};\n\nconst b = ${utcToday('slice(0, 10)')};\n`,
      'e2e/a.spec.ts': `const day = process.env.E2E_FIXED_DATE ?? ${utcToday('substring(0, 10)')};\n`,
    });

    assert.ok(
      output.includes(
        '[utc-today] src/features/a.ts:1 — use getTodayISO() (hospital calendar) instead of the UTC date'
      )
    );
    assert.ok(output.includes('[utc-today] src/tests/a.test.ts:1'));
    assert.ok(output.includes('[utc-today] src/tests/a.test.ts:3'));
    assert.ok(output.includes('[utc-today] e2e/a.spec.ts:1'));
  });

  it('reports the device-clock "today" idiom', () => {
    const { output } = runGuard({
      'src/features/a.ts':
        'const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);\nconst iso = local.toISOString().split("T")[0];\n',
    });

    assert.ok(output.includes('[device-clock-today] src/features/a.ts:1'));
  });

  it('rejects the pre-fix Functions prescription clock from origin/main', () => {
    const source = [
      'const todayIso = () => {',
      '  const now = new Date();',
      "  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;",
      '};',
    ].join('\n');
    const { status, output } = runGuard({
      'functions/lib/prescriptions/prescriptionAccessFunctions.js': source,
    });
    assert.equal(status, 1);
    assert.ok(
      output.includes(
        '[server-clock-today] functions/lib/prescriptions/prescriptionAccessFunctions.js:2'
      )
    );
  });

  for (const source of [
    'new Date(createdAt).getDate()',
    'new Date(Date.now()).getMonth()',
    'const created = new Date(createdAt);\ncreated.getFullYear()',
    'const now = new Date();\nnow.getFullYear()',
    'const now = new Date();\nnow.getMonth()',
    'const now = new Date();\n' + 'const padding = 0;\n'.repeat(40) + 'now.getDate()',
    'const created = new Date(createdAt);\n' +
      'const padding = 0;\n'.repeat(40) +
      'created.getDate()',
  ]) {
    it(`rejects server-local instant calendar getters: ${source.split('\n')[0]}`, () => {
      const { status, output } = runGuard({ 'functions/lib/clock.js': source });
      assert.equal(status, 1);
      assert.ok(output.includes('[server-clock-today] functions/lib/clock.js:1'));
    });
  }

  for (const [file, source] of [
    [
      'prescriptionAccessFunctions.js',
      [
        'const createdAtMatchesIsoDate = (createdAt, isoDate) => {',
        '  const created = new Date(createdAt);',
        '  if (Number.isNaN(created.getTime())) return false;',
        "  const recordDate = `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`;",
        '  return recordDate === isoDate;',
        '};',
      ].join('\n'),
    ],
    [
      'clinicalDocumentExportFunctions.js',
      [
        'const now = new Date();',
        'const year = now.getFullYear().toString();',
        'const monthFolderName = buildDriveMonthFolderName(now);',
      ].join('\n'),
    ],
  ]) {
    it(`rejects the former server calendar code in ${file}`, () => {
      const { status, output } = runGuard({ [`functions/lib/${file}`]: source });
      assert.equal(status, 1);
      assert.ok(output.includes(`[server-clock-today] functions/lib/${file}`));
    });
  }

  for (const source of [
    'const day = new Date().getDate();',
    'const created = new Date(createdAt);\nconst year = created.getFullYear();',
    'const today = new Date();\ntoday.setHours(0, 0, 0, 0);',
    'new Date().setHours(0, 0, 0, 0);',
  ]) {
    it(`rejects device calendar getters or setHours on now or an instant in the app: ${source.split('\n')[0]}`, () => {
      const { status, output } = runGuard({
        'src/features/a.ts': source,
        'src/tests/a.test.ts': 'const day = new Date().getDate();\n',
      });
      assert.equal(status, 1);
      assert.ok(
        output.includes(
          '[device-calendar-today] src/features/a.ts:1 — use getClinicalCalendarDateISO()'
        )
      );
      assert.ok(!output.includes('src/tests/a.test.ts'));
    });
  }

  it('allows app calendar arithmetic, UTC getters and a device calendar exception with a reason', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'const a = new Date(2026, 0, 1).getDate();',
        'const b = new Date().getUTCDate();',
        '// clinical-clock-allow device-calendar-today: local midnight of a calendar day read back locally.',
        'const c = new Date(`${value}T00:00:00`);',
        'const label = c.getDate();',
        '// clinical-clock-allow device-calendar-today:',
        'const d = new Date().getMonth();',
        '// clinical-clock-allow server-clock-today: the server rule name does not exempt the app.',
        'const e = new Date().getFullYear();',
      ].join('\n'),
      'functions/lib/a.js':
        '// clinical-clock-allow server-clock-today: a reasoned server exception.\nconst f = new Date(createdAt).getDate();\n',
    });
    assert.equal(status, 1);
    assert.ok(output.includes('[device-calendar-today] src/features/a.ts:7'));
    assert.ok(output.includes('[device-calendar-today] src/features/a.ts:9'));
    assert.equal(output.match(/\[device-calendar-today\]/g)?.length, 2);
    assert.ok(!output.includes('functions/lib/a.js'));
  });

  it('keeps the calendar noon anchor in the app and server calendar modules only', () => {
    const anchor = "const next = new Date(day + 'T12:00:00Z');";
    const { status, output } = runGuard({
      'src/utils/clinicalDateUtils.ts': anchor,
      'functions/lib/hospitalCalendarDay.js': anchor,
      'src/tests/a.test.ts': anchor,
      'src/features/a.ts': `\n${anchor}`,
      'src/features/b.ts': 'const day = new Date(`${value}T12:00:00.000Z`);',
      'functions/lib/a.js': anchor,
      'netlify/functions/a.ts': anchor,
    });
    assert.equal(status, 1);
    assert.ok(
      output.includes(
        '[hand-calendar-anchor] src/features/a.ts:2 — use addCalendarDays() / diffCalendarDays() / isCalendarDate() / calendarDayAtUtcNoon() from src/utils/clinicalDateUtils'
      )
    );
    assert.ok(output.includes('[hand-calendar-anchor] src/features/b.ts:1'));
    assert.ok(output.includes('[hand-calendar-anchor] netlify/functions/a.ts:1'));
    assert.ok(
      output.includes(
        '[hand-calendar-anchor] functions/lib/a.js:1 — use addCalendarDays() / isCalendarDay() / calendarDayAtUtcNoon() from functions/lib/hospitalCalendarDay'
      )
    );
    assert.equal(output.match(/\[hand-calendar-anchor\]/g)?.length, 4);
  });

  it('keeps the shift hours in the shift schedule and accepts a named hour with its reason', () => {
    const { status, output } = runGuard({
      'src/utils/clinicalDayScheduleUtils.ts': "const START = '08:00';\nconst NIGHT = 20 * 60;\n",
      'src/hooks/a.ts': [
        'const schedule = { dayStart: \'08:00\', nightEnd: "09:00" };',
        'const nightStartMinutes = 20 * 60;',
        'const shown = `${s?.nightStart || `20:00`}`;',
        "const early = time >= '8:00';",
      ].join('\n'),
      'netlify/functions/b.ts': 'const start = 9 * 60;\n',
      'src/features/c.ts': [
        '// clinical-clock-allow shift-start-literal: the fluid balance day starts at 08:00 every day.',
        "const FLUID_BALANCE_DAY_START = '08:00';",
        'const STALE_AFTER_MS = 8 * 60 * 1000;',
        "const reminder = '18:00';",
        "const placeholder = '08:30';",
        '// clinical-clock-allow shift-start-literal:',
        "const unexplained = '20:00';",
      ].join('\n'),
      'src/tests/d.test.ts': "expect(isWithinDayShift('08:00')).toBe(true);\n",
    });
    assert.equal(status, 1);
    assert.ok(
      output.includes(
        '[shift-start-literal] src/hooks/a.ts:1 — the shift hours live in src/utils/clinicalDayScheduleUtils.ts: use getShiftSchedule(), resolveClinicalDayBounds(), getCurrentShift(), DEFAULT_SHIFT_SCHEDULE or NIGHT_SHIFT_START_MINUTES from src/utils/clinicalDayUtils; an hour with another meaning gets its own named constant behind clinical-clock-allow shift-start-literal: <reason>'
      )
    );
    for (const location of [
      'src/hooks/a.ts:2',
      'src/hooks/a.ts:3',
      'src/hooks/a.ts:4',
      'netlify/functions/b.ts:1',
      'src/features/c.ts:7',
    ])
      assert.ok(output.includes(`[shift-start-literal] ${location} `));
    assert.equal(output.match(/\[shift-start-literal\]/g)?.length, 6);
  });

  it('reports a zone-less wall-clock time read as an instant and names the hospital clock', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'export const canWrite = (day: string, isAdmin: boolean): boolean =>',
        '  isAdmin || Date.now() - new Date(`${day}T00:00:00`).getTime() < 172_800_000;',
        "const start = Date.parse(day + 'T00:00');",
        'const open = now < start + 1;',
        'const midnight = new Date(`${day}T00:00:00.000`);',
        'const late = Date.now() >= midnight.valueOf();',
      ].join('\n'),
      'src/hooks/c.ts': [
        'const recordDateAtNoon = new Date(`${record.date}T12:00:00`);',
        'const hours = (now.getTime() - recordDateAtNoon.getTime()) / 3_600_000;',
        'const shift = Date.parse(`${day}T08:00`) > Date.now();',
      ].join('\n'),
      'netlify/functions/b.ts': 'const past = (now as Date) > new Date(`${day}T00:00:00`);\n',
    });
    assert.equal(status, 1);
    for (const location of [
      'src/features/a.ts:2',
      'src/features/a.ts:4',
      'src/features/a.ts:6',
      'src/hooks/c.ts:2',
      'src/hooks/c.ts:3',
    ])
      assert.ok(
        output.includes(
          `[device-wall-clock-instant] ${location} — a zone-less Thh:mm is the device's wall clock: use clinicalWallClockToDate(day, 'hh:mm') from src/utils/clinicalWallClock for the hospital's, a day-write predicate of src/shared/access/censusDayWriteAccessPolicy for the 48 h window, and diffCalendarDays() for day counts`
        )
      );
    assert.ok(output.includes('[device-wall-clock-instant] netlify/functions/b.ts:1'));
    assert.equal(output.match(/\[device-wall-clock-instant\]/g)?.length, 6);
  });

  it('allows a zone-less wall-clock time read back as a calendar day, zoned times and the hospital midnight', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        '// clinical-clock-allow device-calendar-today: local midnight read back with local getters.',
        'const parsed = new Date(`${value}T00:00:00`);',
        'if (Number.isNaN(parsed.getTime())) throw new Error(value);',
        'const utc = Date.now() - new Date(`${day}T00:00:00Z`).getTime();',
        'const weekday = new Date(`${day}T12:00:00`).getDay();',
        'const offset = Date.now() - Date.parse(`${day}T00:00:00-05:00`);',
        "const open = Date.now() - clinicalWallClockToDate(day, '00:00').getTime() < 1;",
        'const name = `${day}T00:00:00` + suffix;',
      ].join('\n'),
      'src/tests/a.test.ts': 'const m = Date.now() - new Date(`${day}T00:00:00`).getTime();\n',
    });
    assert.ok(output.includes('Clinical clock checks passed'));
    assert.equal(status, 0);
  });

  it('reports UTC today in Functions libraries and the entrypoint', () => {
    const today = ['new Date()', 'toISOString()', 'slice(0, 10)'].join('.');
    const { status, output } = runGuard({
      'functions/lib/upload.js': `const day = ${today};`,
      'functions/index.js': `const day = ${today};`,
    });
    assert.equal(status, 1);
    for (const file of ['functions/lib/upload.js', 'functions/index.js']) {
      assert.ok(
        output.includes(
          `[utc-today] ${file}:1 — use hospitalCalendarDay() from functions/lib/hospitalCalendarDay instead of the UTC date`
        )
      );
    }
    assert.ok(!output.includes('getTodayISO()'));
  });

  it('allows Functions timestamps, explicit hospital dates and calendar arithmetic', () => {
    const { status, output } = runGuard({
      'functions/lib/calendar.js': [
        'const timestamp = new Date().toISOString();',
        "const format = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Easter', year: 'numeric', month: '2-digit', day: '2-digit' });",
        'const today = format.format(new Date());',
        'const previousLocal = (year, month, day) => { const date = new Date(year, month, day); date.setDate(date.getDate() - 1); return date; };',
      ].join('\n'),
      'functions/lib/hospitalCalendarDay.js':
        "const previousDay = iso => { const date = new Date(iso + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() - 1); return date.toISOString().slice(0, 10); };",
    });
    assert.ok(output.includes('Clinical clock checks passed'));
    assert.equal(status, 0);
  });

  it('reports each date format call that leaves the zone to the device', () => {
    const { output } = runGuard({
      'src/features/a.tsx': [
        "const a = date.toLocaleDateString('es-CL');",
        "const b = new Intl.DateTimeFormat('es-CL', { dateStyle: 'short' }).format(date);",
        "const c = new Date(iso).toLocaleString('es-CL');",
        "const d = value.toLocaleString('es-CL', { hour: '2-digit' });",
        "const e = date.toLocaleTimeString([], {\n  hour: '2-digit',\n});",
      ].join('\n'),
      'src/tests/a.test.ts': "const ignored = date.toLocaleDateString('es-CL');\n",
    });

    for (const line of [1, 2, 3, 4, 5]) {
      assert.ok(output.includes(`[zone-less-format] src/features/a.tsx:${line}`));
    }
    assert.ok(!output.includes('src/tests/a.test.ts'));
  });

  it('reports hours and minutes read from the device clock', () => {
    const { output } = runGuard({
      'src/features/a.ts': 'const hh = date.getHours();\nconst mm = date.getMinutes();\n',
    });

    assert.ok(output.includes('[device-clock-time] src/features/a.ts:1'));
    assert.ok(output.includes('[device-clock-time] src/features/a.ts:2'));
  });

  it('reports device toTimeString calls as well as locale time calls without a zone', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'const a = new Date().toTimeString().slice(0, 5);',
        "const b = date.toLocaleTimeString('es-CL');",
        "const c = date.toLocaleTimeString('es-CL', { timeZone: CLINICAL_TIME_ZONE });",
      ].join('\n'),
    });
    assert.equal(status, 1);
    assert.ok(output.includes('[device-clock-time] src/features/a.ts:1'));
    assert.ok(output.includes('[zone-less-format] src/features/a.ts:2'));
    assert.ok(!output.includes('src/features/a.ts:3'));
  });

  it('reports UTC date cuts of stored instants including optional and fallback receivers', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'const a = note.updatedAt?.slice(0, 10);',
        "const b = createdAt.split('T')[0];",
        'const c = signedAt.substring(0, 10);',
        'const d = event.timestamp.slice(0, 10);',
        "const e = (photo.takenAt || photo.uploadedAt).split('T')[0];",
        'const f = event.uploadedAt . slice ( 0 , 10 );',
      ].join('\n'),
    });
    assert.equal(status, 1);
    for (const line of [1, 2, 3, 4, 5, 6]) {
      assert.ok(output.includes(`[instant-calendar-slice] src/features/a.ts:${line}`));
    }
  });

  it('keeps calendar arithmetic, unrelated arrays, shadowed aliases and source text out of instant violations', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'const day = new Date(Date.UTC(2026, 9, 24, 12)).toISOString().slice(0,10);',
        'const anchor = calendarDayAtUtcNoon(key);',
        "const next = new Date(anchor.getTime() + 86400000).toISOString().split('T')[0];",
        'const subset = records.slice(0,10);',
        'const iso = n.updatedAt;',
        'function label(iso: string) { return iso.slice(0,10); }',
        "function other() { const iso = 'ordinary text'; return iso.slice(0,10); }",
        '// n.updatedAt!.slice(0,10)',
        'const text = "n.updatedAt!.slice(0,10)";',
        '// clinical-clock-allow instant-calendar-slice: Rayen admissionAt is unzoned hospital wall time.',
        'const allowed = (n.admissionAt as string).slice(0,10);',
      ].join('\n'),
    });
    assert.ok(output.includes('Clinical clock checks passed'));
    assert.equal(status, 0);
  });

  it('does not treat a calendar fallback or a Date.UTC instant with noncalendar hours as calendar proof', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        'new Date(x || Date.UTC(2026, 9, 24)).toISOString().slice(0,10);',
        'new Date(Date.UTC(2026, 9, 25, hour, minute)).toISOString().slice(0,10);',
      ].join('\n'),
    });
    assert.equal(status, 1);
    assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:1'));
    assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:2'));
  });

  for (const expression of [
    'const iso = n.updatedAt; iso.slice(0,10)',
    'n.updatedAt!.slice(0,10)',
    '(n.updatedAt as string).slice(0,10)',
    "(n.updatedAt || '').slice(0,10)",
    'r.lastUpdated.slice(0,10)',
    "isoNow.split('T')[0]",
    'new Date(x).toISOString().slice(0,10)',
    "v.toDate().toISOString().split('T')[0]",
  ]) {
    it(`rejects hidden instant date cuts in src and Netlify: ${expression}`, () => {
      for (const file of ['src/features/a.ts', 'netlify/functions/a.ts']) {
        const { status, output } = runGuard({ [file]: expression });
        assert.ok(output.includes(`[instant-calendar-slice] ${file}:1`));
        assert.equal(status, 1);
      }
    });
  }

  it('parses TypeScript angle assertions using the source extension', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': '(<string>n.updatedAt).slice(0,10);',
    });
    assert.equal(status, 1);
    assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:1'));
  });

  for (const reason of ['', ' ', '   ', '\t']) {
    it(`rejects an exception without a reason: ${JSON.stringify(reason)}`, () => {
      const { status, output } = runGuard({
        'src/features/a.ts': `// clinical-clock-allow instant-calendar-slice: ${reason}\nconst day = n.updatedAt.slice(0,10);`,
      });
      assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:2'));
      assert.equal(status, 1);
    });
  }

  it('allows only a local date-cut exception with a reason', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        '// clinical-clock-allow instant-calendar-slice: Rayen admissionAt is unzoned hospital wall time.',
        'const a = evidence.admissionAt.slice(0, 10);',
        'const b = evidence.updatedAt.slice(0, 10);',
        '// clinical-clock-allow instant-calendar-slice:',
        'const c = evidence.createdAt.slice(0, 10);',
      ].join('\n'),
    });
    assert.equal(status, 1);
    assert.ok(!output.includes('src/features/a.ts:2'));
    assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:3'));
    assert.ok(output.includes('[instant-calendar-slice] src/features/a.ts:5'));
  });

  it('counts every occurrence, so a second pattern on an existing line fails', () => {
    const one = '/^\\d{4}-\\d{2}-\\d{2}$/';
    const two = '/^\\d{4}-\\d{2}-\\d{2}\\/\\d{4}-\\d{2}-\\d{2}$/';
    const root = createRepository({
      'src/features/a.ts': `const a = ${one};\nconst b = ${two};\n`,
    });
    const git = (...args) =>
      spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }).stdout.trim();
    git('init', '-q');
    git('add', '-A');
    git(
      '-c',
      'user.name=synthetic',
      '-c',
      'user.email=synthetic@example.invalid',
      'commit',
      '-qm',
      'base'
    );
    const env = { FOLDER_BOOK_BASE: git('rev-parse', 'HEAD') };
    const write = content => writeFileSync(path.join(root, 'src/features/a.ts'), content);

    write(`const a = ${two};\nconst b = ${two};\n`);
    const grown = checkClinicalClock(root, env);
    assert.equal(grown.status, 1);
    assert.ok(grown.stderr.includes('4 hand-written \\d{4}-\\d{2}-\\d{2} patterns, 3 at the base'));
    write(`const a = ${one};\nconst b = ${one};\nconst c = ${one};\n`);
    assert.equal(checkClinicalClock(root, env).status, 0);
    write(`const a = ${one};\nconst b = ${one};\n`);
    assert.equal(checkClinicalClock(root, env).status, 0);
  });

  it('lets hand-written date patterns only go down from the base commit', () => {
    const pattern = '/^\\d{4}-\\d{2}-\\d{2}$/.test(day);\n';
    const root = createRepository({
      'src/features/a.ts': pattern.repeat(2),
      'src/utils/clinicalDateUtils.ts': pattern,
      'functions/lib/hospitalCalendarDay.js': pattern,
    });
    const git = (...args) =>
      spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' }).stdout.trim();
    git('init', '-q');
    git('add', '-A');
    git(
      '-c',
      'user.name=synthetic',
      '-c',
      'user.email=synthetic@example.invalid',
      'commit',
      '-qm',
      'base'
    );
    const env = { FOLDER_BOOK_BASE: git('rev-parse', 'HEAD') };
    const write = (file, content) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    };

    assert.equal(checkClinicalClock(root, env).status, 0);
    for (const added of ['src/features/b.ts', 'functions/lib/b.js']) {
      write(added, pattern);
      const { status, stderr } = checkClinicalClock(root, env);
      assert.equal(status, 1);
      assert.ok(
        stderr.includes(
          '[hand-date-pattern] src/ + functions/lib/ — 3 hand-written \\d{4}-\\d{2}-\\d{2} patterns, 2 at the base'
        )
      );
      assert.ok(stderr.includes('isCalendarDate()'));
      rmSync(path.join(root, added));
    }
    write('src/utils/clinicalDateUtils.ts', pattern.repeat(4));
    write('functions/lib/hospitalCalendarDay.js', pattern.repeat(4));
    write('src/tests/a.test.ts', pattern);
    write('src/features/a.test.ts', pattern);
    write('src/types/a.d.ts', pattern);
    assert.equal(checkClinicalClock(root, env).status, 0);
    write('src/features/a.ts', pattern);
    assert.equal(checkClinicalClock(root, env).status, 0);
    assert.ok(
      checkClinicalClock(root, { FOLDER_BOOK_BASE: 'deadbeef' }).stderr.includes(
        'FOLDER_BOOK_BASE=deadbeef no es un commit de este checkout'
      )
    );
    write('src/features/b.ts', pattern.repeat(5));
    const withoutBase = checkClinicalClock(root, {});
    assert.equal(withoutBase.status, 0);
    assert.ok(withoutBase.stdout.includes('no se comparó la cuenta de fechas escritas a mano'));
  });

  it('ignores comments and string decoys while still catching real AST clock violations', () => {
    const { status, output } = runGuard({
      'src/features/a.ts': [
        "// date.toLocaleDateString('es-CL')",
        '// const now = new Date(); now.getDate();',
        "// shift starts at '08:00' or 20 * 60",
        '// date.getHours() and date.toTimeString()',
        'const doc = "new Date().getHours() and toLocaleDateString(\'es-CL\')";',
        'function shadowed() {',
        '  const d = new Date();',
        '  { const d = { getDate: () => 1 }; d.getDate(); }',
        '  return d.toISOString();',
        '}',
        "const commentedZone = date.toLocaleDateString('es-CL', { /* timeZone */ day: '2-digit' });",
        "const callWithoutNew = Intl.DateTimeFormat('es-CL', { dateStyle: 'short' }).format(date);",
      ].join('\n'),
    });
    assert.equal(status, 1);
    assert.ok(output.includes('[zone-less-format] src/features/a.ts:11'));
    assert.ok(output.includes('[zone-less-format] src/features/a.ts:12'));
    assert.equal(output.match(/\[zone-less-format\]/g)?.length, 2);
    assert.ok(!output.includes('[device-calendar-today]'));
    assert.ok(!output.includes('[shift-start-literal]'));
    assert.ok(!output.includes('[device-clock-time]'));
  });

  it('rejects ad-hoc Date.parse + calendarStampInClinicalTimeZone(new Date(...)) and points to readClinicalTimestamp()', () => {
    const { status, output } = runGuard({
      'src/domain/census/probe.ts':
        'const stamp = calendarStampInClinicalTimeZone(new Date(Date.parse(rawValue)));\n',
    });
    assert.equal(status, 1);
    assert.ok(
      output.includes(
        '[hand-timestamp-parse] src/domain/census/probe.ts:1 — use readClinicalTimestamp() from src/utils/clinicalTimeZone.ts'
      )
    );
  });
});
