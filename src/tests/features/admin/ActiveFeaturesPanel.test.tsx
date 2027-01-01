// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as AuthContextModule from '@/context/AuthContext';
import { UIProvider } from '@/context/UIContext';
import { DEFAULT_ACTIVE_FEATURES_POLICY } from '@/shared/access/activeFeaturesPolicy';
import {
  ACTIVE_FEATURES_STORAGE_KEY,
  resetActiveFeaturesPolicyStoreForTests,
} from '@/services/storage/activeFeaturesStore';
import * as activeFeaturesPolicyService from '@/services/storage/activeFeaturesPolicyService';
import { ActiveFeaturesPanel } from '@/features/admin/components/ActiveFeaturesPanel';

const renderPanel = (role: string = 'admin') => {
  vi.spyOn(AuthContextModule, 'useAuth').mockReturnValue({
    role,
    authorizedUser: { uid: 'admin-uid-1', email: 'admin@hhr.local' },
  } as unknown as AuthContextModule.AuthContextType);
  return render(
    <UIProvider>
      <ActiveFeaturesPanel />
    </UIProvider>
  );
};

beforeEach(() => {
  window.localStorage.removeItem(ACTIVE_FEATURES_STORAGE_KEY);
  resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ActiveFeaturesPanel', () => {
  it('does not render for non-admin roles', () => {
    vi.spyOn(activeFeaturesPolicyService, 'subscribeToActiveFeaturesPolicy').mockReturnValue(
      () => {}
    );
    renderPanel('nurse_hospital');
    expect(screen.queryByRole('heading', { name: 'Funciones activas' })).toBeNull();
  });

  it('promotes a hidden feature to Solo admin and publishes the revision', async () => {
    vi.spyOn(activeFeaturesPolicyService, 'subscribeToActiveFeaturesPolicy').mockImplementation(
      cb => {
        cb?.(DEFAULT_ACTIVE_FEATURES_POLICY);
        return () => {};
      }
    );
    const saveSpy = vi
      .spyOn(activeFeaturesPolicyService, 'saveActiveFeaturesPolicy')
      .mockResolvedValue({
        schemaVersion: 1,
        revision: 1,
        features: {
          clinicalExplorer: 'hidden',
          documentScanner: 'admin',
          woundCare: 'hidden',
          transferPaperwork: 'active',
        },
        updatedAt: '2026-12-31T12:00:00.000Z',
      });

    renderPanel('admin');
    const publishBtn = screen.getByRole('button', { name: /Publicar cambios/i });
    expect(publishBtn).toBeDisabled();

    const scannerGroup = screen.getByRole('radiogroup', {
      name: 'Estado de Escáner de documentos',
    });
    fireEvent.click(scannerGroup.querySelectorAll('[role="radio"]')[1]);
    expect(publishBtn).toBeEnabled();

    fireEvent.click(publishBtn);
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(
        {
          clinicalExplorer: 'hidden',
          documentScanner: 'admin',
          woundCare: 'hidden',
          transferPaperwork: 'active',
        },
        'admin-uid-1',
        0
      )
    );
    expect(await screen.findByText('v1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Bandeja pendientes/i })).toHaveAttribute(
      'href',
      '/documentos/pendientes'
    );
    expect(await screen.findByText('Funciones activas actualizadas')).toBeInTheDocument();
  });

  it('disables stage toggles while saving and surfaces optimistic revision conflicts cleanly', async () => {
    vi.spyOn(activeFeaturesPolicyService, 'subscribeToActiveFeaturesPolicy').mockImplementation(
      cb => {
        cb?.(DEFAULT_ACTIVE_FEATURES_POLICY);
        return () => {};
      }
    );
    let rejectSave!: (reason?: unknown) => void;
    vi.spyOn(activeFeaturesPolicyService, 'saveActiveFeaturesPolicy').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        })
    );

    renderPanel('admin');
    const explorerGroup = screen.getByRole('radiogroup', {
      name: 'Estado de Explorador clínico',
    });
    const radios = explorerGroup.querySelectorAll('[role="radio"]');
    fireEvent.click(radios[2]);
    fireEvent.click(screen.getByRole('button', { name: /Publicar cambios/i }));

    radios.forEach(radio => expect(radio).toBeDisabled());

    rejectSave(new activeFeaturesPolicyService.ActiveFeaturesConflictError());
    expect(await screen.findByText('Configuración modificada en otra sesión')).toBeInTheDocument();
  });

  it('keeps the original draft base revision when another admin publishes while a draft is dirty', async () => {
    let emitPolicy!: (policy: typeof DEFAULT_ACTIVE_FEATURES_POLICY) => void;
    vi.spyOn(activeFeaturesPolicyService, 'subscribeToActiveFeaturesPolicy').mockImplementation(
      cb => {
        emitPolicy = next => cb?.(next);
        cb?.({
          schemaVersion: 1,
          revision: 1,
          features: {
            clinicalExplorer: 'hidden',
            documentScanner: 'admin',
            woundCare: 'hidden',
            transferPaperwork: 'active',
          },
        });
        return () => {};
      }
    );
    const saveSpy = vi
      .spyOn(activeFeaturesPolicyService, 'saveActiveFeaturesPolicy')
      .mockRejectedValue(new activeFeaturesPolicyService.ActiveFeaturesConflictError());

    renderPanel('admin');
    const explorerGroup = screen.getByRole('radiogroup', {
      name: 'Estado de Explorador clínico',
    });
    fireEvent.click(explorerGroup.querySelectorAll('[role="radio"]')[2]);

    // Another admin publishes v2 hiding documentScanner while this draft is dirty.
    const remoteV2 = {
      schemaVersion: 1 as const,
      revision: 2,
      features: {
        clinicalExplorer: 'hidden' as const,
        documentScanner: 'hidden' as const,
        woundCare: 'hidden' as const,
        transferPaperwork: 'active' as const,
      },
    };
    resetActiveFeaturesPolicyStoreForTests(remoteV2);
    act(() => {
      emitPolicy(remoteV2);
    });

    fireEvent.click(screen.getByRole('button', { name: /Publicar cambios/i }));
    await waitFor(() =>
      expect(saveSpy).toHaveBeenCalledWith(
        {
          clinicalExplorer: 'active',
          documentScanner: 'admin',
          woundCare: 'hidden',
          transferPaperwork: 'active',
        },
        'admin-uid-1',
        1
      )
    );
    expect(await screen.findByText('Configuración modificada en otra sesión')).toBeInTheDocument();
    expect(screen.getByText('v2')).toBeInTheDocument();
  });
});
