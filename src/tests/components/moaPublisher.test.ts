import { exportCatalog, serializeCatalog } from '../../../scripts/moa/publish-catalog.mjs';
import { moaScenes } from '@/features/census/components/moa/MoaSequence';
import { parseMoaCatalog } from '@/features/census/components/moa/moaCatalog';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

describe('moaPublisher', () => {
  let root: string;
  let scene: Record<string, unknown>;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'moa-contract-'));
    const pixels = Buffer.alloc(1728 * 168 * 4, 255);
    pixels[3] = 0;
    await sharp(pixels, { raw: { width: 1728, height: 168, channels: 4 } })
      .png()
      .toFile(path.join(root, 'atlas.png'));
    scene = {
      id: 'test',
      title: 'Moa',
      category: 'Tests',
      status: 'approved',
      src: 'atlas.png',
      frames: 6,
      durations: [500, 500, 500, 500, 500, 500],
      cycles: 1,
      still: 0,
    };
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });
  async function run() {
    await fs.writeFile(path.join(root, 'scenes.json'), JSON.stringify([scene]));
    return exportCatalog(root, path.join(root, 'export'));
  }
  describe('Moa publication validation', () => {
    it('counts the trailing newline at the exact UTF-8 publication limit', () => {
      const overhead = Buffer.byteLength(JSON.stringify({ pad: '' }));
      const pad = 'x'.repeat(512 * 1024 - overhead - 1);
      expect(Buffer.byteLength(serializeCatalog({ pad }))).toBe(512 * 1024);
      expect(() => serializeCatalog({ pad: pad + 'x' })).toThrow('512 KiB');
    });
    it('exports content-addressed inert data accepted by the actual application contract', async () => {
      const catalog = parseMoaCatalog(await run());
      expect(catalog.scenes).toHaveLength(1);
      const first = catalog.scenes[0];
      expect((await fs.stat(path.join(root, 'export', 'assets', first.sha256 + '.png'))).size).toBe(
        first.bytes
      );
      expect(catalog.scenes[0]).not.toHaveProperty('src');
      expect(catalog.scenes[0]).not.toHaveProperty('status');
      expect((await run()).version).toBe(catalog.version);
    });
    it.each([
      ['id', 123],
      ['status', 'draft'],
      ['frames', 7],
      ['cycles', 20],
      ['durations', [1]],
      ['frameSize', [1024, 1024]],
      ['sha256', 'wrong'],
      ['still', 9],
    ])('rejects invalid %s before publication', async (key, value) => {
      scene[key as string] = value;
      await expect(run()).rejects.toThrow();
    });
    it('rejects a symlink that escapes the source checkout', async () => {
      await fs.symlink('/etc/hosts', path.join(root, 'outside.png'));
      scene.src = 'outside.png';
      await expect(run()).rejects.toThrow('escapes');
    });
    it('rejects an empty transparent atlas', async () => {
      await sharp({
        create: {
          width: 1728,
          height: 168,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .png()
        .toFile(path.join(root, 'atlas.png'));
      await expect(run()).rejects.toThrow('empty/opaque');
    });
  });
});

describe('moaSceneAssets', () => {
  describe('Moa illustrated scene assets', () => {
    it('provides six distinct transparent retina frames per scene within a bounded payload', async () => {
      let totalBytes = 0;
      for (const scene of moaScenes) {
        const file = `public/images/moa/moa-${scene}-v2.webp`;
        const bytes = (await fs.stat(file)).size;
        totalBytes += bytes;
        expect(bytes, scene).toBeLessThan(100_000);
        const metadata = await sharp(file).metadata();
        expect([metadata.width, metadata.height, metadata.hasAlpha], scene).toEqual([
          1728,
          168,
          true,
        ]);
        const frames = new Set<string>();
        for (let index = 0; index < 6; index++) {
          const frame = sharp(file).extract({ left: index * 288, top: 0, width: 288, height: 168 });
          const stats = await frame.clone().stats();
          const alpha = stats.channels[3];
          expect(alpha.min, `${scene}:${index} transparent margin`).toBe(0);
          expect(alpha.max, `${scene}:${index} visible artwork`).toBeGreaterThan(200);
          frames.add(
            crypto
              .createHash('sha256')
              .update(await frame.raw().toBuffer())
              .digest('hex')
          );
        }
        expect(frames.size, scene).toBe(6);
      }
      expect(totalBytes).toBeLessThan(1.2 * 1024 * 1024);
    });
  });
});
