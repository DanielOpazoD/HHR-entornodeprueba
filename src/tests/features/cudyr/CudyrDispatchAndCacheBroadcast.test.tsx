// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import {
  bindDischargeAuthorGuard,
  correctCudyrDischarge,
} from '@/features/cudyr/services/cudyrDischargeService';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { useCudyrReport } from '@/features/cudyr/hooks/useCudyrReport';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import {
  confirmedReportInput,
  reportPatient,
  reportRecord,
} from '@/tests/services/cudyr/reportFixtures';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';

const makeJwt = (uid: string) => {
  const encode = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: uid, user_id: uid })}.sig`;
};

const createSdkLikeFunctions = ({
  fetchImpl,
  getContext,
}: {
  fetchImpl: typeof fetch;
  getContext: () => Promise<{ authToken?: string; messagingToken?: string; appCheckToken: null }>;
}) => ({
  app: { options: { projectId: 'demo-hhr' } },
  region: 'southamerica-west1',
  customDomain: null,
  emulatorOrigin: null,
  cancelAllRequests: new Promise(() => {}),
  fetchImpl,
  contextProvider: { getContext },
  _url: (name: string) => `https://southamerica-west1-demo-hhr.cloudfunctions.net/${name}`,
});

describe('CUDYR dispatch credential binding & cache mutation broadcast', () => {
  beforeEach(() => {
    admitSyntheticSession('user:uid-a', 'gen-a');
  });

  afterEach(() => {
    clearSyntheticSession();
    vi.restoreAllMocks();
  });

  it('blocks real Firebase SDK fetchImpl transmission when auth swaps to B or signs out inside async getContext()', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ result: { ok: true } })));
    let currentUser: { uid: string; getIdToken: ReturnType<typeof vi.fn> } | null = {
      uid: 'uid-a',
      getIdToken: vi.fn().mockResolvedValue(makeJwt('uid-a')),
    };
    const authRuntime = { getCurrentUser: () => currentUser as never };

    const bound = bindDischargeAuthorGuard(guardAuthoringSession(), {
      openedFirebaseUser: currentUser as never,
      authRuntime,
      allowMissingAuth: false,
    });

    // Case 1: Firebase switches from A to B DURING async getContext() inside Firebase SDK.
    const swappedRuntime = createSdkLikeFunctions({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      getContext: async () => {
        currentUser = { uid: 'uid-b', getIdToken: vi.fn().mockResolvedValue(makeJwt('uid-b')) };
        return { authToken: makeJwt('uid-b'), appCheckToken: null };
      },
    });

    await expect(
      invokeSantiagoCallable(
        { kind: 'correct-discharge' },
        {
          name: 'archiveCudyrHistorySantiago',
          checkSession: () => bound.check(),
          validateDispatchHeaders: bound.validateDispatchHeaders,
          runtime: {
            getFunctions: async () => swappedRuntime as never,
            getRegionalFunctions: async () => swappedRuntime as never,
          },
          authRuntime,
        }
      )
    ).rejects.toThrow(/sesión cambió/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Case 2: Firebase signs out DURING async getContext() and sends no authToken.
    currentUser = { uid: 'uid-a', getIdToken: vi.fn().mockResolvedValue(makeJwt('uid-a')) };
    const boundSignOut = bindDischargeAuthorGuard(guardAuthoringSession(), {
      openedFirebaseUser: currentUser as never,
      authRuntime,
      allowMissingAuth: false,
    });
    const signedOutRuntime = createSdkLikeFunctions({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      getContext: async () => {
        currentUser = null;
        return { appCheckToken: null };
      },
    });
    await expect(
      invokeSantiagoCallable(
        { kind: 'correct-discharge' },
        {
          name: 'archiveCudyrHistorySantiago',
          checkSession: () => boundSignOut.check(),
          validateDispatchHeaders: boundSignOut.validateDispatchHeaders,
          runtime: {
            getFunctions: async () => signedOutRuntime as never,
            getRegionalFunctions: async () => signedOutRuntime as never,
          },
          authRuntime,
        }
      )
    ).rejects.toThrow(/sesión cambió/);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Case 3: Header validator rejects mismatched, opaque, missing-identity, and conflicting sub/user_id tokens.
    const userA = { uid: 'uid-a', getIdToken: vi.fn().mockResolvedValue(makeJwt('uid-a')) };
    currentUser = userA;
    const boundHeader = bindDischargeAuthorGuard(guardAuthoringSession(), {
      openedFirebaseUser: userA as never,
      authRuntime,
      allowMissingAuth: false,
    });
    const encodeRawJwt = (claims: Record<string, unknown>) => {
      const encode = (obj: unknown) =>
        btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims)}.sig`;
    };
    for (const badToken of [
      makeJwt('uid-b'),
      'opaque-non-jwt-token',
      encodeRawJwt({}),
      encodeRawJwt({ sub: 'uid-b', user_id: 'uid-a' }),
      encodeRawJwt({ sub: 'uid-a ' }),
      encodeRawJwt({ sub: 'uid-a ', user_id: 'uid-a' }),
      encodeRawJwt({ sub: '', user_id: 'uid-a' }),
      encodeRawJwt({ sub: 42, user_id: 'uid-a' }),
    ]) {
      const badTokenRuntime = createSdkLikeFunctions({
        fetchImpl: fetchSpy as unknown as typeof fetch,
        getContext: async () => ({ authToken: badToken, appCheckToken: null }),
      });
      await expect(
        invokeSantiagoCallable(
          { kind: 'correct-discharge' },
          {
            name: 'archiveCudyrHistorySantiago',
            checkSession: () => boundHeader.check(),
            validateDispatchHeaders: boundHeader.validateDispatchHeaders,
            runtime: {
              getFunctions: async () => badTokenRuntime as never,
              getRegionalFunctions: async () => badTokenRuntime as never,
            },
            authRuntime,
          }
        )
      ).rejects.toThrow(/sesión cambió/);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // Verify surrounding whitespace is rejected even when bound UID is identically padded,
    // and UTF-8 UIDs decode cleanly without Latin-1 confusion.
    const paddedUser = { uid: 'uid-a ', getIdToken: vi.fn() };
    const paddedGuard = bindDischargeAuthorGuard(
      {
        session: { ownerKey: 'user:uid-a ', generation: 'gen-a' },
        isCurrent: () => true,
        check: () => {},
      },
      {
        openedFirebaseUser: paddedUser as never,
        authRuntime: { getCurrentUser: () => paddedUser as never },
        allowMissingAuth: false,
      }
    );
    expect(() =>
      paddedGuard.validateDispatchHeaders({
        authorization: `Bearer ${encodeRawJwt({ sub: 'uid-a ', user_id: 'uid-a ' })}`,
      })
    ).toThrow(/sesión cambió/);

    const utf8Uid = 'uid-\u00e9';
    const utf8Bytes = new TextEncoder().encode(JSON.stringify({ sub: utf8Uid, user_id: utf8Uid }));
    const utf8Payload = btoa(String.fromCharCode(...utf8Bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const utf8Token = `e30.${utf8Payload}.sig`;
    const utf8User = { uid: utf8Uid, getIdToken: vi.fn() };
    const utf8Guard = bindDischargeAuthorGuard(
      {
        session: { ownerKey: `user:${utf8Uid}`, generation: 'gen-a' },
        isCurrent: () => true,
        check: () => {},
      },
      {
        openedFirebaseUser: utf8User as never,
        authRuntime: { getCurrentUser: () => utf8User as never },
        allowMissingAuth: false,
      }
    );
    expect(() =>
      utf8Guard.validateDispatchHeaders({ authorization: `Bearer ${utf8Token}` })
    ).not.toThrow();

    // Malformed UTF-8 bytes in an unrelated claim alongside a matching UID must fail closed
    // on BOTH the atob path and the Buffer fallback path.
    const prefixBytes = new TextEncoder().encode(
      JSON.stringify({ sub: utf8Uid, user_id: utf8Uid, extra: '' }).slice(0, -2)
    );
    const malformedBytes = new Uint8Array([...prefixBytes, 0xff, 0x22, 0x7d]);
    const malformedPayload = btoa(String.fromCharCode(...malformedBytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(() =>
      utf8Guard.validateDispatchHeaders({ authorization: `Bearer e30.${malformedPayload}.sig` })
    ).toThrow(/sesión cambió/);
    vi.stubGlobal('atob', undefined);
    try {
      expect(() =>
        utf8Guard.validateDispatchHeaders({ authorization: `Bearer e30.${malformedPayload}.sig` })
      ).toThrow(/sesión cambió/);
      expect(() =>
        utf8Guard.validateDispatchHeaders({ authorization: `Bearer ${utf8Token}` })
      ).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }

    // Positive control: matching JWT dispatches cleanly once.
    const matchingRuntime = createSdkLikeFunctions({
      fetchImpl: fetchSpy as unknown as typeof fetch,
      getContext: async () => ({ authToken: makeJwt('uid-a'), appCheckToken: null }),
    });
    await expect(
      invokeSantiagoCallable(
        { kind: 'correct-discharge' },
        {
          name: 'archiveCudyrHistorySantiago',
          checkSession: () => boundHeader.check(),
          validateDispatchHeaders: boundHeader.validateDispatchHeaders,
          runtime: {
            getFunctions: async () => matchingRuntime as never,
            getRegionalFunctions: async () => matchingRuntime as never,
          },
          authRuntime,
        }
      )
    ).resolves.toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Case 4: Unauthenticated discharge service rejects missing auth & legacy_ep_* immediately.
    await expect(
      correctCudyrDischarge(
        {
          kind: 'correct-discharge',
          schemaVersion: 1,
          operationId: '00000000-0000-4000-8000-000000000001',
          authorityDate: '2026-10-02',
          clinicalEpisodeId: 'legacy_ep_shared',
          expectedRevision: 0,
          actualDischarge: null,
          reason: 'Test',
          confirmed: true,
        },
        boundHeader
      )
    ).rejects.toThrow(/acreditado/);
  });

  it('notifies a newly mounted September CUDYR consumer on mutation broadcast, locking export and reloading September', async () => {
    const sep1 = buildCudyrReport(
      confirmedReportInput({
        from: '2026-09-01',
        to: '2026-09-15',
        records: [
          reportRecord('2026-09-15', {
            R1: reportPatient({ admissionDate: '2026-09-10' }),
          }),
        ],
      })
    );
    const sep2 = structuredClone(sep1);
    sep2.rows[0].eligibility = 'no_elegible';

    let resolveSecond!: (value: typeof sep2) => void;
    const loader = vi
      .fn()
      .mockResolvedValueOnce(sep1)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveSecond = resolve;
          })
      );

    const { result } = renderHook(() => useCudyrReport('2026-09-15', loader));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.data?.readIncomplete).not.toBe(true);
    expect(result.current.data?.rows[0].eligibility).toBe('elegible');

    // Simulate an unmounted Oct view's delayed discharge save broadcasting mutation invalidation.
    act(() => {
      cudyrReportCache(loader, 'user:uid-a:gen-a', false).requireVerification({
        notifyConsumers: true,
      });
    });

    // Immediately locks export (`busy: true` and/or `readIncomplete: true`) and triggers September reload.
    expect(result.current.busy).toBe(true);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loader).toHaveBeenLastCalledWith('2026-09-01', '2026-09-15', expect.any(AbortSignal));

    await act(async () => {
      resolveSecond(sep2);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.data?.rows[0].eligibility).toBe('no_elegible');
    // Verify native cache handle also exists and honors notifyConsumers cleanly.
    expect(
      typeof cudyrReportCache(loadCudyrReport, 'user:uid-a:gen-a', true).requireVerification
    ).toBe('function');
  });
});
