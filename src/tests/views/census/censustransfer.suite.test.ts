import { BEDS } from '@/constants/beds';
import {
  DEFAULT_EVACUATION_METHOD,
  DEFAULT_RECEIVING_CENTER,
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_AEROCARDAL,
} from '@/constants/clinicalMovementConstants';
import type { TransferState } from '@/domain/censusActionContracts';
import {
  RADIAL_VIEW_RADIUS,
  radialLabelPath,
  resolveRadialCenter,
} from '@/features/census/components/patient-row/clinicalAccessRadialGeometry';
import { collectDuplicateActiveEpisodeIds } from '@/features/census/components/patient-row/clinicalDerivedDayContext';
import { applyTransferStateUpdate } from '@/features/census/controllers/censusTransferStateController';
import {
  buildTransferRowActions,
  getTransferCenterLabel,
  getTransferEscortLabel,
  TRANSFERS_TABLE_HEADERS,
} from '@/features/census/controllers/censusTransfersTableController';
import {
  buildEmptyDayPromptProps,
  buildRegisterContentProps,
  resolveCensusDayView,
  resolveCensusViewBranch,
} from '@/features/census/controllers/censusViewController';
import {
  buildBedEpisodeBindings,
  countActiveClinicalDocumentsByBed,
  projectClinicalDocumentPresence,
} from '@/features/census/controllers/clinicalDocumentPresenceController';
import type { BedEpisodeBinding } from '@/features/census/controllers/clinicalDocumentPresenceController';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import type { RemoteSyncRuntimeStatus } from '@/services/repositories/repositoryConfig';
import { collectClinicalDerivedEpisodes } from '@/services/storage/clinicalDerivedContract';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import { describe, expect, it, vi } from 'vitest';

describe('censusTransferStateController', () => {
  const baseState: TransferState = {
    bedId: 'R1',
    isOpen: true,
    evacuationMethod: DEFAULT_EVACUATION_METHOD,
    evacuationMethodOther: '',
    receivingCenter: DEFAULT_RECEIVING_CENTER,
    receivingCenterOther: '',
    transferEscort: DEFAULT_TRANSFER_ESCORT,
  };

  describe('censusTransferStateController', () => {
    it('normalizes evacuation method and clears escort for Aerocardal', () => {
      const result = applyTransferStateUpdate(
        baseState,
        'evacuationMethod',
        EVACUATION_METHOD_AEROCARDAL
      );

      expect(result.evacuationMethod).toBe(EVACUATION_METHOD_AEROCARDAL);
      expect(result.transferEscort).toBe('');
    });

    it('normalizes unknown evacuation method to default', () => {
      const result = applyTransferStateUpdate(baseState, 'evacuationMethod', 'INVALID');
      expect(result.evacuationMethod).toBe(DEFAULT_EVACUATION_METHOD);
    });

    it('normalizes unknown receiving center to default', () => {
      const result = applyTransferStateUpdate(baseState, 'receivingCenter', 'INVALID');
      expect(result.receivingCenter).toBe(DEFAULT_RECEIVING_CENTER);
    });

    it('updates free-text fields and escort directly', () => {
      const withEvacuationOther = applyTransferStateUpdate(
        baseState,
        'evacuationMethodOther',
        'Helicóptero privado'
      );
      const withCenterOther = applyTransferStateUpdate(
        withEvacuationOther,
        'receivingCenterOther',
        'Centro X'
      );
      const withEscort = applyTransferStateUpdate(withCenterOther, 'transferEscort', 'Matrona');

      expect(withEscort.evacuationMethodOther).toBe('Helicóptero privado');
      expect(withEscort.receivingCenterOther).toBe('Centro X');
      expect(withEscort.transferEscort).toBe('Matrona');
    });
  });
});

