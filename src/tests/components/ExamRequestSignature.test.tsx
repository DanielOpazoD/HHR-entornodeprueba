// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ExamRequestModal } from '@/features/census/components/exam-request/ExamRequestModal';
import { AuthContext, type AuthContextType } from '@/context/AuthContext';
import { useUserSignatureEditor } from '@/hooks/useUserSignatureImage';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import type { PatientData } from '@/types/domain/patient';
import type { UserSignatureAssetKind } from '@/services/user-profile/userSignatureService';

const loadSignature = vi.hoisted(() => vi.fn());
vi.mock('@/services/user-profile/userSignatureService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/user-profile/userSignatureService')>()),
  userSignatureService: { load: loadSignature, save: vi.fn(), remove: vi.fn() },
}));
vi.mock('@/hooks/useScrollLock', () => ({ useScrollLock: () => {}, default: () => {} }));

const patient = {
  bedId: 'bed-1',
  patientName: 'Paciente Sintetico',
  rut: '11.111.111-1',
  insurance: 'Fonasa',
} as PatientData;

const renderAs = (uid: string | null) =>
  render(
    <AuthContext.Provider
      value={{ currentUser: uid ? { uid } : null } as unknown as AuthContextType}
    >
      <ExamRequestModal isOpen={true} onClose={vi.fn()} patient={patient} />
    </AuthContext.Provider>
  );

/** The FIRMA row of the printed form: its label and the line next to it. */
const signatureRow = () => screen.getByText('FIRMA:').parentElement as HTMLElement;

describe('Lab request signature and stamp', () => {
  const createObjectURL = vi.fn();
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    let count = 0;
    createObjectURL.mockImplementation(() => `blob:activo-${++count}`);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  });
  afterEach(() => {
    cleanup();
  });

  it("prints the signed-in person's own signature and stamp on the FIRMA line and allows toggling each", async () => {
    loadSignature.mockImplementation(
      async (_uid: string, kind: UserSignatureAssetKind = 'signature') =>
        new Blob([kind], { type: 'image/png' })
    );
    renderAs('firmante-1');

    const sigImg = await within(signatureRow()).findByRole('img', { name: 'Firma' });
    const stampImg = await within(signatureRow()).findByRole('img', { name: 'Timbre' });
    expect(sigImg).toHaveAttribute('src', 'blob:activo-1');
    expect(stampImg).toHaveAttribute('src', 'blob:activo-2');
    expect(loadSignature).toHaveBeenCalledWith('firmante-1', 'signature');
    expect(loadSignature).toHaveBeenCalledWith('firmante-1', 'stamp');

    // Toggle stamp off while keeping signature
    fireEvent.click(screen.getByRole('checkbox', { name: /Timbre/ }));
    expect(within(signatureRow()).queryByRole('img', { name: 'Timbre' })).not.toBeInTheDocument();
    expect(within(signatureRow()).getByRole('img', { name: 'Firma' })).toBeInTheDocument();

    // Toggle signature off too
    fireEvent.click(screen.getByRole('checkbox', { name: /Firma/ }));
    expect(within(signatureRow()).queryByRole('img')).not.toBeInTheDocument();
  });

  it('refreshes only the changed asset in both the editor and the open order', async () => {
    loadSignature.mockResolvedValue(new Blob(['asset'], { type: 'image/png' }));
    renderAs('firmante-1');
    const { result } = renderHook(() => useUserSignatureEditor('firmante-1'));
    await waitFor(() => expect(result.current.stamp.status).toBe('ready'));
    const stamp = within(signatureRow()).getByRole('img', { name: 'Timbre' }).getAttribute('src');
    const signature = result.current.signature.url;
    loadSignature.mockClear();

    await act(async () => {
      result.current.saveAsset(
        'signature',
        new File(['update'], 'firma.png', { type: 'image/png' })
      );
    });
    expect(loadSignature).toHaveBeenCalledTimes(2);
    expect(result.current.signature.status).toBe('ready');
    expect(result.current.signature.url).not.toBe(signature);
    expect(within(signatureRow()).getByRole('img', { name: 'Timbre' })).toHaveAttribute(
      'src',
      stamp
    );
  });

  it('leaves the line blank when the person has neither signature nor stamp, or nobody is signed in', async () => {
    loadSignature.mockResolvedValue(null);
    renderAs('sin-firma');
    await waitFor(() => expect(loadSignature).toHaveBeenCalledWith('sin-firma', 'signature'));
    await waitFor(() => expect(loadSignature).toHaveBeenCalledWith('sin-firma', 'stamp'));
    expect(within(signatureRow()).queryByRole('img')).not.toBeInTheDocument();
    cleanup();

    const callsBeforeLogout = loadSignature.mock.calls.length;
    renderAs(null);
    expect(within(signatureRow()).queryByRole('img')).not.toBeInTheDocument();
    expect(loadSignature).toHaveBeenCalledTimes(callsBeforeLogout);
  });

  it('says so when signature or stamp cannot be read, lets the clinician retry, and disables Print while loading', async () => {
    const resolvers: Array<(value: Blob | null) => void> = [];
    loadSignature.mockImplementation(
      () =>
        new Promise<Blob | null>(resolve => {
          resolvers.push(resolve);
        })
    );
    renderAs('firmante-1');

    const printBtn = screen.getByRole('button', { name: /Cargando firma/i });
    expect(printBtn).toBeDisabled();
    act(() => {
      resolvers.forEach(resolve => resolve(null));
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Imprimir' })).not.toBeDisabled()
    );
    cleanup();

    loadSignature
      .mockRejectedValueOnce({ code: 'storage/unknown' })
      .mockRejectedValueOnce({ code: 'storage/unknown' })
      .mockResolvedValue(new Blob(['sig'], { type: 'image/png' }));
    renderAs('firmante-1');

    expect(await screen.findByRole('status')).toHaveTextContent('No se pudo cargar su firma');
    expect(within(signatureRow()).queryByRole('img')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await within(signatureRow()).findByRole('img', { name: 'Firma' })).toBeInTheDocument();
  });

  it('forgets signature and stamp as soon as the session changes, and revokes both URLs', async () => {
    loadSignature
      .mockResolvedValueOnce(new Blob(['sig'], { type: 'image/png' }))
      .mockResolvedValueOnce(new Blob(['stamp'], { type: 'image/png' }))
      .mockReturnValue(new Promise(() => {}));
    renderAs('firmante-1');
    await within(signatureRow()).findByRole('img', { name: 'Firma' });
    await within(signatureRow()).findByRole('img', { name: 'Timbre' });

    act(() => setSessionGeneration(`gen-${Date.now()}`));

    expect(within(signatureRow()).queryByRole('img')).not.toBeInTheDocument();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:activo-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:activo-2');
  });
});
