import { expect, it, vi } from 'vitest';
import { attachIndexedDbWarningBindings } from '@/services/storage/indexeddb/indexedDbRecovery';

it('reports a blocked database and a real unexpected close once per recovery', () => {
  const events = new Map<string, () => void>();
  const recordNotice = vi.fn();
  let usingMemory = true;
  attachIndexedDbWarningBindings(
    { on: (event, handler) => events.set(event, handler) },
    () => usingMemory,
    new Set(),
    recordNotice
  );
  events.get('close')!();
  events.get('blocked')!();
  events.get('blocked')!();
  expect(recordNotice.mock.calls.map(([operation]) => operation)).toEqual(['indexeddb_blocked']);
  usingMemory = false;
  events.get('close')!();
  events.get('close')!();
  expect(recordNotice.mock.calls.map(([operation]) => operation)).toEqual([
    'indexeddb_blocked',
    'indexeddb_unexpected_close',
  ]);
});