describe('censusTransfersTableController', () => {
  describe('censusTransfersTableController', () => {
    it('defines stable table headers for transfers section', () => {
      expect(TRANSFERS_TABLE_HEADERS.map(header => header.label)).toEqual([
        'Cama',
        'Paciente',
        'Diagnóstico',
        'Medio',
        'Centro Destino',
        'Fecha',
        'Acciones',
      ]);
    });

    it('formats transfer center and escort display labels', () => {
      const customCenter = DataFactory.createMockTransfer({
        receivingCenter: 'Otro',
        receivingCenterOther: 'Centro X',
        transferEscort: 'Enfermera A',
        evacuationMethod: 'Ambulancia',
      });
      const aerocardal = DataFactory.createMockTransfer({
        receivingCenter: 'Hospital Y',
        transferEscort: 'Enfermera B',
        evacuationMethod: 'Aerocardal',
      });

      expect(getTransferCenterLabel(customCenter)).toBe('Centro X');
      expect(getTransferCenterLabel(aerocardal)).toBe('Hospital Y');
      expect(getTransferEscortLabel(customCenter)).toBe('Acompaña: Enfermera A');
      expect(getTransferEscortLabel(aerocardal)).toBeNull();
    });

    it('builds transfer row action descriptors that invoke handlers', () => {
      const transfer = DataFactory.createMockTransfer({ id: 't-2' });
      let undoCalledWith = '';
      let editedId = '';
      let deleteCalledWith = '';
      let homeCalledWith = '';
      let cmaCalledWith = '';

      const actions = buildTransferRowActions(transfer, {
        undoTransfer: id => {
          undoCalledWith = id;
        },
        editTransfer: entry => {
          editedId = entry.id;
        },
        deleteTransfer: id => {
          deleteCalledWith = id;
        },
        convertTransferToHomeDischarge: id => {
          homeCalledWith = id;
        },
        convertTransferToCma: id => {
          cmaCalledWith = id;
        },
      });

      expect(actions.map(action => action.kind)).toEqual([
        'undo',
        'edit',
        'convert',
        'convert',
        'delete',
      ]);
      expect(actions.map(action => action.title)).toContain('Convertir a alta domicilio');
      expect(actions.map(action => action.title)).toContain('Convertir a CMA');

      actions[0].onClick();
      actions[1].onClick();
      actions[2].onClick();
      actions[3].onClick();
      actions[4].onClick();

      expect(undoCalledWith).toBe('t-2');
      expect(editedId).toBe('t-2');
      expect(deleteCalledWith).toBe('t-2');
      expect(homeCalledWith).toBe('t-2');
      expect(cmaCalledWith).toBe('t-2');
    });
  });
});

