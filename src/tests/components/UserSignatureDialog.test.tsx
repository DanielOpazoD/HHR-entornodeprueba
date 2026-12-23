// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import UserSignatureDialog from '@/components/layout/UserSignatureDialog';
import type {
  UserSignatureAssetKind,
  UserSignatureService,
} from '@/services/user-profile/userSignatureService';

vi.mock('@/hooks/useScrollLock', () => ({ useScrollLock: () => {}, default: () => {} }));

const service = {
  load: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
};

const pickSignature = (file: File) =>
  fireEvent.change(screen.getByLabelText('Imagen de la firma'), { target: { files: [file] } });

const pickStamp = (file: File) =>
  fireEvent.change(screen.getByLabelText('Imagen del timbre'), { target: { files: [file] } });

describe('UserSignatureDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    let seq = 0;
    URL.createObjectURL = vi.fn(() => `blob:vista-previa-${++seq}`);
    URL.revokeObjectURL = vi.fn();
    service.save.mockResolvedValue(undefined);
    service.remove.mockResolvedValue(undefined);
  });
  afterEach(() => {
    cleanup();
  });

  const renderDialog = () =>
    render(
      <UserSignatureDialog
        uid="uid-1"
        onClose={vi.fn()}
        service={service as unknown as UserSignatureService}
      />
    );

  it('frames the shared signature panel as its own dialog and closes from Listo', async () => {
    service.load.mockResolvedValue(null);
    const onClose = vi.fn();
    render(
      <UserSignatureDialog
        uid="uid-1"
        onClose={onClose}
        service={service as unknown as UserSignatureService}
      />
    );

    const dialog = screen.getByTestId('user-signature-dialog');
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveAccessibleName('Mi firma y timbre');
    expect(within(dialog).getByTestId('user-signature-panel')).toBeInTheDocument();
    await screen.findByText('Aún no tiene una firma guardada.');

    fireEvent.click(screen.getByRole('button', { name: 'Listo' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('refuses invalid file types or files over 500 KB for both signature and stamp without uploading', async () => {
    service.load.mockResolvedValue(null);
    renderDialog();
    expect(await screen.findByText('Aún no tiene una firma guardada.')).toBeInTheDocument();
    expect(await screen.findByText('Aún no tiene un timbre guardado.')).toBeInTheDocument();

    pickSignature(new File(['<svg/>'], 'firma.svg', { type: 'image/svg+xml' }));
    expect(screen.getByRole('alert')).toHaveTextContent('PNG, JPG o WEBP');
    pickSignature(new File([new Uint8Array(500 * 1024 + 1)], 'firma.png', { type: 'image/png' }));
    expect(screen.getByRole('alert')).toHaveTextContent('500 KB');

    pickStamp(new File(['gif'], 'timbre.gif', { type: 'image/gif' }));
    expect(screen.getAllByRole('alert')[1]).toHaveTextContent('El timbre debe ser una imagen');
    pickStamp(new File([new Uint8Array(500 * 1024 + 1)], 'timbre.png', { type: 'image/png' }));
    expect(screen.getAllByRole('alert')[1]).toHaveTextContent('timbre supera el límite de 500 KB');
    expect(service.save).not.toHaveBeenCalled();
  });

  it('uploads valid signature and stamp independently and shows combined document preview', async () => {
    const store = new Map<UserSignatureAssetKind, Blob>();
    service.load.mockImplementation(
      async (_uid: string, kind: UserSignatureAssetKind = 'signature') => store.get(kind) ?? null
    );
    service.save.mockImplementation(
      async (_uid: string, file: File, kind: UserSignatureAssetKind = 'signature') => {
        store.set(kind, file);
      }
    );

    renderDialog();
    await screen.findByText('Aún no tiene una firma guardada.');
    await screen.findByText('Aún no tiene un timbre guardado.');

    const sigFile = new File(['png'], 'firma.png', { type: 'image/png' });
    pickSignature(sigFile);
    expect(
      await screen.findByRole('img', { name: 'Vista previa de mi firma' })
    ).toBeInTheDocument();
    expect(service.save).toHaveBeenCalledWith('uid-1', sigFile, 'signature');

    const stampFile = new File(['webp'], 'timbre.webp', { type: 'image/webp' });
    pickStamp(stampFile);
    expect(
      await screen.findByRole('img', { name: 'Vista previa de mi timbre' })
    ).toBeInTheDocument();
    expect(service.save).toHaveBeenCalledWith('uid-1', stampFile, 'stamp');

    expect(screen.getByTestId('signature-stamp-combined-preview')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Reemplazar/ })).toHaveLength(2);
  });

  it('does not show a failed upload as saved', async () => {
    service.load.mockResolvedValue(null);
    service.save.mockRejectedValue(new Error('network'));
    renderDialog();
    await screen.findByText('Aún no tiene una firma guardada.');

    pickSignature(new File(['png'], 'firma.png', { type: 'image/png' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo guardar la firma.');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('deletes signature and stamp independently', async () => {
    const store = new Map<UserSignatureAssetKind, Blob>([
      ['signature', new Blob(['sig'], { type: 'image/png' })],
      ['stamp', new Blob(['stamp'], { type: 'image/png' })],
    ]);
    service.load.mockImplementation(
      async (_uid: string, kind: UserSignatureAssetKind = 'signature') => store.get(kind) ?? null
    );
    service.remove.mockImplementation(
      async (_uid: string, kind: UserSignatureAssetKind = 'signature') => {
        store.delete(kind);
      }
    );

    renderDialog();
    await screen.findByRole('img', { name: 'Vista previa de mi firma' });
    await screen.findByRole('img', { name: 'Vista previa de mi timbre' });

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar firma' }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith('uid-1', 'signature'));
    expect(await screen.findByText('Aún no tiene una firma guardada.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Vista previa de mi timbre' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar timbre' }));
    await waitFor(() => expect(service.remove).toHaveBeenCalledWith('uid-1', 'stamp'));
    expect(await screen.findByText('Aún no tiene un timbre guardado.')).toBeInTheDocument();
  });
});
