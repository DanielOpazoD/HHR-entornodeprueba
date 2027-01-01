import {
  confirmedReportInput,
  reportCapture,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';
import { buildCudyrEssentialWorkbook } from '@/features/cudyr/export/cudyrEssentialWorkbook';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import {
  applyCudyrCensusApprovals,
  cudyrCensusAccepted,
  cudyrDayFingerprint,
  prepareCudyrCensusApproval,
} from '@/services/cudyr/cudyrCensusApproval';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import { applyCudyrVerifiedContexts } from '@/services/cudyr/cudyrVerifiedContext';
import type { CudyrVerifiedContext } from '@/services/cudyr/cudyrVerifiedContext';
import { describe, expect, it } from 'vitest';

describe('cudyrArchiveCoverage', () => {
  const now = new Date('2026-10-04T18:00:00Z');
  const fixture = () =>
    buildCudyrReport(
      reportInput({
        from: '2026-10-02',
        to: '2026-10-02',
        records: [reportRecord()],
        observations: [reportObservation()],
        captures: [reportCapture()],
        coverage: [
          {
            date: '2026-10-02',
            state: 'disponible',
            lastSyncedAt: '2026-10-04T15:00:00Z',
            runId: 'run',
          },
        ],
      })
    );
  it('indexes eligible rows once even for a full month of verified nights', () => {
    const data = fixture();
    data.from = '2026-10-01';
    data.to = '2026-10-31';
    const coverage = data.coverage[0];
    const row = data.rows[0];
    let reads = 0;
    data.coverage = Array.from({ length: 31 }, (_, i) => ({
      ...coverage,
      date: '2026-10-' + String(i + 1).padStart(2, '0'),
    }));
    data.rows = data.coverage.map(({ date }) => ({
      ...row,
      get date() {
        reads++;
        return date;
      },
      monthlyEvidence: {
        state: 'absent',
        sourceDate: date,
        checkedAt: '2026-11-03T18:00:00Z',
        reportId: 'verified',
      },
    }));
    const result = cudyrArchiveCoverage(data, new Date('2026-11-04T18:00:00Z'));
    expect(result).toHaveLength(31);
    expect(result.every(day => day.state === 'complete')).toBe(true);
    expect(reads).toBeLessThanOrEqual(data.rows.length * 2);
  });

  describe('archival coverage independently of compliance', () => {
    it.each([
      ['2026-04-04', '2026-04-05T18:00:00Z'],
      ['2026-09-05', '2026-09-06T17:00:00Z'],
    ])('respects local noon across the Rapa Nui clock change on %s', (date, noon) => {
      const data = fixture();
      data.from = data.to = data.coverage[0].date = data.rows[0].date = date;
      const receipt = data.captures[0];
      receipt.censusDate = date;
      receipt.capture.observedAt = receipt.receivedAt = noon;
      const before = new Date(Date.parse(noon) - 1);
      expect(cudyrArchiveCoverage(data, before)[0].state).toBe('open');
      expect(cudyrArchiveCoverage(data, new Date(noon))[0].state).toBe('complete');
      receipt.capture.observedAt = before.toISOString();
      expect(cudyrArchiveCoverage(data, new Date(noon))[0].state).toBe('pending');
    });
    it('requires all parts, complete metadata and a post-close persisted capture', () => {
      const data = fixture();
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('complete');
      data.captures[0].capture.totalParts = 2;
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
      data.captures[0].capture.totalParts = 1;
      data.captures[0].capture.metadataStatus = 'partial';
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
      data.captures[0].capture.metadataStatus = 'complete';
      data.captures[0].capture.observedAt = '2026-10-03T11:59:59-05:00';
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
    });
    it('does not require a post-close census sync, and separates eligibility from capture verification', () => {
      const data = fixture();
      data.coverage[0].lastSyncedAt = '';
      data.rows[0].eligibility = 'por_revisar';
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('complete');
    });
    it('requires the server receipt to confirm persistence after close too', () => {
      const data = fixture();
      data.captures[0].receivedAt = '2026-10-03T11:59:59-05:00';
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
    });
    it('keeps the last editable second open and closes at noon in Rapa Nui', () => {
      expect(cudyrArchiveCoverage(fixture(), new Date('2026-10-03T11:59:59-05:00'))[0].state).toBe(
        'open'
      );
      const data = fixture();
      const closed = '2026-10-03T12:00:00-05:00';
      expect(cudyrArchiveCoverage(data, new Date(closed))[0].state).toBe('pending');
      data.coverage[0].lastSyncedAt = '2026-10-02T20:00:00Z';
      data.captures[0].capture.observedAt = closed;
      data.captures[0].receivedAt = closed;
      expect(cudyrArchiveCoverage(data, new Date(closed))[0].state).toBe('complete');
    });
    it('does not equate a visible legacy result, pending write or missing census with complete archive', () => {
      const data = fixture();
      data.captures = [];
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
      const pending = fixture();
      pending.rows[0].cudyrStatus = 'guardado_pendiente';
      expect(cudyrArchiveCoverage(pending, now)[0].state).toBe('pending');
      pending.coverage = [];
      expect(cudyrArchiveCoverage(pending, now)[0].reason).toContain('Sin censo');
    });
    it('accepts a complete negative query without manufacturing compliance', () => {
      const data = fixture();
      data.rows[0].evaluation = null;
      data.rows[0].cudyrStatus = 'sin_registro_observado';
      data.captures[0].capture.totalEvaluations = 0;
      data.captures[0].observationIds = [];
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('complete');
      data.captures[0].capture.status = 'not_observed';
      expect(cudyrArchiveCoverage(data, now)[0].state).toBe('pending');
    });
    it('keeps missing days in the denominator and does not require a CUDYR for excluded cribs', () => {
      const data = fixture();
      data.from = '2026-10-01';
      expect(cudyrArchiveCoverage(data, now).map(day => day.state)).toEqual([
        'pending',
        'complete',
      ]);
      const crib = buildCudyrReport(
        reportInput({
          ...data,
          records: [reportRecord('2026-10-02', { H1C1: reportPatient({ bedMode: 'Cuna' }) })],
        })
      );
      expect(cudyrArchiveCoverage(crib, now)[1].state).toBe('complete');
    });
  });
});

describe('cudyrCensusApproval', () => {
  const fixture = () => {
    const data = buildCudyrReport(confirmedReportInput());
    data.from = data.to = data.rows[0].date;
    data.coverage = data.coverage.filter(d => d.date === data.from);
    data.rows.forEach(row => {
      row.monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-10-03',
        checkedAt: '2026-10-08T20:00:00Z',
        state: 'found',
      };
    });
    return data;
  };
  const reviewFor = async (data: ReturnType<typeof fixture>) =>
    ({
      month: data.from.slice(0, 7),
      censusApproval: {
        policyVersion: 2,
        approvedAt: '2026-10-08T20:00:00Z',
        approvedBy: { uid: 'reviewer', name: 'Responsable' },
        reason: 'Reconstrucción aprobada',
        days: await Promise.all(
          data.coverage.map(async d => ({
            date: d.date,
            fingerprint: await cudyrDayFingerprint(data, d.date),
          }))
        ),
      },
    }) as CudyrVerifiedContext;
  describe('documented approval of reconstructed census', () => {
    it('accepts the reconstructed population without rewriting the source mismatch or clinical rows', async () => {
      const data = fixture();
      data.coverage.forEach(d => {
        d.censusVerification = {
          state: 'mismatch',
          missing: 1,
          extra: 1,
          reason: 'Informe censal incompleto',
        };
      });
      const result = await applyCudyrCensusApprovals(data, [await reviewFor(data)]);
      expect(result.rows).toBe(data.rows);
      expect(result.coverage.every(cudyrCensusAccepted)).toBe(true);
      expect(result.coverage[0].censusVerification?.state).toBe('mismatch');
    });
    it.each(['category', 'patient', 'eligibility', 'removed', 'added'])(
      'does not carry approval over changed %s',
      async kind => {
        const data = fixture(),
          review = await reviewFor(data),
          date = data.rows[0].date;
        if (kind === 'category') data.rows[0].evaluation!.category = 'A1';
        if (kind === 'patient') data.rows[0].rut = 'changed';
        if (kind === 'eligibility') data.rows[0].eligibility = 'no_elegible';
        if (kind === 'removed') data.rows.shift();
        if (kind === 'added')
          data.rows.push({
            ...data.rows[0],
            key: 'new',
            clinicalEpisodeId: 'new',
          });
        const result = await applyCudyrCensusApprovals(data, [review]);
        expect(result.coverage.find(d => d.date === date)?.reconstructionApproval).toBeUndefined();
      }
    );
    it('ignores read timestamps but refuses incomplete reads and missing approvals', async () => {
      const data = fixture(),
        review = await reviewFor(data);
      data.generatedAt = '2026-10-09T20:00:00Z';
      expect(
        (await applyCudyrCensusApprovals(data, [review])).coverage[0].reconstructionApproval
      ).toBeDefined();
      data.issues = ['Lectura fallida'];
      expect(
        (await applyCudyrCensusApprovals(data, [review])).coverage[0].reconstructionApproval
      ).toBeUndefined();
      expect(
        (await applyCudyrCensusApprovals(data, [])).coverage[0].reconstructionApproval
      ).toBeUndefined();
    });
    it('refuses to approve a partial month', async () => {
      await expect(prepareCudyrCensusApproval(fixture())).rejects.toThrow('Complete');
    });
  });

  it.each(['query', 'eligibility'])(
    'does not turn a matching human attestation into official data with unresolved %s',
    async kind => {
      const data = fixture();
      if (kind === 'query') {
        data.captures = [];
        data.rows.forEach(r => {
          delete r.monthlyEvidence;
          r.evaluation = null;
          r.cudyrStatus = 'sin_captura';
        });
      }
      if (kind === 'eligibility') data.rows[0].eligibility = 'por_revisar';
      const result = await applyCudyrCensusApprovals(data, [await reviewFor(data)]);
      expect(result.coverage[0].reconstructionApproval).toBeUndefined();
    }
  );

  it('keeps row fingerprints stable across approval revision without embedding monthly approval in rows', async () => {
    const data = fixture();
    data.rows[0].verifiedContext = {
      revision: 1,
      reviewedAt: '2026-10-08T20:00:00Z',
      reviewedBy: 'Responsable',
      reason: 'Episodio documental comprobado',
      evidenceHashes: ['a'.repeat(64)],
      applicationTimingBasis: 'assumed_before_0800',
    };
    const review = await reviewFor(data);
    data.rows[0].verifiedContext.revision = 2;
    const result = await applyCudyrCensusApprovals(data, [review]);
    expect(result.coverage[0].reconstructionApproval).toBeDefined();
    expect(result.rows[0].verifiedContext).not.toHaveProperty('censusApproval');
  });

  it('reads a month approved without documentary reconciliation without changing any row', async () => {
    const data = fixture();
    // Shape the server writes when it creates the month's document at approval.
    const review: CudyrVerifiedContext = {
      ...(await reviewFor(data)),
      schemaVersion: 1,
      revision: 1,
      entries: [],
      files: [],
      reconstructedDays: [],
      reviewedBy: {
        uid: 'reviewer',
        name: 'Responsable',
        email: 'test@example.com',
        role: 'admin',
      },
      updatedAt: '2026-10-08T20:00:00Z',
      verification: 'census_approval_only',
    };
    const read = applyCudyrVerifiedContexts(data, [], [review]);
    expect(read.rows).toEqual(data.rows);
    expect(read.coverage).toEqual(data.coverage);
    expect(read.issues).toEqual(data.issues);
    const result = await applyCudyrCensusApprovals(read, [review]);
    expect(result.coverage.every(cudyrCensusAccepted)).toBe(true);
  });

  it('preserves pre-existing Policy 2 approvals fingerprinted with the retired pending censusVerification', async () => {
    const legacyPending = {
      state: 'pending' as const,
      missing: 0,
      extra: 0,
      reason: 'Falta contrastar los pacientes con el censo histórico de Eloísa.',
    };
    const data = fixture();
    const date = data.coverage[0].date;
    const legacyDataset = {
      ...data,
      coverage: data.coverage.map(d => ({ ...d, censusVerification: legacyPending })),
    };
    const legacyFingerprint = await cudyrDayFingerprint(legacyDataset, date);
    const baseReview = await reviewFor(data);
    const review: CudyrVerifiedContext = {
      ...baseReview,
      censusApproval: {
        policyVersion: 2,
        days: [{ date, fingerprint: legacyFingerprint }],
        approvedAt: '2026-10-08T19:00:00Z',
        approvedBy: { uid: 'u', name: 'Admin' },
        reason: 'Aprobación histórica Policy 2',
      },
    };
    const approved = await applyCudyrCensusApprovals(data, [review]);
    expect(approved.coverage[0].reconstructionApproval?.reason).toBe(
      'Aprobación histórica Policy 2'
    );
  });
});