describe('censusViewController', () => {
  describe('censusViewController', () => {
    it('returns empty branch when record has no beds', () => {
      expect(resolveCensusViewBranch({ beds: null })).toBe('empty');
    });

    it('returns register branch when record exists', () => {
      expect(resolveCensusViewBranch({ beds: {} })).toBe('register');
    });

    it('builds empty day prompt props without reshaping values', () => {
      const onCreateDay = vi.fn();
      const result = buildEmptyDayPromptProps({
        selectedDay: 14,
        selectedMonth: 2,
        currentDateString: '2026-03-14',
        copySource: { status: 'available', date: '2026-03-13' },
        onCreateDay,
        readOnly: false,
        emptyStateDiagnostic: {
          source: 'remote_missing',
          message: 'Firebase y la copia local no tienen registro para esta fecha.',
        },
      });

      expect(result).toEqual({
        selectedDay: 14,
        selectedMonth: 2,
        currentDateString: '2026-03-14',
        copySource: { status: 'available', date: '2026-03-13' },
        onCreateDay,
        readOnly: false,
        emptyStateDiagnostic: {
          source: 'remote_missing',
          message: 'Firebase y la copia local no tienen registro para esta fecha.',
        },
      });
    });

    it('builds register content props without dropping fields', () => {
      const onCloseBedManagerModal = vi.fn();
      const result = buildRegisterContentProps({
        currentDateString: '2026-03-14',
        readOnly: true,
        beds: {},
        visibleBeds: [],
        marginStyle: { padding: '0 12px' },
        stats: null,
        showBedManagerModal: true,
        onCloseBedManagerModal,
      });

      expect(result).toEqual({
        currentDateString: '2026-03-14',
        readOnly: true,
        beds: {},
        visibleBeds: [],
        marginStyle: { padding: '0 12px' },
        stats: null,
        showBedManagerModal: true,
        onCloseBedManagerModal,
      });
    });

    describe('the census day view', () => {
      const registerContentProps = buildRegisterContentProps({
        currentDateString: '2026-03-14',
        readOnly: false,
        beds: {},
        visibleBeds: [],
        marginStyle: {},
        stats: null,
        showBedManagerModal: false,
        onCloseBedManagerModal: vi.fn(),
      });
      const emptyDayPromptProps = buildEmptyDayPromptProps({
        selectedDay: 14,
        selectedMonth: 2,
        currentDateString: '2026-03-14',
        copySource: { status: 'available', date: '2026-03-13' },
        onCreateDay: vi.fn(),
        readOnly: false,
      });

      // What main painted before the closed state (af579367f), measured for every combination.
      // Columns: remote runtime ready or local_only | remote runtime still bootstrapping.
      const withoutRecord: Record<DailyRecordBootstrapPhase, [string, string]> = {
        local_only: ['loading', 'loading'],
        remote_runtime_bootstrapping: ['loading', 'loading'],
        // #1624: a cached miss keeps the day loading; it is not a failed check.
        remote_record_bootstrapping: ['loading', 'loading'],
        remote_record_timeout: ['readFailed', 'readFailed'],
        record_ready: ['loading', 'loading'],
        confirmed_empty: ['confirmedEmpty', 'loading'],
      };
      const remoteStatuses: RemoteSyncRuntimeStatus[] = ['ready', 'local_only', 'bootstrapping'];
      const rows = remoteStatuses.flatMap(remoteSyncStatus =>
        (Object.keys(withoutRecord) as DailyRecordBootstrapPhase[]).map(
          bootstrapPhase => [remoteSyncStatus, bootstrapPhase] as const
        )
      );

      it.each(rows)(
        'without a record, remote %s and phase %s',
        (remoteSyncStatus, bootstrapPhase) => {
          const view = resolveCensusDayView({
            registerContentProps: null,
            emptyDayPromptProps,
            remoteSyncStatus,
            bootstrapPhase,
          });
          expect(view.kind).toBe(
            withoutRecord[bootstrapPhase][remoteSyncStatus === 'bootstrapping' ? 1 : 0]
          );
          if (view.kind === 'confirmedEmpty')
            expect(view.emptyDayPromptProps).toBe(emptyDayPromptProps);
        }
      );

      it.each(rows)('with a record, remote %s and phase %s', (remoteSyncStatus, bootstrapPhase) => {
        expect(
          resolveCensusDayView({
            registerContentProps,
            emptyDayPromptProps: null,
            remoteSyncStatus,
            bootstrapPhase,
          })
        ).toEqual({ kind: 'register', registerContentProps });
      });
    });
  });
});

describe('clinicalAccessRadialGeometry', () => {
  const viewport = { width: 1280, height: 832 };
  const button = (left: number, top: number) => ({ left, top, width: 30, height: 30 });

  describe('clinicalAccessRadialGeometry', () => {
    it('centres the ring on its button when it fits on screen', () => {
      expect(resolveRadialCenter(button(400, 300), viewport)).toEqual({ x: 415, y: 315 });
    });

    it('moves the ring in only as far as needed near an edge', () => {
      const reach = RADIAL_VIEW_RADIUS + 10;
      expect(resolveRadialCenter(button(0, 10), viewport)).toEqual({ x: reach, y: reach });
      expect(resolveRadialCenter(button(1270, 820), viewport)).toEqual({
        x: viewport.width - reach,
        y: viewport.height - reach,
      });
    });

    it('writes the bottom label the other way round so it never reads upside down', () => {
      // Clockwise arcs use sweep 1; the bottom one runs counter-clockwise, from right to left.
      expect(radialLabelPath('ficha')).toMatch(/ 0 0 1 /);
      expect(radialLabelPath('imaging')).toMatch(/ 0 0 0 /);
    });
  });
});

