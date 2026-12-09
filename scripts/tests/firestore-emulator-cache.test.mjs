import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  prepareEmulatorArtifact,
  verifyEmulatorArtifact,
} from '../setup-firestore-emulator-cache.mjs';

const roots = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

const fixture = (content = Buffer.from('pinned emulator')) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hhr-emulator-cache-'));
  roots.push(root);
  const details = {
    downloadPath: path.join(root, 'firestore.jar'),
    opts: {
      expectedSize: content.length,
      expectedChecksum: crypto.createHash('md5').update(content).digest('hex'),
      expectedChecksumSHA256: crypto.createHash('sha256').update(content).digest('hex'),
      skipChecksumAndSize: false,
    },
  };
  return { content, details };
};

describe('setup-firestore-emulator-cache', () => {
  it('reuses valid bytes without downloading or trusting a cache-hit flag', async () => {
    const { content, details } = fixture();
    fs.writeFileSync(details.downloadPath, content);
    let calls = 0;
    const download = () => {
      calls += 1;
    };
    assert.equal(await prepareEmulatorArtifact({ details, download }), 'verified-cache');
    assert.equal(calls, 0);
  });

  for (const kind of ['missing', 'truncated', 'same-size corruption']) {
    it(`repairs ${kind} cache bytes with a verified download`, async () => {
      const { content, details } = fixture();
      if (kind !== 'missing') {
        fs.writeFileSync(
          details.downloadPath,
          kind === 'truncated' ? content.subarray(1) : Buffer.alloc(content.length)
        );
      }
      assert.equal(await verifyEmulatorArtifact(details), false);
      let calls = 0;
      const download = () => {
        calls += 1;
        fs.writeFileSync(details.downloadPath, content);
      };
      assert.equal(await prepareEmulatorArtifact({ details, download }), 'verified-download');
      assert.equal(calls, 1);
      assert.equal(await verifyEmulatorArtifact(details), true);
    });
  }

  it('rejects wrong SHA-256 even when size and MD5 match', async () => {
    const { content, details } = fixture();
    fs.writeFileSync(details.downloadPath, content);
    details.opts.expectedChecksumSHA256 = 'f'.repeat(64);
    assert.equal(await verifyEmulatorArtifact(details), false);
  });

  it('preserves leading-zero digest values used by Firebase metadata', async () => {
    let content = Buffer.from('candidate-0');
    let index = 0;
    while (!crypto.createHash('sha256').update(content).digest('hex').startsWith('0'))
      content = Buffer.from(`candidate-${++index}`);
    const { details } = fixture(content);
    details.opts.expectedChecksumSHA256 = details.opts.expectedChecksumSHA256.replace(/^0+/, '');
    fs.writeFileSync(details.downloadPath, content);
    assert.equal(await verifyEmulatorArtifact(details), true);
  });

  for (const kind of ['skip-verification', 'missing-sha256', 'missing-md5', 'invalid-size']) {
    it(`rejects unpinned metadata: ${kind}`, async () => {
      const { details } = fixture();
      if (kind === 'skip-verification') details.opts.skipChecksumAndSize = true;
      if (kind === 'missing-sha256') details.opts.expectedChecksumSHA256 = '';
      if (kind === 'missing-md5') details.opts.expectedChecksum = '';
      if (kind === 'invalid-size') details.opts.expectedSize = 0;
      let calls = 0;
      await assert.rejects(
        prepareEmulatorArtifact({
          details,
          download: () => {
            calls += 1;
          },
        }),
        /pinned/
      );
      assert.equal(calls, 0);
    });
  }

  it('fails if downloading throws or returns invalid bytes', async () => {
    const { details } = fixture();
    await assert.rejects(
      prepareEmulatorArtifact({
        details,
        download: () => {
          throw Error('download failed');
        },
      }),
      /download failed/
    );
    await assert.rejects(
      prepareEmulatorArtifact({
        details,
        download: () => fs.writeFileSync(details.downloadPath, 'wrong'),
      }),
      /integrity verification/
    );
  });

  it('replaces symlinks without changing their target', async () => {
    const { content, details } = fixture();
    const target = `${details.downloadPath}.external`;
    fs.writeFileSync(target, content);
    fs.symlinkSync(target, details.downloadPath);
    assert.equal(await verifyEmulatorArtifact(details), false);
    await prepareEmulatorArtifact({
      details,
      download: () => fs.writeFileSync(details.downloadPath, content),
    });
    assert.equal(fs.lstatSync(details.downloadPath).isSymbolicLink(), false);
    assert.deepEqual(fs.readFileSync(target), content);
  });
});
