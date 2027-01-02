import {
  confirmedReportInput,
  reportCapture,
  reportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from './reportFixtures';
import { buildCudyrEssentialWorkbook } from '@/features/cudyr/export/cudyrEssentialWorkbook';
import { buildCudyrMonthlyIndicator } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { cudyrArchiveCoverage } from '@/services/cudyr/cudyrArchiveCoverage';
import {
  applyCudyrCensusApprovals,
  cudyrCensusAccepted,
  cudyrDayFingerprint,
  prepareCudyrCensusApproval,
} from '@/services/cudyr/cudyrCensusApproval';
import { applyCudyrMonthlySources } from '@/services/cudyr/cudyrMonthlyProjection';
import { buildCudyrReport, cudyrReportTotals } from '@/services/cudyr/cudyrReportModel';
import type { ArchivedCudyrSupplement } from '@/services/cudyr/cudyrSupplementService';
import { applyCudyrVerifiedContexts } from '@/services/cudyr/cudyrVerifiedContext';
import type { CudyrVerifiedContext } from '@/services/cudyr/cudyrVerifiedContext';
import { supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';
import type { CudyrDailyExclusion } from '@/types/domain/cudyrExclusion';
import type { CudyrSourceEvaluation as Evaluation } from '@/types/domain/cudyrHistory';
import type { DischargeData } from '@/types/domain/movements';
import { Workbook } from 'exceljs';
import { createRequire } from 'node:module';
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

describe('cudyrContingencyReplay', () => {
  it('preserves 13/13 through repeated blank monthly imports and the authorized eighth-hour exception', () => {
    const beds = [
      'R1',
      'R2',
      'R3',
      'R4',
      'NEO1',
      'NEO2',
      'H1C2',
      'H2C1',
      'H3C2',
      'H4C2',
      'H5C2',
      'H6C1',
      'H6C2',
    ];
    const patients = Object.fromEntries(
      beds.map((bedId, index) => [
        bedId,
        reportPatient({
          bedId,
          rut: `synthetic-${index}`,
          clinicalEpisodeId: `episode-${index}`,
          patientName: `Paciente Sintético ${index}`,
          cudyr: undefined,
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'HHR · ajuste administrativo',
              recordedDate: '2026-10-12',
              adjustmentReason: 'Contingencia de internet documentada',
              adjustmentEvidence: 'audit/synthetic',
            },
          },
        }),
      ])
    );
    patients.H1C1 = reportPatient({
      bedId: 'H1C1',
      clinicalEpisodeId: 'recent-episode',
      rut: 'recent-synthetic',
      patientName: 'Ingreso reciente sintético',
      cudyr: undefined,
      admissionDate: '2026-10-12',
      admissionTime: '16:36',
    });
    const input = confirmedReportInput({
      from: '2026-10-12',
      to: '2026-10-12',
      generatedAt: '2026-10-18T18:00:00Z',
      records: [reportRecord('2026-10-12', patients)],
      observations: [],
      captures: [],
      exclusions: [
        {
          id: 'exclusion',
          date: '2026-10-12',
          clinicalEpisodeId: 'recent-episode',
          revision: 1,
          operationId: 'synthetic',
          reason: 'under_eight_hours',
          source: 'manual',
          note: 'Ingreso 18:00 validado para CUDYR; se conserva el ingreso censal.',
          updatedAt: '2026-10-18T18:00:00Z',
          updatedBy: {
            uid: 'reviewer',
            name: 'Revisor',
            email: 'synthetic@example.test',
            role: 'admin',
          },
        },
      ],
      sourcePolicy: 'eloisa_only',
    });
    const report = supplementRequest().report;
    const template = report.patients[0];
    report.patients = Object.values(patients).map(p => ({
      ...template,
      patientName: p.patientName,
      document: p.rut,
      days: template.days.map(d => ({
        ...d,
        category: null,
        originalValue: '',
        state: 'blank' as const,
      })),
    }));
    const source = {
      id: 'blank-source',
      bytesVerified: true,
      month: '2026-10',
      report,
      importedAt: '2026-10-18T18:00:00Z',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-18T18:00:00Z' },
    } as ArchivedCudyrSupplement;
    let data = buildCudyrReport(input);
    for (let attempt = 0; attempt < 3; attempt++) {
      data = applyCudyrMonthlySources(data, [source]);
      expect(cudyrReportTotals(data.rows)).toMatchObject({ eligible: 13, categorized: 13 });
      expect(data.rows.find(r => r.clinicalEpisodeId === 'recent-episode')?.eligibility).toBe(
        'no_elegible'
      );
      expect(input.records[0].beds.H1C1.admissionTime).toBe('16:36');
    }
  });
});

