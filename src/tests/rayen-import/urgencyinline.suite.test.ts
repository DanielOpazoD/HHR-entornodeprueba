import { extensionId, harness, hhrSender } from './urgencyInlineAuth.fixture';
import { mergeReportVitals } from '@/features/rayen-import/domain/mergeReportVitals';
import { parseVitalSigns } from '@/features/rayen-import/mapping/parseVitalSigns';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('urgencyInlineAuth', () => {
  describe('extension-owned inline urgency login', () => {
    it('uses the native ContextId and IdStaffMember even when the generic staff Id is zero', async () => {
      const h = harness(),
        step = await h.begin();
      expect(await step.login()).toMatchObject({ ok: true, state: 'authenticated' });
      const paths = h.fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname);
      expect(paths).toEqual(['/api/usuario/login', '/api/tokenAcceso/']);
      expect(JSON.parse(String(h.fetchImpl.mock.calls[0][1]?.body))).toEqual({
        Username: 'synthetic.user',
        Password: 'example',
        IdFacility: 0,
        Domain: 'synthetic',
        TimeStampOtp: null,
      });
      expect(JSON.parse(String(h.fetchImpl.mock.calls[1][1]?.body))).toEqual({
        idPT: 2,
        contextId: 'native-context-fixture',
      });
      expect(await h.auth.sessionFor(hhrSender)).toMatchObject({ facilityId: '9', staffId: '6' });
      expect(JSON.stringify(h.values)).not.toContain('example');
      expect(JSON.stringify(h.values)).not.toContain('native-context-fixture');
    });

    it('survives a worker restart without persisting a password', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      const restarted = HhrUrgencyAuth.create(h.dependencies);
      expect(await restarted.sessionFor(hhrSender)).toMatchObject({
        token: 'fake',
      });
      h.clock.now += 3600001;
      expect(await restarted.sessionFor(hhrSender)).toBeNull();
      expect(JSON.stringify(h.values)).not.toContain('synthetic-native-ticket');
    });

    it('keeps server login diagnostics private and permits a credential retry', async () => {
      const h = harness(),
        step = await h.begin();
      h.config.invalidLogin = true;
      const result = await step.login();
      expect(result).toMatchObject({ ok: false });
      expect(JSON.stringify(result)).not.toContain('synthetic-private-error');
      h.config.invalidLogin = false;
      expect(await step.login()).toMatchObject({ ok: true, state: 'authenticated' });
    });

    it('requires the OTP before issuing a native ticket and permits a code retry', async () => {
      const h = harness(),
        step = await h.begin();
      h.config.mfa = true;
      expect(await step.login()).toMatchObject({ ok: true, state: 'otp' });
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      h.config.otpValid = false;
      expect(
        await h.auth.handle(
          { operation: 'otp', flowId: step.flow.flowId, otp: '123456' },
          step.sender
        )
      ).toMatchObject({ ok: false });
      expect(h.fetchImpl.mock.calls.some(([url]) => String(url).includes('/tokenAcceso/'))).toBe(
        false
      );
      h.config.otpValid = true;
      expect(
        await h.auth.handle(
          { operation: 'otp', flowId: step.flow.flowId, otp: '654321' },
          step.sender
        )
      ).toMatchObject({ state: 'authenticated' });
      expect(JSON.stringify(h.values)).not.toContain('654321');
    });

    it('does not postpone or bypass required MFA enrollment', async () => {
      const h = harness(),
        step = await h.begin();
      h.config.enrollment = true;
      expect(await step.login()).toMatchObject({
        ok: false,
        error: expect.stringContaining('configurar'),
      });
      expect(h.fetchImpl).toHaveBeenCalledTimes(1);
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
    });

    it('requires the explicit native role when more than one is available', async () => {
      const h = harness(),
        step = await h.begin();
      h.config.multipleRoles = true;
      const result = await step.login();
      expect(result).toMatchObject({ state: 'profiles', choices: [{ id: '0:0' }, { id: '0:1' }] });
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      expect(
        await h.auth.handle(
          { operation: 'choose', flowId: step.flow.flowId, choiceId: '0:1' },
          step.sender
        )
      ).toMatchObject({ state: 'authenticated' });
      expect(JSON.parse(String(h.fetchImpl.mock.calls.at(-1)?.[1]?.body))).toEqual({
        idPT: 4,
        contextId: 'native-context-fixture',
      });
    });

    it('rejects a native ticket belonging to a different staff member', async () => {
      const h = harness(),
        step = await h.begin();
      h.config.wrongTicketStaff = true;
      expect(await step.login()).toMatchObject({ ok: false });
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      expect(JSON.stringify(h.values)).not.toContain('fake');
    });

    it.each(['hhr-page', 'another-tab', 'another-extension', 'wrong-flow'])(
      'rejects credentials from %s before any network transmission',
      async kind => {
        const h = harness(),
          step = await h.begin();
        const sender = kind === 'hhr-page' ? hhrSender : { ...step.sender };
        if (kind === 'another-tab') sender.tab = { id: 99 };
        if (kind === 'another-extension') sender.id = 'b'.repeat(32);
        const flowId = kind === 'wrong-flow' ? 'b'.repeat(36) : step.flow.flowId;
        expect(
          await h.auth.handle(
            {
              operation: 'login',
              flowId,
              username: 'synthetic.user',
              password: 'example',
              domain: 'synthetic',
            },
            sender
          )
        ).toMatchObject({ ok: false });
        expect(h.fetchImpl).not.toHaveBeenCalled();
        expect(JSON.stringify(h.values)).not.toContain('example');
      }
    );

    it('expires the pending context and binds the authenticated session to its HHR tab', async () => {
      const h = harness(),
        step = await h.begin();
      h.clock.now += 300001;
      expect(await step.login()).toMatchObject({ ok: false });
      expect(h.fetchImpl).not.toHaveBeenCalled();
      const second = await h.begin();
      await second.login();
      expect(await h.auth.sessionFor({ ...hhrSender, tab: { id: 99 } })).toBeNull();
      expect(extensionId).toHaveLength(32);
    });

    it('drops the native session when the clinical owner changes', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      h.clock.owner = 'new-clinical-owner';
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      expect(JSON.stringify(h.values)).not.toContain('fake');
    });

    it('removes the native ticket if the clinical authorization becomes unavailable', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      h.config.authorizationUnavailable = true;
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      expect(JSON.stringify(h.values)).not.toContain('fake');
    });

    it('does not exchange a context if the clinical session changes during login', async () => {
      const h = harness(),
        step = await h.begin();
      h.hooks.onLogin = async () => {
        h.clock.owner = 'new-clinical-owner';
      };
      expect(await step.login()).toMatchObject({ ok: false });
      expect(h.fetchImpl).toHaveBeenCalledTimes(1);
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
    });

    it('cancels an in-flight login without resurrecting its deleted context', async () => {
      const h = harness(),
        step = await h.begin();
      let release: () => void = () => {};
      h.hooks.onLogin = () =>
        new Promise<void>(resolve => {
          release = resolve;
        });
      const pending = step.login();
      await vi.waitFor(() => expect(h.fetchImpl).toHaveBeenCalled());
      expect(
        await h.auth.handle({ operation: 'cancel', flowId: step.flow.flowId }, step.sender)
      ).toMatchObject({ state: 'cancelled' });
      release();
      expect(await pending).toMatchObject({ ok: false });
      expect(await h.auth.sessionFor(hhrSender)).toBeNull();
      expect(JSON.stringify(h.values)).not.toContain('native-context-fixture');
    });
  });
});