describe('cudyrClosedDay', () => {
  const discharge = (date: string, status: 'Vivo' | 'Fallecido' = 'Vivo') => ({
    id: 'departure',
    clinicalEpisodeId: 'synthetic-episode',
    bedId: 'R1',
    bedName: 'R1',
    bedType: 'irrelevant',
    patientName: 'Paciente Sintético',
    rut: 'synthetic-rut',
    diagnosis: 'Sintético',
    time: '23:00',
    movementDate: date,
    status,
    originalData: reportPatient(),
  });
  describe('CUDYR closed census days', () => {
    it.each(['Vivo', 'Fallecido'] as const)(
      'excludes a same-day discharge (%s) even after an early evaluation',
      async status => {
        const record = reportRecord();
        record.discharges = [discharge(record.date, status)];
        const observation = reportObservation();
        observation.evaluation.recordedAt = '2026-10-02T20:00:00-05:00';
        const data = buildCudyrReport(
          reportInput({ records: [record], observations: [observation] })
        );
        expect(data.rows[0].eligibility).toBe('no_elegible');
        expect(data.rows[0].resolvedSystemDeparture).toBe(true);
        expect(data.rows[0].evaluation?.category).toBe('C2');
        expect(cudyrReportTotals(data.rows)).toMatchObject({
          eligible: 0,
          categorized: 0,
          excluded: 1,
        });
        const { workbook } = await buildCudyrEssentialWorkbook(data);
        expect(workbook.getWorksheet('02-10-2026')!.rowCount).toBe(24);
      }
    );
    it('allows daily provisional progress without changing closed-day statistics or the source rows', () => {
      const data = buildCudyrReport(
        confirmedReportInput({ generatedAt: '2026-10-03T09:00:00-05:00' })
      );
      expect(data.rows[0].applicationPending).toBe(true);
      expect(cudyrReportTotals(data.rows)).toMatchObject({ eligible: 0, categorized: 0 });
      expect(cudyrReportTotals(data.rows, { includePendingApplication: true })).toMatchObject({
        eligible: 1,
        categorized: 1,
      });
      expect(data.rows[0].applicationPending).toBe(true);
      expect(cudyrReportTotals(data.rows)).toMatchObject({ eligible: 0, categorized: 0 });
    });
    it('keeps a manual physical departure visible until a formal system departure also resolves the case', () => {
      const record = reportRecord();
      const correction = {
        schemaVersion: 1 as const,
        clinicalEpisodeId: 'synthetic-episode',
        revision: 1,
        operationId: 'synthetic-op',
        actualDischarge: { date: record.date, time: '23:00', timeZone: 'Pacific/Easter' as const },
        reason: 'Salida física confirmada',
        authorityDate: record.date,
        admissionDate: '2026-10-01',
        sourceContexts: [],
        updatedAt: '2026-10-03T18:00:00Z',
        updatedBy: { uid: 'synthetic', email: '', name: 'Prueba', role: 'admin' },
      };
      const manual = buildCudyrReport(reportInput({ records: [record], corrections: [correction] }))
        .rows[0];
      expect(manual.eligibility).toBe('no_elegible');
      expect(manual.resolvedSystemDeparture).toBe(false);
      record.discharges = [discharge(record.date)];
      expect(
        buildCudyrReport(reportInput({ records: [record], corrections: [correction] })).rows[0]
          .resolvedSystemDeparture
      ).toBe(true);
    });
    it('excludes external transfer on the census day, without excluding earlier days of the episode', () => {
      const record = reportRecord('2026-10-03');
      record.transfers = [
        {
          ...discharge('2026-10-03'),
          evacuationMethod: 'Avión',
          receivingCenter: 'Centro sintético',
          transferEscort: 'Enfermera',
        },
      ];
      const observation = reportObservation({ censusDate: '2026-10-03' });
      observation.evaluation.recordedAt = '2026-10-03T20:00:00-05:00';
      const data = buildCudyrReport(
        confirmedReportInput({ records: [reportRecord(), record], observations: [observation] })
      );
      expect(data.rows.map(row => [row.date, row.eligibility])).toEqual([
        ['2026-10-02', 'elegible'],
        ['2026-10-03', 'no_elegible'],
      ]);
    });
    it('excludes a known same-day departure without requiring its hour', () => {
      const record = reportRecord();
      record.discharges = [{ ...discharge(record.date), time: '' }];
      expect(buildCudyrReport(reportInput({ records: [record] })).rows[0].eligibility).toBe(
        'no_elegible'
      );
    });
    it.each([
      ['2026-10-03T00:30:00-05:00', true],
      ['2026-10-03T11:59:00-05:00', true],
      ['2026-10-03T12:00:00-05:00', false],
    ] as const)(
      'respects the existing Rapa Nui application window at %s',
      (generatedAt, pending) => {
        const data = buildCudyrReport(confirmedReportInput({ generatedAt }));
        expect(data.rows[0].applicationPending).toBe(pending);
        expect(cudyrReportTotals(data.rows).eligible).toBe(pending ? 0 : 1);
      }
    );
    it('keeps open-day detail visible but outside the monthly calculation', async () => {
      const data = buildCudyrReport(
        confirmedReportInput({
          generatedAt: '2026-10-03T20:00:00-05:00',
          records: [reportRecord(), reportRecord('2026-10-03'), reportRecord('2026-10-04')],
        })
      );
      expect(cudyrReportTotals(data.rows)).toMatchObject({ eligible: 1, categorized: 1 });
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('03-10-2026')!.getCell('C25').value).toBe('Paciente Sintético');
      expect(workbook.getWorksheet('03-10-2026')!.getCell('B19').value).toBeNull();
      expect(workbook.getWorksheet('03-10-2026')!.getCell('A2').value).toContain(
        'Ventana de aplicación abierta'
      );
      expect(workbook.getWorksheet('Resumen CUDYR Mensual')!.getCell('B20').result).toBe(1);
    });
  });
});