describe('clinicalDerivedDayContext', () => {
  // The census table counts holders without loading the overlay; both must agree on which ids the
  // overlay leaves embedded (D4). Synthetic beds only.
  const cases: Array<[string, Record<string, unknown>]> = [
    [
      'mother and newborn are distinct episodes',
      { R1: { clinicalEpisodeId: 'ep_mother', clinicalCrib: { clinicalEpisodeId: 'ep_newborn' } } },
    ],
    [
      'a crib that repeats its mother id',
      { R1: { clinicalEpisodeId: 'ep_same', clinicalCrib: { clinicalEpisodeId: 'ep_same' } } },
    ],
    [
      'a newborn in its own bed and still in the crib',
      {
        R1: { clinicalEpisodeId: 'ep_mother', clinicalCrib: { clinicalEpisodeId: 'ep_newborn' } },
        R2: { clinicalEpisodeId: 'ep_newborn' },
      },
    ],
    [
      'a blocked bed that keeps an old id',
      { R1: { clinicalEpisodeId: 'ep_a' }, R2: { clinicalEpisodeId: 'ep_a', isBlocked: true } },
    ],
    [
      'ids that only differ by surrounding spaces',
      { R1: { clinicalEpisodeId: ' ep_a' }, R2: { clinicalEpisodeId: 'ep_a ' } },
    ],
    [
      'invalid document ids are still counted',
      { R1: { clinicalEpisodeId: 'ep/a' }, R2: { clinicalEpisodeId: 'ep/a' } },
    ],
    [
      'empty, missing and non-string ids',
      {
        R1: { clinicalEpisodeId: '' },
        R2: { clinicalEpisodeId: '' },
        R3: { clinicalEpisodeId: 7 },
        R4: null,
        R5: {},
      },
    ],
  ];

  describe('clinicalDerived day context (D4 duplicates)', () => {
    it.each(cases)('agrees with the overlay: %s', (_label, beds) => {
      expect(collectDuplicateActiveEpisodeIds(beds)).toEqual(
        collectClinicalDerivedEpisodes({ beds }).duplicateEpisodeIds
      );
    });

    it('reports the repeated ids', () => {
      expect(collectDuplicateActiveEpisodeIds(cases[2]![1])).toEqual(['ep_newborn']);
      expect(collectDuplicateActiveEpisodeIds(undefined)).toEqual([]);
    });
  });
});

