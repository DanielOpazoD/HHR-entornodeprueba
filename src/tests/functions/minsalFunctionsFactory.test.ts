import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { createMinsalFunctions } = require('../../../functions/lib/minsal/minsalFunctions.js');

type FakeFirestoreDoc = Record<string, unknown>;

const createHospitalFirestore = ({
  dailyRecords = {},
  reclassifications = {},
}: {
  dailyRecords?: Record<string, FakeFirestoreDoc>;
  reclassifications?: Record<string, FakeFirestoreDoc>;
}) => {
  const state = {
    dailyRecords: { ...dailyRecords },
    analyticsSpecialtyReclassifications: { ...reclassifications },
    auditLogs: {} as Record<string, FakeFirestoreDoc>,
  };
  const writes: Array<{ path: string; data: FakeFirestoreDoc }> = [];

  const buildCollection = (collectionPath: string, collectionName: keyof typeof state) => {
    const applyFilters = (filters: Array<[string, string, string]>) =>
      Object.entries(state[collectionName]).filter(([, value]) =>
        filters.every(([field, operator, expected]) => {
          const actual = String(value[field] || '');
          if (operator === '>=') return actual >= expected;
          if (operator === '<=') return actual <= expected;
          if (operator === '==') return actual === expected;
          return false;
        })
      );

    const buildQuery = (filters: Array<[string, string, string]>) => ({
      where: (field: string, operator: string, value: string) =>
        buildQuery([...filters, [field, operator, value]]),
      get: vi.fn().mockResolvedValue({
        forEach: (callback: (doc: { id: string; data: () => FakeFirestoreDoc }) => void) => {
          applyFilters(filters).forEach(([id, value]) => callback({ id, data: () => value }));
        },
      }),
    });

    return {
      doc: (docId?: string) => {
        const resolvedId = docId || `auto-${Object.keys(state[collectionName]).length + 1}`;
        return {
          get: vi.fn().mockResolvedValue({
            exists: Boolean(state[collectionName][resolvedId]),
            id: resolvedId,
            data: () => state[collectionName][resolvedId],
          }),
          set: vi.fn().mockImplementation(async (data: FakeFirestoreDoc) => {
            state[collectionName][resolvedId] = data;
            writes.push({
              path: `${collectionPath}/${resolvedId}`,
              data,
            });
          }),
        };
      },
      where: (field: string, operator: string, value: string) =>
        buildQuery([[field, operator, value]]),
    };
  };

  const firestore = {
    collection: (_rootName: string) => ({
      doc: (hospitalId: string) => ({
        collection: (collectionName: keyof typeof state) =>
          buildCollection(`hospitals/${hospitalId}/${collectionName}`, collectionName),
      }),
    }),
  };

  return { firestore, state, writes };
};

