import { beforeEach, describe, expect, it } from 'vitest';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { getLabResults, saveLabResults } from '@/features/laboratory/services/labFirestoreService';
import type { SyslabExamDetail, SyslabExamItem } from '@/types/domain/labExamTypes';

describe('labFirestoreService (session-scoped memory cache)', () => {
  const exams: SyslabExamItem[] = [
    {
      id: '43091921',
      link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=43091921',
      date: '19/04/2026',
      time: '20:30:45',
      patientName: 'RAUL ARAKI',
      origin: 'HOSPITALIZADO',
      exams: ['QUIMICA/ORINA'],
    },
    {
      id: '43091922',
      link: 'http://10.4.69.90/syslab/detalleexamenes.php?id=43091922',
      date: '20/04/2026',
      time: '08:15:00',
      patientName: 'RAUL ARAKI',
      origin: 'HOSPITALIZADO',
      exams: ['HEMOGRAMA'],
    },
  ];

  const firstDetail: SyslabExamDetail[] = [
    {
      url: exams[0].link!,
      findings: [
        {
          section: 'QUIMICA/ORINA',
          analysis: 'Rel. Proteinuria/Creatininuria',
          result: '136,2',
          unit: '',
          refValue: '< 200,0',
        },
      ],
    },
  ];

  const secondDetail: SyslabExamDetail[] = [
    {
      url: exams[1].link!,
      findings: [
        {
          section: 'HEMOGRAMA',
          analysis: 'Hemoglobina',
          result: '13.4',
          unit: 'g/dL',
          refValue: '12-16',
        },
      ],
    },
  ];

  beforeEach(() => {
    setSessionGeneration('session-lab-reset');
    setSessionGeneration('session-lab-a');
  });

  it('returns null when no lab results have been cached for the patient in this session', async () => {
    await expect(getLabResults('11.111.111-1')).resolves.toBeNull();
  });

  it('caches and merges parsed exams by normalized RUT within the active session', async () => {
    await saveLabResults('1.000.116-1', 'Raul Araki', firstDetail, exams);
    await saveLabResults('1000116-1', 'Raul Araki', secondDetail, exams);

    const cached = await getLabResults('1.000.116-1');
    expect(cached).toMatchObject({
      rut: '1000116-1',
      patientName: 'Raul Araki',
    });
    expect(Object.keys(cached?.exams ?? {}).sort()).toEqual(['43091921', '43091922']);
  });

  it('clears cached patient lab results synchronously when the session changes', async () => {
    await saveLabResults('1.000.116-1', 'Raul Araki', firstDetail, exams);
    expect(await getLabResults('1.000.116-1')).not.toBeNull();

    setSessionGeneration('session-lab-b');
    expect(await getLabResults('1.000.116-1')).toBeNull();
  });
});
