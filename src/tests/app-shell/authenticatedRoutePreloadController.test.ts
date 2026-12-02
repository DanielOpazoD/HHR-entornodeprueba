// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { preloadAuthenticatedRoute } from '@/app-shell/bootstrap/authenticatedRoutePreloadController';

const createLoaders = () => ({
  loadShell: vi.fn().mockResolvedValue(undefined),
  loadCensus: vi.fn().mockResolvedValue(undefined),
  loadReadPath: vi.fn().mockResolvedValue(undefined),
});

describe('preloadAuthenticatedRoute', () => {
  it.each(['/', '/login', '/census', '/censo'])(
    'starts the shell, census route and repository code together for %s',
    async pathname => {
      const loaders = createLoaders();
      let finishShell!: () => void;
      loaders.loadShell.mockReturnValue(new Promise<void>(resolve => (finishShell = resolve)));

      const ready = preloadAuthenticatedRoute({ pathname, search: '', ...loaders });

      expect(loaders.loadShell).toHaveBeenCalledOnce();
      expect(loaders.loadCensus).toHaveBeenCalledOnce();
      expect(loaders.loadReadPath).toHaveBeenCalledOnce();
      finishShell();
      await ready;
    }
  );

  it.each([
    ['/nursing-handoff', ''],
    ['/', '?module=BACKUP_FILES'],
  ])('prepares the shell for %s%s without preparing census code', async (pathname, search) => {
    const loaders = createLoaders();
    const warmFirestore = vi.fn().mockResolvedValue(undefined);

    await preloadAuthenticatedRoute({ pathname, search, ...loaders, warmFirestore });

    expect(loaders.loadShell).toHaveBeenCalledOnce();
    expect(warmFirestore).toHaveBeenCalledOnce();
    expect(loaders.loadCensus).not.toHaveBeenCalled();
    expect(loaders.loadReadPath).not.toHaveBeenCalled();
  });

  it('warms Firestore in parallel with the shell and census read path', async () => {
    const loaders = createLoaders();
    const warmFirestore = vi.fn().mockResolvedValue(undefined);

    await preloadAuthenticatedRoute({ pathname: '/censo', search: '', ...loaders, warmFirestore });

    expect(loaders.loadShell).toHaveBeenCalledOnce();
    expect(loaders.loadCensus).toHaveBeenCalledOnce();
    expect(loaders.loadReadPath).toHaveBeenCalledOnce();
    expect(warmFirestore).toHaveBeenCalledOnce();
  });
});