describe('cudyrDuplicateApplication', () => {
  // Sources pass through the real archive validator, with its real event and observation keys.
  const { parseArchiveRequest, evaluationKey, observationKey, owningCensusDate } = createRequire(
    import.meta.url
  )('../../../../functions/lib/cudyr/cudyrHistoryContract.js');

  const items = [1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1].map((value, index) => ({
    fieldId: String(index + 1),
    label: 'Ítem ' + (index + 1),
    typeId: index < 6 ? 1 : 2,
    value: String(value),
  }));
  const source = (id: string, patch: Partial<Evaluation> = {}): Evaluation => ({
    ...reportObservation().evaluation,
    items: structuredClone(items),
    authorRoleId: '2',
    sourceEvaluationId: id,
    sourceVersion: 'v-' + id,
    ...patch,
  });
  const archived = (entries: Evaluation[]) =>
    parseArchiveRequest({
      schemaVersion: 1,
      authorityDate: '2026-10-02',
      runId: 'synthetic',
      evaluations: entries,
    }).evaluations.map((evaluation: Evaluation) =>
      reportObservation({
        evaluation,
        censusDate: owningCensusDate(evaluation.recordedAt),
        eventKey: evaluationKey('synthetic', evaluation),
        id: observationKey('synthetic', evaluation),
      })
    ) as ReturnType<typeof reportObservation>[];
  const report = (observations: ReturnType<typeof archived>) =>
    applyCudyrMonthlySources(
      buildCudyrReport(confirmedReportInput({ sourcePolicy: 'eloisa_only', observations })),
      []
    );
  const summary = (data: ReturnType<typeof report>) => {
    const row = data.rows[0]!;
    const { eligible, categorized } = buildCudyrMonthlyIndicator(data, new Date(data.generatedAt));
    return {
      status: row.cudyrStatus,
      category: row.evaluation?.category ?? null,
      count: row.evaluationCount,
      eligible,
      categorized,
    };
  };
  const REVIEW = { status: 'por_revisar', category: null, categorized: 0 };

  describe('CUDYR application saved several times in the source (CUD-11)', () => {
    it('counts an identical triple save once and keeps every archived copy', () => {
      const data = report(archived(['1', '2', '3'].map(id => source(id))));
      expect(summary(data)).toMatchObject({
        status: 'registrado',
        category: 'C2',
        count: 1,
        eligible: 1,
        categorized: 1,
      });
      expect(data.observations).toHaveLength(3);
    });

    it('keeps any differing item, score, category, author or role field and invalid times in review', () => {
      const cases: [string, Partial<Evaluation>][] = [
        ['category', { category: 'C3' }],
        ['dependency', { dependencyScore: 10 }],
        ['risk', { riskScore: 9 }],
        ['authorId', { authorId: 'other' }],
        ['author', { author: 'Otra persona' }],
        ['roleId', { authorRoleId: '1' }],
        ['role', { authorRole: 'Médico' }],
        ['fieldId', { items: items.map((x, i) => (i === 2 ? { ...x, fieldId: '15' } : x)) }],
        ...items.map((_, k): [string, Partial<Evaluation>] => [
          'item-' + k,
          { items: items.map((x, i) => (i === k ? { ...x, value: '3' } : x)) },
        ]),
      ];
      for (const [key, patch] of cases)
        expect(
          summary(report(archived([source('a'), source('b'), source('c', patch)]))),
          key
        ).toMatchObject(REVIEW);
      for (const time of ['', 'invalid']) {
        const observations = archived([source('a'), source('b')]);
        observations.forEach(o => {
          o.evaluation.recordedAt = time;
        });
        expect(summary(report(observations)), time).toMatchObject(REVIEW);
      }
    });

    it('keeps annulled applications and their versions in the archive', () => {
      for (const [key, events] of Object.entries({
        'one-live-one-void': [source('a'), source('b', { isDeleted: true })],
        'two-live-one-void': [source('a'), source('b', { isDeleted: true }), source('c')],
        'void-revision': [
          source('a'),
          source('a', { sourceVersion: 'void', isDeleted: true }),
          source('b'),
        ],
        'all-void': [source('a', { isDeleted: true }), source('b', { isDeleted: true })],
      })) {
        const data = report(archived(events));
        expect(data.rows[0]!.warnings.join(' '), key).toContain('anulada');
        expect(data.observations.filter(x => x.evaluation.isDeleted)).toHaveLength(
          events.filter(x => x.isDeleted).length
        );
        expect(summary(data).category, key).toBe(key === 'all-void' ? null : 'C2');
      }
    });

    it('keeps review when two items swap clinical dimension with equal totals', () => {
      const swapped = items.map(x =>
        x.fieldId === '1' ? { ...x, typeId: 2 } : x.fieldId === '7' ? { ...x, typeId: 1 } : x
      );
      const data = report(archived([source('a'), source('b', { items: swapped })]));
      expect(summary(data)).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('compares every archived version, not only the fullest one', () => {
      const swapped = items.map(x =>
        x.fieldId === '1' ? { ...x, typeId: 2 } : x.fieldId === '7' ? { ...x, typeId: 1 } : x
      );
      const events = [
        source('a'),
        source('a', { sourceVersion: 'v2', items: swapped }),
        source('b'),
      ];
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when archived versions identify two different authors', () => {
      const events = ['a', 'b'].flatMap(id => [
        source(id, {
          author: '',
          authorId: 'author-' + id,
          authorRoleId: '',
          authorRole: '',
          sourceVersion: 'v1',
        }),
        source(id, { author: '', authorId: '', sourceVersion: 'v2' }),
      ]);
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when no author is documented for either event', () => {
      const events = ['a', 'b'].map(id => source(id, { authorId: '', author: '' }));
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });

    it('keeps review when the role is not documented for either event', () => {
      const events = ['a', 'b'].map(id => source(id, { authorRoleId: '', authorRole: '' }));
      expect(summary(report(archived(events)))).toMatchObject({ ...REVIEW, count: 2 });
    });
  });
});

describe('cudyrEpisodelessExclusion', () => {
  const DAY = '2026-10-02';
  const DISCHARGE_ID = `rayen-egreso:P123456785:${DAY}`;
  const now = new Date('2026-10-05T15:00:00Z');
  const discharge = (patch: Partial<DischargeData> = {}): DischargeData => ({
    id: DISCHARGE_ID,
    bedName: '',
    bedId: '',
    bedType: '',
    patientName: 'Paciente Pasaporte Sintético',
    rut: 'P123456785',
    diagnosis: '',
    time: '03:10',
    status: 'Vivo',
    ...patch,
  });
  const exclusion = (patch: Partial<CudyrDailyExclusion> = {}): CudyrDailyExclusion => ({
    id: 'a'.repeat(64),
    date: DAY,
    clinicalEpisodeId: '',
    dischargeId: DISCHARGE_ID,
    revision: 1,
    operationId: '00000000-0000-4000-8000-000000000001',
    reason: 'under_eight_hours',
    note: 'Revisado en la ficha de origen.',
    source: 'manual',
    updatedAt: '2026-10-05T14:00:00Z',
    updatedBy: {
      uid: 'reviewer',
      name: 'Revisora',
      email: 'r@example.com',
      role: 'nurse_hospital',
    },
    ...patch,
  });
  const report = (exclusions: CudyrDailyExclusion[], beds = {}) =>
    buildCudyrReport(
      reportInput({
        from: DAY,
        to: DAY,
        records: [{ ...reportRecord(DAY, beds), discharges: [discharge()] }],
        exclusions,
        coverage: [{ date: DAY, state: 'disponible', lastSyncedAt: '', runId: '' }],
      })
    );

  describe('daily exception on a discharge row without episode', () => {
    it('keeps the day pending until a person excludes that exact discharge, then verifies it', () => {
      const before = report([]);
      expect(before.rows).toHaveLength(1);
      expect(before.rows[0]).toMatchObject({ clinicalEpisodeId: '', eligibility: 'por_revisar' });
      expect(cudyrArchiveCoverage(before, now)[0].state).toBe('pending');

      const after = report([exclusion()]);
      expect(after.rows[0]).toMatchObject({
        eligibility: 'no_elegible',
        exclusion: { dischargeId: DISCHARGE_ID, reason: 'under_eight_hours' },
      });
      expect(cudyrArchiveCoverage(after, now)[0].state).toBe('complete');
    });

    it('never attaches to another discharge, another day, a withdrawn decision or an episode row', () => {
      for (const other of [
        exclusion({ dischargeId: `rayen-egreso:bed-R2:${DAY}` }),
        exclusion({ date: '2026-10-03' }),
        exclusion({ reason: null }),
      ])
        expect(report([other]).rows[0].eligibility).toBe('por_revisar');
      // An episode row is never matched by a discharge-keyed decision, nor by an empty episode.
      const withEpisode = report([exclusion()], { R1: reportPatient() });
      const episodeRow = withEpisode.rows.find(
        row => row.clinicalEpisodeId === 'synthetic-episode'
      );
      expect(episodeRow?.exclusion).toBeUndefined();
    });
  });
});

describe('cudyrEssentialLayout', () => {
  const sample = () => {
    const data = buildCudyrReport(confirmedReportInput());
    const base = data.rows[0];
    base.evaluation!.category = 'C2';
    data.rows = [
      { ...base, key: 'one', date: '2026-10-01', patientName: 'Primera sintética' },
      { ...base, key: 'two', date: '2026-10-02', group: 'media' as const },
      ...Array.from({ length: 3 }, (_, i) => ({
        ...base,
        key: 'missing-' + i,
        date: '2026-10-02',
        patientName: `Sin registro ${i}`,
        cudyrStatus: 'sin_registro_observado' as const,
        evaluation: null,
      })),
      {
        ...base,
        key: 'excluded',
        date: '2026-10-02',
        eligibility: 'no_elegible' as const,
        eligibilityReason: 'Cuna RN sano',
        modality: 'cuna' as const,
      },
      {
        ...base,
        key: 'excluded-empty',
        date: '2026-10-02',
        eligibility: 'no_elegible' as const,
        eligibilityReason: 'CMA',
        modality: 'cma' as const,
        evaluation: null,
      },
    ];
    return data;
  };

  describe('monthly CUDYR format and calculation reconciliation', () => {
    it('roundtrips daily detail and weighted monthly totals in the legacy grid', async () => {
      const data = sample();
      const expected = cudyrReportTotals(data.rows);
      expect(expected).toMatchObject({ eligible: 5, categorized: 2, excluded: 2 });
      const { workbook: built } = await buildCudyrEssentialWorkbook(data);
      const workbook = new Workbook();
      await workbook.xlsx.load(await built.xlsx.writeBuffer());
      const summary = workbook.getWorksheet('Resumen CUDYR Mensual')!;
      const day = workbook.getWorksheet('02-10-2026')!;
      expect(summary.rowCount).toBe(26);
      expect(summary.getCell('A24').value).toBe(
        '2 / 5 pacientes-día elegibles = 40%. Acumulado ponderado por pacientes-día.'
      );
      expect(summary.getCell('A25').value).toContain('Elegibilidad:');
      expect(summary.getCell('A26').value).toContain('No elegibles:');
      expect(day.getCell('B19').value).toBe(4);
      expect(day.getCell('B20').value).toBe(1);
      expect(day.getCell('B21').result).toBe(25);
      expect(summary.getCell('B20').result).toBe(expected.eligible);
      expect(summary.getCell('B21').result).toBe(expected.categorized);
      expect(summary.getCell('B22').result).toBe(40); // Not (100% + 25%) / 2.
      expect(summary.getCell('B20').formula).toContain("'02-10-2026'!B19");
      expect(summary.getCell('B11').result).toBe(1); // C2, intermedia.
      expect(summary.getCell('C11').result).toBe(1); // C2, media.
      expect(day.getCell('A24').value).toBe('Cama · Eloísa');
      expect(day.getCell('H30').value).toBe('No aplica');
      expect(day.getCell('I29').value).toBe('No elegible');
      expect(day.getCell('E29').value).toBeTruthy(); // Excluded result retained.
      for (const sheet of workbook.worksheets) {
        expect(sheet.getCell('B3').value).toBe('Cama intermedia');
        expect(sheet.getCell('C3').value).toBe('Cama media');
      }
      expect(day.getCell('B21').formula).toBe('IF(B19=0,"",ROUND(B20/B19*100,0))');
    });

    it('keeps unknown scores, author and time absent while retaining valid historical evidence', async () => {
      const data = sample();
      const row = data.rows[0];
      row.patientName = '=HYPERLINK("https://invalid.example")';
      row.rut = '0012345-K';
      row.evaluation = {
        ...row.evaluation!,
        author: '',
        recordedAt: '',
        dependencyScore: null,
        riskScore: null,
      };
      row.monthlyEvidence = {
        reportId: 'synthetic',
        state: 'found',
        sourceDate: '2026-10-02',
        checkedAt: data.generatedAt,
      };
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      const reopened = new Workbook();
      await reopened.xlsx.load(await workbook.xlsx.writeBuffer());
      const day = reopened.getWorksheet('01-10-2026')!;
      expect(day.getCell('C25').value).toBe(row.patientName);
      expect(day.getCell('C25').formula).toBeUndefined();
      expect(day.getCell('D25').value).toBe('0012345-K');
      expect(day.getCell('E25').value).toBe(row.evaluation.category);
      expect(day.getCell('G25').value).toBe('No informado');
      expect(day.getRow(24).values).not.toEqual(
        expect.arrayContaining(['P. dependencia', 'P. riesgo', 'Origen CUDYR'])
      );
      expect(day.columnCount).toBe(10);
      expect(day.getCell('B20').value).toBe(1);
    });

    it('does not present missing census or zero eligible days as 0% compliance', async () => {
      const data = sample();
      data.coverage = data.coverage.filter(day => day.date !== '2026-10-03');
      const { workbook } = await buildCudyrEssentialWorkbook(data);
      expect(workbook.getWorksheet('03-10-2026')!.getCell('A2').value).toContain('Sin censo');
      expect(workbook.getWorksheet('03-10-2026')!.getCell('B19').value).toBeNull();
      expect(workbook.getWorksheet('04-10-2026')!.getCell('B21').result).not.toBe(0);
      expect(workbook.getWorksheet('Resumen CUDYR Mensual')!.getCell('A2').value).toContain(
        'por verificar'
      );
    });
  });
});