describe('clinicalDocumentPresenceController', () => {
  const bindings: BedEpisodeBinding[] = [
    { bedId: 'R1', episodeKey: 'ep_canonical_r1' },
    { bedId: 'R2', episodeKey: 'ep_canonical_r2' },
    { bedId: 'NEO1', episodeKey: 'ep_canonical_neo' },
  ];

  const records = [
    { status: 'published', episodeKey: 'ep_canonical_r1' },
    { status: 'draft', episodeKey: 'ep_canonical_r1' },
    { status: 'published', episodeKey: 'ep_canonical_r2' },
    { status: 'archived', episodeKey: 'ep_canonical_r1' },
    { status: 'archived', episodeKey: 'ep_canonical_neo' },
  ];

  describe('clinicalDocumentPresenceController', () => {
    describe('buildBedEpisodeBindings', () => {
      it('binds occupied patients exclusively to their canonical clinicalEpisodeId', () => {
        const result = buildBedEpisodeBindings([
          {
            kind: 'occupied',
            id: 'row-r1',
            bed: { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false },
            data: DataFactory.createMockPatient('R1', {
              patientName: 'Paciente nuevo',
              rut: '11.111.111-1',
              admissionDate: '2026-03-06',
              admissionTime: '15:00',
              clinicalEpisodeId: 'ep_current_admission',
            }),
            isSubRow: false,
          },
        ]);

        expect(result).toEqual([
          {
            bedId: 'R1',
            currentPatientRut: '11.111.111-1',
            episodeKey: 'ep_current_admission',
          },
        ]);
      });
    });

    it('counts drafts and published documents for the episode and excludes archives', () => {
      expect(countActiveClinicalDocumentsByBed(bindings, records)).toEqual({
        R1: 2,
        R2: 1,
        NEO1: 0,
      });
    });

    it('returns zero per bound bed after a successful empty read', () => {
      expect(countActiveClinicalDocumentsByBed(bindings, [])).toEqual({ R1: 0, R2: 0, NEO1: 0 });
      expect(countActiveClinicalDocumentsByBed([], records)).toEqual({});
    });
  });

  it('checks the status of each document at most once across 20 beds', () => {
    let statusReads = 0;
    const beds = Array.from({ length: 20 }, (_, i) => ({ bedId: `B${i}`, episodeKey: `ep${i}` }));
    const documents = Array.from({ length: 300 }, (_, i) => ({
      episodeKey: `ep${i % 20}`,
      get status() {
        statusReads++;
        return 'draft';
      },
    }));
    const counts = countActiveClinicalDocumentsByBed(beds, documents);
    expect(Object.values(counts)).toEqual(Array(20).fill(15));
    console.info('DOCUMENT_STATUS_VISITS', statusReads);
    expect(statusReads).toBeLessThanOrEqual(documents.length);
  });

  it('enforces exact episode match, archived exclusion and patient identity in document counts', () => {
    const counts = countActiveClinicalDocumentsByBed(
      [
        {
          bedId: 'R1',
          episodeKey: 'ep_canonical',
          currentPatientRut: '12.345.678-K',
        },
        { bedId: 'R2', episodeKey: 'ep_canonical', currentPatientRut: '9-0' },
        { bedId: 'R3', episodeKey: 'ep_absent' },
      ],
      [
        { episodeKey: 'ep_canonical', status: 'draft', patientRut: '12345678-k' },
        { episodeKey: 'legacy_tuple', status: 'published', patientRut: '12.345.678-K' },
        { episodeKey: 'ep_canonical', status: 'archived', patientRut: '12.345.678-K' },
        { episodeKey: 'ep_canonical', status: 'published', patientRut: '9-0' },
        { episodeKey: 'ep_canonical', status: 'draft' },
        { episodeKey: 'unrelated', status: 'published', patientRut: '12.345.678-K' },
      ]
    );
    expect(counts).toEqual({ R1: 2, R2: 2, R3: 0 });
  });

  describe('clinical document presence for census rows', () => {
    it('builds episode bindings only for main occupied rows with rut and admission date', () => {
      const unifiedRows: UnifiedBedRow[] = [
        {
          kind: 'occupied',
          id: 'R1-main',
          bed: BEDS.find(bed => bed.id === 'R1')!,
          data: DataFactory.createMockPatient('R1', {
            patientName: 'Main',
            clinicalEpisodeId: 'ep_canonical_r1',
            rut: '11.111.111-1',
            admissionDate: '2026-03-05',
            admissionTime: '08:30',
          }),
          isSubRow: false,
        },
        {
          kind: 'occupied',
          id: 'R1-crib',
          bed: BEDS.find(bed => bed.id === 'R1')!,
          data: DataFactory.createMockPatient('R1-crib', {
            patientName: 'Baby',
            rut: '22.222.222-2',
            admissionDate: '2026-03-05',
          }),
          isSubRow: true,
        },
        {
          kind: 'occupied',
          id: 'R2-main',
          bed: BEDS.find(bed => bed.id === 'R2')!,
          data: DataFactory.createMockPatient('R2', {
            patientName: 'No rut',
            rut: '',
            admissionDate: '2026-03-05',
          }),
          isSubRow: false,
        },
      ];

      expect(buildBedEpisodeBindings(unifiedRows)).toEqual([
        {
          bedId: 'R1',
          episodeKey: 'ep_canonical_r1',
          currentPatientRut: '11.111.111-1',
        },
      ]);
    });

    it('keeps document presence when the same episode moves to a different bed', () => {
      const bindings = [
        {
          bedId: 'R3',
          episodeKey: 'ep_shared_hospitalization',
          currentPatientRut: '11.111.111-1',
        },
      ];
      const documents = [
        {
          status: 'draft',
          episodeKey: 'ep_shared_hospitalization',
          patientRut: '11.111.111-1',
        },
      ];

      expect(countActiveClinicalDocumentsByBed(bindings, documents)).toEqual({ R3: 1 });
    });

    it('does not show previous same-day admission documents when the current episode has a canonical id', () => {
      const bindings = [
        {
          bedId: 'R4',
          episodeKey: 'ep_afternoon_readmission',
          currentPatientRut: '11.111.111-1',
        },
      ];
      const documents = [
        {
          status: 'draft',
          episodeKey: '11.111.111-1__2026-03-05__08:00',
          patientRut: '11.111.111-1',
        },
        {
          status: 'draft',
          episodeKey: '11.111.111-1__2026-03-05',
          patientRut: '11.111.111-1',
        },
      ];

      expect(countActiveClinicalDocumentsByBed(bindings, documents)).toEqual({ R4: 0 });
    });

    it('does not count documents from another patient even if an episode key collides', () => {
      const bindings = [
        {
          bedId: 'R1',
          episodeKey: '11.111.111-1__2026-03-05',
          currentPatientRut: '11.111.111-1',
        },
      ];
      const documents = [
        {
          status: 'draft',
          episodeKey: '11.111.111-1__2026-03-05',
          patientRut: '22.222.222-2',
        },
      ];

      expect(countActiveClinicalDocumentsByBed(bindings, documents)).toEqual({ R1: 0 });
    });

    it('matches passports by full alphanumeric identity and never collides on stripped digits or patientFields mismatch', () => {
      const bindings = [
        {
          bedId: 'R3',
          episodeKey: 'ep_passport_r3',
          currentPatientRut: 'C6XXXVHG5',
        },
      ];

      const projected = projectClinicalDocumentPresence([
        // Same passport (case/separator variant): matches
        { status: 'draft', episodeKey: 'ep_passport_r3', patientRut: 'c6-xxxvhg5' },
        // Different passport sharing only digits "65": must NOT match
        { status: 'draft', episodeKey: 'ep_passport_r3', patientRut: 'A6B5' },
        // Chilean RUT sharing digits "65": must NOT match passport
        { status: 'draft', episodeKey: 'ep_passport_r3', patientRut: '6-5' },
        // Empty patientRut with mismatched patientFields.rut: must NOT match (viewer also rejects)
        {
          status: 'draft',
          episodeKey: 'ep_passport_r3',
          patientRut: '',
          patientFields: [{ id: 'rut', value: '10.000.102-0' }],
        },
        // Placeholder patientRut with matching passport in patientFields: matches
        {
          status: 'draft',
          episodeKey: 'ep_passport_r3',
          patientRut: 'SIN RUT',
          patientFields: [{ id: 'rut', value: 'C6XXXVHG5' }],
        },
      ]);

      expect(countActiveClinicalDocumentsByBed(bindings, projected)).toEqual({ R3: 2 });
    });
  });
});
