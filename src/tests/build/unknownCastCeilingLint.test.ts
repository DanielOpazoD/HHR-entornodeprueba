import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const RULE = 'types/unknown-cast-ceiling';
const eslint = new ESLint({ cwd: process.cwd() });

const messages = async (code: string, filePath: string) =>
  (await eslint.lintText(code, { filePath }))[0].messages.filter(
    message => message.ruleId === RULE
  );

describe('production files never add an `as unknown as`', () => {
  it.each([
    'export const toNumber = (value: string) => value as unknown as number;',
    'export const toNumber = (value: string) => <number>(<unknown>value);',
  ])('rejects double cast in production code and names the fix: %s', async code => {
    const [message] = await messages(code, 'src/services/storage/newProbe.ts');
    expect(message?.message).toContain('«as unknown as» convierte cualquier valor');
    expect(message?.message).toContain('un solo `as` si TypeScript lo acepta');
  });

  it('accepts a single checked cast and a cast to unknown alone', async () => {
    expect(
      await messages(
        'export const read = (value: object) => [value as Record<string, unknown>, value as unknown];',
        'src/services/storage/newProbe.ts'
      )
    ).toEqual([]);
  });

  it('applies to production source only', async () => {
    const cast = 'export const toNumber = (value: string) => value as unknown as number;';
    expect(await messages(cast, 'src/tests/probe.test.ts')).toEqual([]);
    expect(await messages(cast, 'src/services/storage/probe.test.ts')).toEqual([]);
  });
});

describe('production files never use `as never`', () => {
  const NEVER_RULE = 'types/no-never-cast';
  const neverMessages = async (code: string, filePath: string) =>
    (await eslint.lintText(code, { filePath }))[0].messages.filter(
      message => message.ruleId === NEVER_RULE
    );

  it.each(['export const value = ({} as never);', 'export const value = <never>{};'])(
    'rejects %s in production source and names the fix',
    async code => {
      const [srcMessage] = await neverMessages(code, 'src/services/storage/newProbe.ts');
      expect(srcMessage?.message).toContain('«as never» evita la comprobación de tipos');
      expect(srcMessage?.message).toContain('Modela el tipo real');

      const [netlifyMessage] = await neverMessages(code, 'netlify/functions/newProbe.ts');
      expect(netlifyMessage?.message).toContain('«as never» evita la comprobación de tipos');
    }
  );

  it('allows normal types and `never` annotations that are not casts', async () => {
    expect(
      await neverMessages(
        'export const fail = (): never => { throw new Error("boom"); };',
        'src/services/storage/newProbe.ts'
      )
    ).toEqual([]);
  });

  it('applies to production source only', async () => {
    const cast = 'export const value = ({} as never);';
    expect(await neverMessages(cast, 'src/tests/probe.test.ts')).toEqual([]);
    expect(await neverMessages(cast, 'src/services/storage/probe.test.ts')).toEqual([]);
  });
});

describe('tests never build a day through `as unknown as`', () => {
  const restricted = async (code: string) =>
    (
      await eslint.lintText(
        `import type { DailyRecord } from '@/types/domain/dailyRecord';\n${code}`,
        {
          filePath: 'src/tests/probe.test.ts',
        }
      )
    )[0].messages.filter(message => message.ruleId === 'no-restricted-syntax');

  it.each([
    'export const day = { date: "2026-01-01" } as unknown as DailyRecord;',
    'export const days = [] as unknown as DailyRecord[];',
    "export const bed = { bedId: 'R1' } as unknown as DailyRecord['beds'][string];",
  ])('rejects %s and names the factory and the stored-shape helper', async code => {
    const [message] = await restricted(code);
    expect(message?.message).toContain('DataFactory.createMockDailyRecord');
    expect(message?.message).toContain('asStoredDailyRecordShape');
  });

  it('accepts a checked day and other double casts', async () => {
    expect(
      await restricted(
        'export const a = { date: "2026-01-01" } as Partial<DailyRecord>;\nexport const b = 1 as unknown as string;'
      )
    ).toEqual([]);
  });
});
