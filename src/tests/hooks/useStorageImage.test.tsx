// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useStorageImage } from '@/hooks/useStorageImage';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

const source = 'gs://hhr-pruebas.appspot.com/reminders/hhr/aviso/a.png?v=1';
const blob = new Blob(['image'], { type: 'image/png' });

afterEach(() => {
  setSessionGeneration(null);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('retira la imagen al cambiar de sesión e ignora lecturas que terminan después', async () => {
  const createObjectURL = vi.fn(() => 'blob:local');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    }
  );
  let finish!: (image: Blob) => void;
  const load = vi
    .fn<() => Promise<Blob>>()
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
    (value: string) => useStorageImage(value, 'reminders', load),
    { initialProps: source }
  );
  await waitFor(() => expect(result.current.url).toBe('blob:local'));
  act(() => setSessionGeneration('other-session'));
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
