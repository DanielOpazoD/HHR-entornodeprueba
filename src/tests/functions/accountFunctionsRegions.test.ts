import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { createAccountFunctions } = require('../../../functions/lib/accounts/accountFunctions.js');

afterEach(() => vi.unstubAllEnvs());

describe('Wave 4 account callable regional deployment binding', () => {
  it.each(['demo-hhr-account-regions', 'hhr-pruebas'])(
    'retains the Gen1 service identity in the Santiago declaration for %s',
    projectId => {
      vi.stubEnv('GCLOUD_PROJECT', projectId);
      const { signInWithRutSantiago } = createAccountFunctions({});
      expect(signInWithRutSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: `${projectId}@appspot.gserviceaccount.com`,
        availableMemoryMb: 256,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        httpsTrigger: {},
      });
      expect(typeof signInWithRutSantiago.run).toBe('function');
      expect(Object.keys(signInWithRutSantiago)).not.toContain('run');
    }
  );

  it('retires all 9 Wave 4 Gen 1 callables and binds all Santiago endpoints to southamerica-west1', () => {
    vi.stubEnv('GCLOUD_PROJECT', 'demo-hhr-account-regions');
    const endpoints = createAccountFunctions({});
    const retiredGen1Names = [
      'signInWithRut',
      'createNursingAccount',
      'listNursingAccounts',
      'manageNursingAccount',
      'enableIndividualAccounts',
      'activateNursingAccount',
      'requestNursingPasswordRecovery',
      'resetNursingPassword',
      'changeNursingPassword',
    ];
    for (const name of retiredGen1Names) {
      expect(endpoints[name], name).toBeUndefined();
    }

    const santiagoCallableNames = [
      'createNursingAccountSantiago',
      'listNursingAccountsSantiago',
      'manageNursingAccountSantiago',
      'enableIndividualAccountsSantiago',
      'activateNursingAccountSantiago',
      'requestNursingPasswordRecoverySantiago',
      'resetNursingPasswordSantiago',
      'changeNursingPasswordSantiago',
    ];
    for (const name of santiagoCallableNames) {
      expect(endpoints[name].__endpoint, name).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: 'demo-hhr-account-regions@appspot.gserviceaccount.com',
        availableMemoryMb: 256,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        callableTrigger: {},
      });
    }

    expect(Object.keys(endpoints).sort()).toEqual(
      [
        ...santiagoCallableNames,
        'signInWithRutSantiago',
        'deliverNursingPasswordRecoverySantiago',
      ].sort()
    );

    expect(endpoints.deliverNursingPasswordRecoverySantiago.__endpoint).toMatchObject({
      platform: 'gcfv2',
      region: ['southamerica-west1'],
      serviceAccountEmail: 'demo-hhr-account-regions@appspot.gserviceaccount.com',
      timeoutSeconds: 60,
      maxInstances: 10,
      secretEnvironmentVariables: [
        { key: 'GMAIL_CLIENT_ID' },
        { key: 'GMAIL_CLIENT_SECRET' },
        { key: 'GMAIL_REFRESH_TOKEN' },
      ],
      eventTrigger: {
        eventType: 'google.cloud.firestore.document.v1.created',
        eventFilterPathPatterns: {
          document: 'hhr_account_recovery/{challengeId}',
        },
      },
    });
  });
});