describe('functions minsalFunctions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated calls', async () => {
    const functionsApi = createMinsalFunctions({
      firestore: { collection: vi.fn() },
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn(),
    });

    await expect(
      functionsApi.calculateMinsalStatsSantiago.run({ data: {}, auth: null })
    ).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('returns computed statistics for a valid request', async () => {
    const get = vi.fn().mockResolvedValue({
      forEach: (
        callback: (doc: {
          data: () => {
            date: string;
            beds: Record<string, unknown>;
            discharges: unknown[];
            transfers: unknown[];
          };
        }) => void
      ) => {
        callback({ data: () => ({ date: '2026-03-01', beds: {}, discharges: [], transfers: [] }) });
      },
    });
    const whereEnd = vi.fn(() => ({ get }));
    const whereStart = vi.fn(() => ({ where: whereEnd }));

    const firestore = {
      collection: () => ({
        doc: () => ({
          collection: () => ({
            where: whereStart,
          }),
        }),
      }),
    };

    const functionsApi = createMinsalFunctions({
      firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
    });

    const result = await functionsApi.calculateMinsalStatsSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        startDate: '2026-03-01',
        endDate: '2026-03-02',
      },
      auth: { token: { email: 'user@example.com' } },
    });

    expect(result.totalDays).toBe(1);
    expect(get).toHaveBeenCalled();
  });

  it('allows admins to persist a statistical specialty reclassification with audit metadata', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-03-05': {
          date: '2026-03-05',
          beds: {},
          discharges: [
            {
              id: 'd-1',
              patientName: 'Alta Reclasificada',
              rut: '11.111.111-1',
              diagnosis: 'Diagnóstico',
              status: 'Vivo',
              specialty: 'Oftalmología',
              time: '10:00',
            },
          ],
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    const result = await functionsApi.setMinsalSpecialtyReclassificationSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        date: '2026-03-05',
        movementKind: 'discharge',
        movementId: 'd-1',
        reportingSpecialty: 'Cirugía',
      },
      auth: {
        uid: 'admin-uid',
        token: {
          email: 'admin@example.com',
          name: 'Admin HHR',
        },
      },
      rawRequest: {
        ip: '203.0.113.9',
        get: (header: string) => (header.toLowerCase() === 'user-agent' ? 'TestAgent' : ''),
      },
    });

    const saved = fake.state.analyticsSpecialtyReclassifications['2026-03-05_discharge_d-1'];
    expect(result).toEqual({ ok: true, active: true });
    expect(saved).toMatchObject({
      date: '2026-03-05',
      movementKind: 'discharge',
      movementId: 'd-1',
      originalSpecialty: 'Oftalmología',
      reportingSpecialty: 'Cirugía',
      active: true,
      updatedByUid: 'admin-uid',
      updatedByEmail: 'admin@example.com',
      updatedByName: 'Admin HHR',
      clientIp: '203.0.113.9',
      userAgent: 'TestAgent',
    });
    expect(Object.values(fake.state.auditLogs)[0]).toMatchObject({
      action: 'STATISTICAL_SPECIALTY_RECLASSIFIED',
      entityType: 'statistics',
      entityId: '2026-03-05_discharge_d-1',
      recordDate: '2026-03-05',
    });
  });

  it('deactivates a persisted statistical specialty reclassification without deleting audit history', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-03-05': {
          date: '2026-03-05',
          beds: {},
          discharges: [
            {
              id: 'd-1',
              patientName: 'Alta Reclasificada',
              rut: '11.111.111-1',
              diagnosis: 'Diagnóstico',
              status: 'Vivo',
              specialty: 'Oftalmología',
              time: '10:00',
            },
          ],
        },
      },
      reclassifications: {
        '2026-03-05_discharge_d-1': {
          date: '2026-03-05',
          movementKind: 'discharge',
          movementId: 'd-1',
          originalSpecialty: 'Oftalmología',
          reportingSpecialty: 'Cirugía',
          active: true,
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    const result = await functionsApi.setMinsalSpecialtyReclassificationSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        date: '2026-03-05',
        movementKind: 'discharge',
        movementId: 'd-1',
        reportingSpecialty: null,
      },
      auth: {
        uid: 'admin-uid',
        token: {
          email: 'admin@example.com',
          name: 'Admin HHR',
        },
      },
      rawRequest: {
        headers: {
          'x-forwarded-for': '198.51.100.11, 10.0.0.1',
          'user-agent': 'DeactivateAgent',
        },
      },
    });

    const saved = fake.state.analyticsSpecialtyReclassifications['2026-03-05_discharge_d-1'];
    expect(result).toEqual({ ok: true, active: false });
    expect(saved).toMatchObject({
      date: '2026-03-05',
      movementKind: 'discharge',
      movementId: 'd-1',
      originalSpecialty: 'Oftalmología',
      reportingSpecialty: null,
      active: false,
      clientIp: '10.0.0.1',
      userAgent: 'DeactivateAgent',
    });
    expect(Object.values(fake.state.auditLogs)[0]).toMatchObject({
      action: 'STATISTICAL_SPECIALTY_RECLASSIFIED',
      entityType: 'statistics',
      entityId: '2026-03-05_discharge_d-1',
      details: expect.objectContaining({
        reportingSpecialty: null,
        active: false,
        clientIp: '10.0.0.1',
      }),
    });
  });

  it('rejects non-admin attempts to persist statistical specialty reclassifications', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-03-05': {
          date: '2026-03-05',
          beds: {},
          discharges: [{ id: 'd-1', specialty: 'Oftalmología' }],
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
      resolveRoleForEmail: vi.fn().mockResolvedValue('doctor_specialist'),
    });

    await expect(
      functionsApi.setMinsalSpecialtyReclassificationSantiago.run({
        data: {
          hospitalId: 'hanga_roa',
          date: '2026-03-05',
          movementKind: 'discharge',
          movementId: 'd-1',
          reportingSpecialty: 'Cirugía',
        },
        auth: { uid: 'doctor-uid', token: { email: 'doctor@example.com' } },
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('loads active reclassifications from Firestore for remote statistics instead of trusting client payload', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-03-05': {
          date: '2026-03-05',
          beds: {},
          discharges: [
            {
              id: 'd-1',
              patientName: 'Alta Reclasificada',
              rut: '11.111.111-1',
              diagnosis: 'Diagnóstico',
              status: 'Vivo',
              specialty: 'Oftalmología',
              time: '10:00',
            },
          ],
        },
      },
      reclassifications: {
        '2026-03-05_discharge_d-1': {
          date: '2026-03-05',
          movementKind: 'discharge',
          movementId: 'd-1',
          originalSpecialty: 'Oftalmología',
          reportingSpecialty: 'Cirugía',
          active: true,
        },
        '2026-03-05_discharge_inactive': {
          date: '2026-03-05',
          movementKind: 'discharge',
          movementId: 'inactive',
          originalSpecialty: 'Oftalmología',
          reportingSpecialty: 'Med Interna',
          active: false,
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
    });

    const result = await functionsApi.calculateMinsalStatsSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        startDate: '2026-03-05',
        endDate: '2026-03-05',
        options: {
          specialtyReclassifications: [
            {
              date: '2026-03-05',
              movementKind: 'discharge',
              movementId: 'd-1',
              specialty: 'Traumatología',
            },
          ],
        },
      },
      auth: { token: { email: 'user@example.com' } },
    });

    expect(
      result.porEspecialidad.find(
        (item: { specialty: string }) => item.specialty === 'Traumatología'
      )
    ).toBeUndefined();
    expect(
      result.porEspecialidad.find((item: { specialty: string }) => item.specialty === 'Cirugía')
        ?.egresos
    ).toBe(1);
  });

  it('computes canonical rotation index, specialty mortality including transfers, and Aerocardal/FACH transfer counters', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-03-01': {
          date: '2026-03-01',
          beds: {
            R1: {
              patientName: 'Paciente Cirugía',
              rut: '11.111.111-1',
              pathology: 'Postop',
              specialty: 'Cirugía',
              admissionDate: '2026-03-01',
              isBlocked: false,
            },
            R2: { isBlocked: true },
          },
          discharges: [
            {
              id: 'd-1',
              patientName: 'Paciente Fallecido',
              rut: '22.222.222-2',
              diagnosis: 'Sepsis',
              status: 'Fallecido',
              specialty: 'Cirugía',
              admissionDate: '2026-02-27',
              time: '10:00',
            },
          ],
          transfers: [
            {
              id: 't-1',
              patientName: 'Paciente Aero',
              rut: '33.333.333-3',
              diagnosis: 'Politrauma',
              specialty: 'Cirugía',
              admissionDate: '2026-02-28',
              evacuationMethod: 'Aerocardal',
              time: '12:00',
            },
            {
              id: 't-2',
              patientName: 'Paciente FACH',
              rut: '44.444.444-4',
              diagnosis: 'TEC',
              specialty: 'Cirugía',
              admissionDate: '2026-03-01',
              evacuationMethod: 'Avión FACH',
              time: '14:00',
            },
          ],
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
    });

    const result = await functionsApi.calculateMinsalStatsSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        startDate: '2026-03-01',
        endDate: '2026-03-05',
      },
      auth: { token: { email: 'user@example.com' } },
    });

    // 1 day with data, capacity 12 - 1 blocked = 11 diasCamaDisponibles; 3 exits -> (3 * 30) / 11 = 8.18 -> 8.2
    expect(result.diasCamaDisponibles).toBe(11);
    expect(result.egresosTotal).toBe(3);
    expect(result.indiceRotacion).toBe(8.2);
    const cirugia = result.porEspecialidad.find(
      (item: { specialty: string }) => item.specialty === 'Cirugía'
    );
    // 1 fallecimiento / (1 egreso + 2 traslados) = 33.33%
    expect(cirugia?.tasaMortalidad).toBeCloseTo(33.33, 1);
    expect(cirugia?.egresosList).toHaveLength(3);
    expect(cirugia?.aerocardal).toBe(1);
    expect(cirugia?.fach).toBe(1);
    expect(cirugia?.aerocardalList).toHaveLength(1);
    expect(cirugia?.fachList).toHaveLength(1);
  });

  it('sanitizes unexpected internal errors without leaking raw exception details to clients', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const brokenFirestore = {
      collection: () => ({
        doc: () => ({
          collection: () => ({
            where: () => ({
              where: () => ({
                get: vi.fn().mockRejectedValue(new Error('secret-firestore-index-detail')),
              }),
            }),
          }),
        }),
      }),
    };
    const functionsApi = createMinsalFunctions({
      firestore: brokenFirestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
    });

    await expect(
      functionsApi.calculateMinsalStatsSantiago.run({
        data: {
          hospitalId: 'hanga_roa',
          startDate: '2026-03-01',
          endDate: '2026-03-05',
        },
        auth: { token: { email: 'user@example.com' } },
      })
    ).rejects.toMatchObject({
      code: 'internal',
      message: 'Error calculating MINSAL statistics.',
    });
    expect(consoleErrorSpy).toHaveBeenCalled();
    consoleErrorSpy.mockRestore();
  });

  it('captures multi-day boundary date corrections and backdated movements symmetrically on the server callable', async () => {
    const fake = createHospitalFirestore({
      dailyRecords: {
        '2026-01-30': {
          date: '2026-01-30',
          beds: {
            R1: {
              patientName: 'Paciente Limite',
              rut: '11.222.333-4',
              clinicalEpisodeId: 'ep_boundary_server',
              pathology: 'Diagnóstico',
              specialty: 'Medicina Interna',
              admissionDate: '2026-01-29',
              isBlocked: false,
            },
          },
          discharges: [
            {
              id: 'd-jan30-to-feb1',
              clinicalEpisodeId: 'ep_boundary_server',
              patientName: 'Paciente Limite',
              rut: '11.222.333-4',
              diagnosis: 'Diagnóstico',
              status: 'Vivo',
              specialty: 'Medicina Interna',
              admissionDate: '2026-01-29',
              movementDate: '2026-02-01',
              movementDateSource: 'manual',
              time: '10:00',
            },
          ],
          transfers: [],
          cma: [],
        },
        '2026-02-02': {
          date: '2026-02-02',
          beds: {},
          discharges: [],
          transfers: [
            {
              id: 't-feb2-to-jan31',
              clinicalEpisodeId: 'ep_backdated_server',
              patientName: 'Paciente Retroactivo',
              rut: '22.333.444-5',
              diagnosis: 'Traslado',
              specialty: 'Cirugía',
              admissionDate: '2026-01-28',
              movementDate: '2026-01-31',
              movementDateSource: 'manual',
              evacuationMethod: 'Avión comercial',
              time: '14:00',
            },
          ],
          cma: [],
        },
      },
      reclassifications: {
        '2026-01-30_discharge_d-jan30-to-feb1': {
          date: '2026-01-30',
          movementKind: 'discharge',
          movementId: 'd-jan30-to-feb1',
          originalSpecialty: 'Medicina Interna',
          reportingSpecialty: 'Cirugía',
          active: true,
        },
      },
    });

    const functionsApi = createMinsalFunctions({
      firestore: fake.firestore,
      hospitalCapacity: 12,
      hasCallableClinicalAccess: vi.fn().mockResolvedValue(true),
    });

    const febResult = await functionsApi.calculateMinsalStatsSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        startDate: '2026-02-01',
        endDate: '2026-02-28',
      },
      auth: { token: { email: 'user@example.com' } },
    });
    expect(febResult.egresosTotal).toBe(1);
    expect(febResult.promedioDiasEstada).toBe(3);
    expect(febResult.porEspecialidad[0]?.specialty).toBe('Cirugía');

    const janResult = await functionsApi.calculateMinsalStatsSantiago.run({
      data: {
        hospitalId: 'hanga_roa',
        startDate: '2026-01-01',
        endDate: '2026-01-31',
      },
      auth: { token: { email: 'user@example.com' } },
    });
    expect(janResult.egresosTotal).toBe(1);
    expect(janResult.egresosTraslados).toBe(1);
    expect(janResult.promedioDiasEstada).toBe(3);
  });
});
