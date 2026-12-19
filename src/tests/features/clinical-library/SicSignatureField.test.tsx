// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import {
  ClinicalFormSignatureField,
  SicSignatureField,
} from '@/features/clinical-library/components/tools/forms/SicSignatureField';
import { useUserSignatureImage } from '@/hooks/useUserSignatureImage';
import type { UserSignatureAssetKind } from '@/services/user-profile/userSignatureService';

vi.mock('@/hooks/useUserSignatureImage', () => ({ useUserSignatureImage: vi.fn() }));

const Wrapper = ({ uid }: { uid: string }) => (
  <SicSignatureField signature={useDocumentSignatureSelection(uid)} />
);

describe('Clinical form signature and stamp selection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useUserSignatureImage).mockImplementation(
      (_uid, _reloadToken, _service, kind: UserSignatureAssetKind = 'signature') =>
        kind === 'stamp'
          ? { status: 'ready', url: 'blob:saved-stamp' }
          : { status: 'ready', url: 'blob:saved-signature' }
    );
    let seq = 0;
    URL.createObjectURL = vi.fn(() => `blob:local-${++seq}`);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it('uses saved signature and stamp, allows toggling each, and never persists local attachments', () => {
    const view = render(<Wrapper uid="one" />);
    expect(useUserSignatureImage).toHaveBeenCalledWith('one', 0, undefined, 'signature');
    expect(useUserSignatureImage).toHaveBeenCalledWith('one', 0, undefined, 'stamp');

    expect(
      screen.getByRole('img', { name: 'Firma seleccionada para el documento' })
    ).toHaveAttribute('src', 'blob:saved-signature');
    expect(
      screen.getByRole('img', { name: 'Timbre seleccionado para el documento' })
    ).toHaveAttribute('src', 'blob:saved-stamp');

    // Opt out of signature only
    fireEvent.click(screen.getByLabelText('Adjuntar firma al documento'));
    expect(
      screen.queryByRole('img', { name: 'Firma seleccionada para el documento' })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Timbre seleccionado para el documento' })
    ).toBeInTheDocument();

    // Attach local signature and local stamp
    fireEvent.change(screen.getByLabelText(/Adjuntar imagen de firma/), {
      target: { files: [new File(['png'], 'sig.png', { type: 'image/png' })] },
    });
    expect(
      screen.getByRole('img', { name: 'Firma seleccionada para el documento' })
    ).toHaveAttribute('src', 'blob:local-1');

    fireEvent.change(screen.getByLabelText(/Adjuntar imagen de timbre/), {
      target: { files: [new File(['png'], 'stamp.png', { type: 'image/png' })] },
    });
    expect(
      screen.getByRole('img', { name: 'Timbre seleccionado para el documento' })
    ).toHaveAttribute('src', 'blob:local-2');

    // Revert both back to saved assets and verify local URLs are revoked
    fireEvent.click(screen.getByRole('button', { name: 'Usar mi firma guardada' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-1');
    expect(
      screen.getByRole('img', { name: 'Firma seleccionada para el documento' })
    ).toHaveAttribute('src', 'blob:saved-signature');

    fireEvent.click(screen.getByRole('button', { name: 'Usar mi timbre guardado' }));
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-2');
    expect(
      screen.getByRole('img', { name: 'Timbre seleccionado para el documento' })
    ).toHaveAttribute('src', 'blob:saved-stamp');

    view.unmount();
  });

  it('surfaces failed saved reads and rejects invalid or oversized attachments for signature and stamp', () => {
    vi.mocked(useUserSignatureImage).mockReturnValue({ status: 'error', url: null });
    const DirectWrapper = ({ uid }: { uid: string }) => (
      <ClinicalFormSignatureField signature={useDocumentSignatureSelection(uid)} />
    );
    render(<DirectWrapper uid="one" />);

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent('No se pudo cargar tu firma guardada');
    expect(alerts[1]).toHaveTextContent('No se pudo cargar tu timbre guardado');

    for (const file of [
      new File(['x'], 'bad.svg', { type: 'image/svg+xml' }),
      new File([new Uint8Array(512001)], 'large.png', { type: 'image/png' }),
    ]) {
      fireEvent.change(screen.getByLabelText(/Adjuntar imagen de firma/), {
        target: { files: [file] },
      });
      fireEvent.change(screen.getByLabelText(/Adjuntar imagen de timbre/), {
        target: { files: [file] },
      });
      expect(URL.createObjectURL).not.toHaveBeenCalled();
    }
  });

  it('revokes local signature and stamp bytes on a session-keyed remount', () => {
    const view = render(<Wrapper key="one:1" uid="one" />);
    fireEvent.change(screen.getByLabelText(/Adjuntar imagen de firma/), {
      target: { files: [new File(['png'], 'sig.png', { type: 'image/png' })] },
    });
    fireEvent.change(screen.getByLabelText(/Adjuntar imagen de timbre/), {
      target: { files: [new File(['png'], 'stamp.png', { type: 'image/png' })] },
    });

    vi.mocked(useUserSignatureImage).mockReturnValue({ status: 'none', url: null });
    view.rerender(<Wrapper key="two:2" uid="two" />);

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-1');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-2');
  });
});