describe('urgencyInlineDau', () => {
  describe('official DAU through the native API session', () => {
    it('resolves the exact care and uses all five official report parameters', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      expect(new TextDecoder().decode(await h.readPdf())).toMatch(/^%PDF-/);
      const report = h.fetchImpl.mock.calls.find(([url]) => String(url).includes('/reportes/'));
      expect(report).toBeDefined();
      const url = new URL(String(report?.[0]));
      expect(Object.fromEntries(url.searchParams)).toEqual({
        timeDifference: '0',
        nodId: '9',
        iurgId: '7',
        atenId: '8',
        uspId: '42',
      });
      expect(report?.[1]).toMatchObject({
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { Authorization: `SDX-TICKET ${'fake'}` },
      });
      expect(
        h.fetchImpl.mock.calls.every(
          ([url]) => new URL(String(url)).hostname === 'api.saludenred.cl'
        )
      ).toBe(true);
    });

    it.each(['patient', 'care', 'admission', 'facility', 'emergency', 'duplicate'])(
      'rejects a mismatched %s before requesting the PDF',
      async kind => {
        const h = harness(),
          step = await h.begin();
        await step.login();
        if (kind === 'patient') h.admission.Patient.Rut = '222222222';
        if (kind === 'care') h.care.Id = 99;
        if (kind === 'admission') h.care.IdEmergencyAdmission = 99;
        if (kind === 'facility') h.admission.IdFacility = 99;
        if (kind === 'emergency') h.care.IsEmergency = false;
        if (kind === 'duplicate') h.config.duplicate = true;
        await expect(h.readPdf()).rejects.toThrow();
        expect(h.fetchImpl.mock.calls.some(([url]) => String(url).includes('/reportes/'))).toBe(
          false
        );
      }
    );

    it('rejects an HTML response presented as a download', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      h.config.invalidPdf = true;
      await expect(h.readPdf()).rejects.toThrow();
    });

    it('does not deliver bytes after the clinical session changes during the PDF request', async () => {
      const h = harness(),
        step = await h.begin();
      await step.login();
      h.hooks.onPdf = async () => {
        h.clock.owner = 'new-clinical-owner';
      };
      await expect(h.readPdf()).rejects.toThrow(/sesión clínica cambió/);
    });
  });
});

