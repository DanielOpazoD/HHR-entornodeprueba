// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useStorageImage } from '@/hooks/useStorageImage';
import { readImage } from '@/services/storage/storageImageSource';

const session = vi.hoisted(() => ({ epoch: 1 }));
vi.mock('@/hooks/useSessionEpoch', () => ({ useSessionEpoch: () => session.epoch }));
vi.mock('@/services/storage/storageImageSource', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/storageImageSource')>()),
  readImage: vi.fn(),
}));

const source = 'gs://hhr-pruebas.appspot.com/reminders/hhr/aviso/a.png?v=1';
const blob = new Blob(['image'], { type: 'image/png' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('retira la imagen al cambiar de sesión e ignora lecturas que terminan después', async () => {
  const createObjectURL = vi.fn(() => 'blob:local');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    }
  );
  let finish!: (image: Blob) => void;
  vi.mocked(readImage)
    .mockResolvedValueOnce(blob)
    .mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    )
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(blob);
  const { result, rerender, unmount } = renderHook(
    (value: string) => useStorageImage(value, 'reminders'),
    { initialProps: source }
  );
  await waitFor(() => expect(result.current.url).toBe('blob:local'));
  session.epoch++;
  rerender(source);
  expect(result.current.url).toBe('');
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:local');
  rerender(source + '2');
  await waitFor(() => expect(result.current.failed).toBe(true));
  await act(async () => finish(blob));
  expect(result.current.url).toBe('');
  expect(createObjectURL).toHaveBeenCalledTimes(1);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.url).toBe('blob:local'));
  unmount();
  expect(revokeObjectURL).toHaveBeenCalledTimes(2);
});
