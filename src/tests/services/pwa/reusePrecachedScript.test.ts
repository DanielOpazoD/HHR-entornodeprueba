// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { reusePrecachedScript } from '@/services/pwa/reusePrecachedScript';

afterEach(() => vi.unstubAllGlobals());

const expected = 'import "./a-12345678.js";import("./b-abcdefgh.js")';
const previous = 'import "./a-00000000.js";import("./b-11111111.js")';

const setup = (code: string, collision = false) => {
  const entry = {
    url: 'assets/census-12345678.js',
    references: ['12345678', 'abcdefgh'],
    integrity: 'sha256-' + createHash('sha256').update(expected).digest('base64'),
  };
  const put = vi.fn();
  const open = vi.fn(async () => ({
    keys: async () => [
      ...(collision ? [new Request('https://example.org/assets/census-aaaaaaaa.js')] : []),
      new Request('https://example.org/assets/census-00000000.js'),
    ],
    match: async (old: Request) =>
      new Response(old.url.endsWith('aaaaaaaa.js') ? code + ' /* different */' : code),
    put,
  }));
  vi.stubGlobal('caches', { open });
  const match = reusePrecachedScript([entry]).cachedResponseWillBeUsed!;
  const request = new Request('https://example.org/' + entry.url);
  const lookup = (type = 'install', cachedResponse?: Response) =>
    match({ event: { type }, request, cacheName: 'precache', cachedResponse } as Parameters<
      typeof match
    >[0]);
  return { lookup, open, put, request };
};

it('reuses only the byte-exact new script under its new URL', async () => {
  const { lookup, put, request } = setup(previous);
  const response = await lookup();
  expect(response && (await response.text())).toBe(expected);
  expect(put).toHaveBeenCalledWith(request, expect.any(Response));
  expect(await put.mock.calls[0][1].text()).toBe(expected);
});

it.each([previous + ' changed', '', 'import "./a-00000000.js"'])(
  'leaves changed or incomplete code to Workbox (%#)',
  async code => {
    const { lookup, put } = setup(code);
    expect(await lookup()).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  }
);

it('checks existing scripts only during installation and leaves valid bodies readable', async () => {
  const { lookup, open } = setup(previous);
  const hit = new Response('hit');
  expect(await lookup('fetch', hit)).toBe(hit);
  expect(await lookup('install', hit)).toBeUndefined();
  const valid = new Response(expected);
  expect(await lookup('install', valid)).toBe(valid);
  expect(await valid.text()).toBe(expected);
  expect(open).not.toHaveBeenCalled();
});

it('checks the next file with the same stem but only accepts an exact digest', async () => {
  const { lookup, put } = setup(previous, true);
  const hit = await lookup();
  expect(hit && (await hit.text())).toBe(expected);
  expect(put).toHaveBeenCalledOnce();
});

it('opens the install cache once across lookups and retries a failed open', async () => {
  const { lookup, open } = setup(previous);
  open.mockRejectedValueOnce(new Error('storage'));
  expect(await lookup()).toBeUndefined();
  const results = await Promise.all([lookup(), lookup()]);
  expect(results.every(Boolean)).toBe(true);
  expect(open).toHaveBeenCalledTimes(2);
});