describe('vitalTimestampParity', () => {
  // Synthetic records: reproduce the temporal contradiction without patient data.
  const form = (stamp: string, created = '06-09-2026 00:23:20 -05:00', id = 900) => ({
    formCodigo: 'VITAL_SIGNS',
    encounterEventId: id,
    createDateTime: created,
    metaCampList: [
      { id: 'SIGNS_FechaHora', value: stamp },
      { id: 'global_Pulso', value: '80' },
    ],
  });

  describe.each([['HHR', parseVitalSigns]] as const)(
    '%s · original vital timestamp',
    (_, parse) => {
      it.each([
        ['07-09-2026 04:05', '06-09-2026 00:23:20 -05:00', '06-09-2026 00:23'],
        ['06-09-2026 23:05:00 -05:00', '06-09-2026 00:23:20 -05:00', '06-09-2026 00:23'],
        ['06-09-2026 05:23', '06-09-2026 00:23:20 -05:00', '06-09-2026 00:23'],
        ['05-09-2026 04:00', '05-09-2026 01:31:38 -06:00', '04-09-2026 22:00'],
        ['06-09-2026 12:17', '06-09-2026 08:18:12 -05:00', '06-09-2026 07:17'],
        ['', '06-09-2026 00:23:20 -05:00', '06-09-2026 00:23'],
      ])('resolves %s against %s to %s', (stamp, created, expected) => {
        const [record] = parse([form(stamp, created)]);
        expect(record.recordedAt).toBe(expected);
        const [day, month, year] = expected.slice(0, 10).split('-');
        expect(record.recordedDate).toBe(`${year}-${month}-${day}`);
      });

      it('uses field revision metadata so a later valid measurement is not rejected', () => {
        const revised = form('06-09-2026 12:17');
        revised.metaCampList = revised.metaCampList.map(campo => ({
          ...campo,
          createDatetime: '06-09-2026 08:18:12 -05:00',
        }));
        expect(parse([revised])[0].recordedAt).toBe('06-09-2026 07:17');
      });

      it('does not guess a correction without an offset-aware record timestamp', () => {
        expect(parse([form('06-09-2026 12:17', '06-09-2026 08:18:12')])[0].recordedAt).toBe(
          '06-09-2026 07:17'
        );
      });

      it('orders by resolved measurement time, not event id or the erroneous future stamp', () => {
        const records = parse([
          form('07-09-2026 04:05'),
          form('06-09-2026 12:17', '06-09-2026 08:18:12 -05:00', 100),
        ]);
        expect(records.map(record => record.recordedAt)).toEqual([
          '06-09-2026 07:17',
          '06-09-2026 00:23',
        ]);
      });
    }
  );

  it('re-sync corrects the same stored event without duplicating it and is idempotent', () => {
    const incoming = parseVitalSigns([form('07-09-2026 04:05')]);
    const old = { ...incoming[0], recordedAt: '06-09-2026 23:05' };
    const patient = { bedId: 'R1', vitalSigns: old, vitalSignsHistory: [old] } as PatientData;
    const corrected = mergeReportVitals(patient, incoming, '2026-09-06');
    expect(corrected.vitalSignsHistory).toEqual(incoming);
    expect(corrected.vitalSigns?.recordedAt).toBe('06-09-2026 00:23');
    expect(mergeReportVitals(corrected, incoming, '2026-09-06')).toBe(corrected);
  });
});
