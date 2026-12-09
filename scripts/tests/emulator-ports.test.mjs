import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import { EMULATOR_PORT_RANGE, isLocalPortFree, pickEmulatorPorts } from '../lib/emulatorPorts.mjs';

const offsets = (...values) => {
  const span = EMULATOR_PORT_RANGE.max - EMULATOR_PORT_RANGE.min + 1;
  let index = 0;
  return () => (values[index++ % values.length] + 0.5) / span;
};

describe('emulator port selection', () => {
  it('keeps every emulator on a distinct port below the ephemeral ranges', async () => {
    const ports = await pickEmulatorPorts(['auth', 'firestore', 'storage'], {
      isFree: async () => true,
      random: offsets(7, 7, 7, 9, 7, 9, 11),
    });

    assert.deepEqual(ports, {
      auth: EMULATOR_PORT_RANGE.min + 7,
      firestore: EMULATOR_PORT_RANGE.min + 9,
      storage: EMULATOR_PORT_RANGE.min + 11,
    });
    assert.ok(EMULATOR_PORT_RANGE.max < 32768);
  });

  it('skips ports another process already holds', async () => {
    const busy = EMULATOR_PORT_RANGE.min + 3;
    const ports = await pickEmulatorPorts(['storage'], {
      isFree: async port => port !== busy,
      random: offsets(3, 4),
    });
    assert.equal(ports.storage, EMULATOR_PORT_RANGE.min + 4);
  });

  it('fails clearly when no free port is found', async () => {
    await assert.rejects(
      pickEmulatorPorts(['storage'], { isFree: async () => false, attempts: 3 }),
      /No free storage emulator port between 20000 and 29999\./
    );
  });

  it('detects a port held by a listening server', async () => {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      assert.equal(await isLocalPortFree(port), false);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    assert.equal(await isLocalPortFree(port), true);
  });
});
