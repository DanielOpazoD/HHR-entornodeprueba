import { resolveEpisodeCensusTargetDate } from '@/features/census/components/global-search/episodeGroupingController';
import { describe, expect, it } from 'vitest';
import { buildPatientEpisodeTimelineState } from '@/features/census/components/global-search/patientEpisodeTimelineController';
import type { MasterPatient } from '@/types/domain/patientMaster';
import type { PatientHistoryResult } from '@/features/census/services/patientHistoryService';

const basePatient: MasterPatient = {
  rut: '1.000.122-6',
  fullName: 'Isut Rebolesu Litus',
  forecast: 'Fonasa',
  gender: 'Femenino',
  birthDate: '1966-09-03',
  createdAt: 1,
  updatedAt: 1,
  hospitalizations: [
    {
      id: 'ing-1',
      type: 'Ingreso',
      date: '2026-04-07',
      diagnosis: 'ICC',
      bedName: 'H1C1',
    },
  ],
};

describe('buildPatientEpisodeTimelineState', () => {
  it('returns grouped episodes and count for an open episode without history', () => {
    const state = buildPatientEpisodeTimelineState(basePatient, null);

    expect(state.hasEpisodes).toBe(true);
    expect(state.episodeCount).toBe(1);
    expect(state.groupedEpisodes[0].discharge).toBeNull();
  });

  it('reconciles grouped episodes with history before returning timeline state', () => {
    const history: PatientHistoryResult = {
      patientName: basePatient.fullName,
      rut: basePatient.rut,
      totalDays: 8,
      firstSeen: '2026-04-07',
      lastSeen: '2026-04-15',
      movements: [
        {
          date: '2026-04-07',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'admission',
        },
        {
          date: '2026-04-15',
          bedId: 'H1C1',
          bedName: 'H1C1',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
        },
      ],
    };

    const state = buildPatientEpisodeTimelineState(basePatient, history);

    expect(state.episodeCount).toBe(1);
    expect(state.groupedEpisodes[0].discharge?.type).toBe('Egreso');
    expect(state.groupedEpisodes[0].discharge?.date).toBe('2026-04-15');
  });

  it('reconstructs episodes from movement history when the master index lacks hospitalizations', () => {
    const patientWithoutIndexedEpisodes: MasterPatient = {
      ...basePatient,
      hospitalizations: [],
      lastAdmission: undefined,
      lastDischarge: undefined,
    };
    const history: PatientHistoryResult = {
      patientName: 'Tisigef Cunonoc Pagorim',
      rut: '10.000.109-8',
      totalDays: 3,
      firstSeen: '2026-02-02',
      lastSeen: '2026-02-05',
      movements: [
        {
          date: '2026-02-02',
          bedId: 'R3',
          bedName: 'R3',
          bedType: 'MEDIA',
          type: 'admission',
          details: 'Urgencias',
          time: '14:00',
        },
        {
          date: '2026-02-05',
          bedId: 'R3',
          bedName: 'R3',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
          time: '10:00',
        },
      ],
    };

    const state = buildPatientEpisodeTimelineState(patientWithoutIndexedEpisodes, history);

    expect(state.hasEpisodes).toBe(true);
    expect(state.episodeCount).toBe(1);
    expect(state.groupedEpisodes[0].admission).toEqual(
      expect.objectContaining({
        type: 'Ingreso',
        date: '2026-02-02',
        bedName: 'R3',
      })
    );
    expect(state.groupedEpisodes[0].discharge).toEqual(
      expect.objectContaining({
        type: 'Egreso',
        date: '2026-02-05',
        bedName: 'R3',
      })
    );
  });

  it('uses movement history as truth when the master index only has the latest hospitalization', () => {
    const patientWithPartialIndex: MasterPatient = {
      ...basePatient,
      rut: '10.000.109-8',
      fullName: 'Tisigef Cunonoc Pagorim',
      hospitalizations: [
        {
          id: 'latest',
          type: 'Ingreso',
          date: '2026-04-12',
          diagnosis: 'ACV',
          bedName: 'H2C2',
        },
      ],
      lastAdmission: '2026-04-12',
      lastDischarge: '2026-04-24',
    };
    const history: PatientHistoryResult = {
      patientName: patientWithPartialIndex.fullName,
      rut: patientWithPartialIndex.rut,
      totalDays: 29,
      firstSeen: '2026-03-26',
      lastSeen: '2026-04-24',
      movements: [
        {
          date: '2026-03-26',
          bedId: 'H3C1',
          bedName: 'H3C1',
          bedType: 'MEDIA',
          type: 'admission',
        },
        {
          date: '2026-04-06',
          bedId: 'H4C1',
          bedName: 'H4C1',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
        },
        {
          date: '2026-04-12',
          bedId: 'H2C2',
          bedName: 'H2C2',
          bedType: 'MEDIA',
          type: 'admission',
        },
        {
          date: '2026-04-24',
          bedId: 'H2C2',
          bedName: 'H2C2',
          bedType: 'MEDIA',
          type: 'discharge',
          details: 'Domicilio (Habitual)',
        },
      ],
    };

    const state = buildPatientEpisodeTimelineState(patientWithPartialIndex, history);

    expect(state.episodeCount).toBe(2);
    expect(state.groupedEpisodes.map(episode => episode.admission.date)).toEqual([
      '2026-04-12',
      '2026-03-26',
    ]);
    expect(state.groupedEpisodes.map(episode => episode.discharge?.date)).toEqual([
      '2026-04-24',
      '2026-04-06',
    ]);
  });

  const bed = { bedId: 'R1', bedName: 'R1', bedType: 'MEDIA' };
  const history: PatientHistoryResult = {
    rut: basePatient.rut,
    patientName: basePatient.fullName,
    totalDays: 1,
    firstSeen: '2026-04-07',
    lastSeen: '2026-04-09',
    movements: [
      { ...bed, date: '2026-04-07', type: 'admission', clinicalEpisodeId: 'ep_A' },
      { ...bed, date: '2026-04-08', type: 'admission', clinicalEpisodeId: 'ep_B' },
      { ...bed, date: '2026-04-09', type: 'discharge', clinicalEpisodeId: 'ep_B' },
    ],
  };
  it('never borrows another admission’s discharge, ID or last census', () => {
    const [recent, older] = buildPatientEpisodeTimelineState(basePatient, history).groupedEpisodes;
    expect(recent.discharge?.date).toBe(history.lastSeen);
    expect(older).toMatchObject({ discharge: null, clinicalEpisodeId: 'ep_A', daysOfStay: null });
    expect(resolveEpisodeCensusTargetDate(older, history.lastSeen)).toBe(history.firstSeen);
  });
  it('pairs a same-day transfer with its own stay even when the new bed is recorded first', () => {
    const [recent, older] = buildPatientEpisodeTimelineState(basePatient, {
      ...history,
      movements: [
        ...history.movements.slice(0, 2),
        { ...bed, date: '2026-04-08', type: 'transfer', clinicalEpisodeId: 'ep_A' },
      ],
    }).groupedEpisodes;
    expect(recent).toMatchObject({ clinicalEpisodeId: 'ep_B', discharge: null });
    expect(older.discharge?.type).toBe('Traslado');
  });
  it('does not promote a legacy key from the master', () => {
    expect(
      buildPatientEpisodeTimelineState(
        { ...basePatient, lastClinicalEpisodeId: 'legacy_ep_a' },
        null
      ).groupedEpisodes[0].clinicalEpisodeId
    ).toBeUndefined();
  });

  it('does not copy an earlier stay ID from an outdated master onto a new admission', () => {
    const latest = { ...basePatient, lastAdmission: '2026-04-08', lastClinicalEpisodeId: 'ep_A' };
    const state = buildPatientEpisodeTimelineState(latest, {
      ...history,
      movements: [
        { ...bed, type: 'admission', date: '2026-04-07', clinicalEpisodeId: 'ep_A' },
        { ...bed, type: 'admission', date: '2026-04-08' },
      ],
    });
    expect(state.groupedEpisodes[0].clinicalEpisodeId).toBeUndefined();
  });
  it('avoids date-only document lookup when an unmatched exit belongs to a different stay that day', () => {
    const date = '2026-04-07';
    const state = buildPatientEpisodeTimelineState(basePatient, {
      ...history,
      movements: [
        { ...bed, type: 'admission', date, clinicalEpisodeId: 'ep_B' },
        { ...bed, type: 'discharge', date, clinicalEpisodeId: 'ep_A', admissionDate: date },
      ],
    });
    expect(state.groupedEpisodes.find(e => e.clinicalEpisodeId === 'ep_B')).toMatchObject({
      discharge: null,
      sharedAdmissionDate: true,
    });
  });
});
