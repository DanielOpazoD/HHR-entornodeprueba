// @vitest-environment jsdom
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StaffContext, useStaffContext, type StaffContextType } from '@/context/StaffContext';
import {
  DeferredStaffProvider,
  type StaffProviderComponent,
} from '@/context/DeferredStaffProvider';

vi.unmock('@/context/StaffContext');

const createDeferredLoader = () => {
  let resolveLoader!: (component: StaffProviderComponent) => void;
  let rejectLoader!: (error: Error) => void;
  const loader = vi.fn(
    () =>
      new Promise<StaffProviderComponent>((resolve, reject) => {
        resolveLoader = resolve;
        rejectLoader = reject;
      })
  );
  return {
    loader,
    resolveLoader: (c: StaffProviderComponent) => resolveLoader(c),
    rejectLoader: (e: Error) => rejectLoader(e),
  };
};

const FakeStaffProvider: StaffProviderComponent = ({ children }) => {
  const [showNurseManager, setShowNurseManager] = useState(false);
  const [showTensManager, setShowTensManager] = useState(false);
  const value = useMemo<StaffContextType>(
    () => ({
      staffIdentities: [],
      nursesList: ['Enfermera Sintética'],
      setNursesList: vi.fn(),
      nursesLoading: false,
      tensList: ['TENS Sintético'],
      setTensList: vi.fn(),
      tensLoading: false,
      professionalsCatalog: [{ name: 'Médico Sintético', phone: '' }],
      setProfessionalsCatalog: vi.fn(),
      professionalsLoading: false,
      showNurseManager,
      setShowNurseManager,
      showTensManager,
      setShowTensManager,
    }),
    [showNurseManager, showTensManager]
  );
  return <StaffContext.Provider value={value}>{children}</StaffContext.Provider>;
};

describe('DeferredStaffProvider', () => {
  it('renders children immediately in loading state and bridges the loaded provider without remounting children', async () => {
    const { loader, resolveLoader } = createDeferredLoader();
    let mountCount = 0;
    let latest: StaffContextType | undefined;

    const Consumer = () => {
      const ctx = useStaffContext();
      useLayoutEffect(() => {
        latest = ctx;
      });
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <span>{ctx.nursesList.join(',')}</span>;
    };

    render(
      <DeferredStaffProvider loader={loader}>
        <Consumer />
      </DeferredStaffProvider>
    );

    expect(mountCount).toBe(1);
    expect(latest).toMatchObject({
      nursesList: [],
      nursesLoading: true,
      tensList: [],
      tensLoading: true,
      professionalsCatalog: [],
      professionalsLoading: true,
      nursesCatalogUnavailable: false,
      tensCatalogUnavailable: false,
    });

    await act(async () => {
      resolveLoader(FakeStaffProvider);
    });

    await waitFor(() => {
      expect(latest?.nursesLoading).toBe(false);
    });

    expect(mountCount).toBe(1);
    expect(latest).toMatchObject({
      nursesList: ['Enfermera Sintética'],
      tensList: ['TENS Sintético'],
      professionalsCatalog: [{ name: 'Médico Sintético', phone: '' }],
    });
  });

  it('replays manager modal toggles made before StaffProvider finishes loading', async () => {
    const { loader, resolveLoader } = createDeferredLoader();
    let latest: StaffContextType | undefined;

    const Consumer = () => {
      const ctx = useStaffContext();
      useLayoutEffect(() => {
        latest = ctx;
      });
      return null;
    };

    render(
      <DeferredStaffProvider loader={loader}>
        <Consumer />
      </DeferredStaffProvider>
    );

    const earlyToggle = latest?.setShowNurseManager;
    act(() => {
      earlyToggle?.(true);
      latest?.setShowTensManager(false);
      latest?.setShowTensManager(true);
    });

    expect(latest?.setShowNurseManager).toBe(earlyToggle);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(latest?.showNurseManager).toBe(true);
    expect(latest?.showTensManager).toBe(true);

    await act(async () => {
      resolveLoader(FakeStaffProvider);
    });

    await waitFor(() => {
      expect(latest?.nursesLoading).toBe(false);
      expect(latest?.showNurseManager).toBe(true);
      expect(latest?.showTensManager).toBe(true);
    });
    act(() => earlyToggle?.(false));
    expect(latest?.showNurseManager).toBe(false);
    expect(latest?.showTensManager).toBe(true);
  });

  it('lets an explicit retry replace a stalled load despite a late rejection', async () => {
    const stalled = createDeferredLoader();
    const next = createDeferredLoader();
    const loader = vi.fn().mockImplementationOnce(stalled.loader).mockImplementation(next.loader);
    let latest: StaffContextType | undefined;
    function Consumer() {
      const value = useStaffContext();
      useLayoutEffect(() => {
        latest = value;
      });
      return null;
    }
    render(
      <DeferredStaffProvider loader={loader}>
        <Consumer />
      </DeferredStaffProvider>
    );
    act(() => latest?.retryNursesCatalog?.());
    expect(loader).toHaveBeenCalledTimes(2);
    await act(async () => stalled.rejectLoader(new Error('late')));
    act(() => latest?.setShowNurseManager(true));
    expect(loader).toHaveBeenCalledTimes(2);
    await act(async () => next.resolveLoader(FakeStaffProvider));
    expect(latest?.showNurseManager).toBe(true);
    expect(latest?.nursesLoading).toBe(false);
  });

  it.each([false, true])(
    'marks catalogs unavailable on load failure and recovers on retry (SAVE-01, opened=%s)',
    async opened => {
      const first = createDeferredLoader();
      const loader = vi
        .fn()
        .mockImplementationOnce(first.loader)
        .mockResolvedValue(FakeStaffProvider);
      let latest: StaffContextType | undefined;

      const Consumer = () => {
        const ctx = useStaffContext();
        useLayoutEffect(() => {
          latest = ctx;
        });
        return null;
      };

      render(
        <DeferredStaffProvider loader={loader}>
          <Consumer />
        </DeferredStaffProvider>
      );

      if (opened) act(() => latest?.setShowNurseManager(true));
      await act(async () => first.rejectLoader(new Error('chunk load failed')));
      await waitFor(() => {
        expect(latest?.nursesCatalogUnavailable).toBe(true);
        expect(latest?.tensCatalogUnavailable).toBe(true);
        expect(latest?.nursesLoading).toBe(false);
      });

      act(() => {
        latest?.retryNursesCatalog?.();
      });

      await waitFor(() => {
        expect(latest?.showNurseManager).toBe(opened);
        expect(latest?.nursesList).toEqual(['Enfermera Sintética']);
        expect(latest?.nursesLoading).toBe(false);
      });
      expect(loader).toHaveBeenCalledTimes(2);
    }
  );

  it('defers loading while ready=false until census settles or a manager modal is opened', async () => {
    const { loader, resolveLoader } = createDeferredLoader();
    let latest: StaffContextType | undefined;

    const Consumer = () => {
      const ctx = useStaffContext();
      useLayoutEffect(() => {
        latest = ctx;
      });
      return null;
    };

    render(
      <DeferredStaffProvider loader={loader} ready={false}>
        <Consumer />
      </DeferredStaffProvider>
    );

    expect(loader).not.toHaveBeenCalled();

    act(() => {
      latest?.setShowNurseManager(true);
    });

    expect(loader).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLoader(FakeStaffProvider);
    });

    await waitFor(() => {
      expect(latest?.nursesLoading).toBe(false);
      expect(latest?.showNurseManager).toBe(true);
    });
  });
});
