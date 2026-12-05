// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransferPaperworkConfiguration } from '@/features/census/services/transfer-paperwork/configuration';
import {
  decodeTransferPaperworkPolicy,
  EMPTY_TRANSFER_PAPERWORK_POLICY,
  encodeTransferPaperworkPolicy,
  saveTransferPaperworkPolicy,
  subscribeTransferPaperworkPolicy,
  TransferPaperworkPolicyConflictError,
} from '@/features/census/services/transfer-paperwork/policyStore';

const hospital = 'demo_hospital';
const admin = { authorized: true, role: 'admin', uid: 'demo-admin' } as const;
const nurse = { authorized: true, role: 'nurse_hospital', uid: 'demo-nurse' } as const;
const config: TransferPaperworkConfiguration = {
  'hospital-salvador': {
    'salvador-covid': {
      covidCough: { mode: 'hidden' },
      covidPreparedRole: { mode: 'fixed', value: 'Enfermería' },
    },
  },
};

beforeEach(() => {
  vi.stubEnv('VITE_E2E_MODE', 'true');
  window.localStorage.setItem('hhr_e2e_force_local_only_sync', 'true');
});

afterEach(() => {
  window.localStorage.removeItem('hhr_e2e_force_local_only_sync');
  window.localStorage.removeItem(`hhr-synthetic-transfer-paperwork-policy:${hospital}`);
  vi.unstubAllEnvs();
});

describe('Persistence of transfer paperwork configuration', () => {
  it('publishes across roles and survives reopening while refusing stale revisions and nurse writes', async () => {
    const nurseReceived = vi.fn();
    const errors = vi.fn();
    const unsubscribe = subscribeTransferPaperworkPolicy(hospital, nurse, nurseReceived, errors);
    expect(nurseReceived).toHaveBeenLastCalledWith(EMPTY_TRANSFER_PAPERWORK_POLICY);

    await expect(saveTransferPaperworkPolicy(hospital, admin, config, 0)).resolves.toEqual({
      policy: config,
      revision: 1,
    });
    expect(nurseReceived).toHaveBeenLastCalledWith({ policy: config, revision: 1 });
    await expect(saveTransferPaperworkPolicy(hospital, nurse, {}, 1)).rejects.toThrow(
      'Solo una persona administradora'
    );
    await expect(saveTransferPaperworkPolicy(hospital, admin, {}, 0)).rejects.toBeInstanceOf(
      TransferPaperworkPolicyConflictError
    );
    unsubscribe();

    const afterReopen = vi.fn();
    const unsubscribeAfterReopen = subscribeTransferPaperworkPolicy(
      hospital,
      admin,
      afterReopen,
      errors
    );
    expect(afterReopen).toHaveBeenCalledOnce();
    expect(afterReopen).toHaveBeenCalledWith({ policy: config, revision: 1 });
    expect(errors).not.toHaveBeenCalled();
    unsubscribeAfterReopen();
  });

  it('refuses to read without an authorized census session', () => {
    const next = vi.fn();
    const error = vi.fn();
    subscribeTransferPaperworkPolicy(hospital, { ...nurse, authorized: false }, next, error)();
    expect(next).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledOnce();
  });

  it('round-trips fixed and hidden inputs without serializing patient values', () => {
    const stored = encodeTransferPaperworkPolicy(config);
    expect(stored['hospital-salvador']['salvador-covid']).toEqual({
      fixed: { covidPreparedRole: 'Enfermería' },
      hidden: ['covidCough'],
    });
    expect(
      decodeTransferPaperworkPolicy({ schemaVersion: 1, revision: 4, destinations: stored })
    ).toEqual({ policy: config, revision: 4 });
    expect(() =>
      encodeTransferPaperworkPolicy({
        'hospital-salvador': { 'salvador-covid': { patientName: { mode: 'hidden' } } },
      })
    ).toThrow('campos inválidos');
    expect(() =>
      encodeTransferPaperworkPolicy({
        'hospital-salvador': { 'salvador-covid': { covidCough: { mode: 'fixed', value: 'No' } } },
      })
    ).toThrow('campos inválidos');
  });
});
