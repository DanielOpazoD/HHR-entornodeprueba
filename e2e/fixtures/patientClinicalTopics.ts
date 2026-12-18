import type { Page } from '@playwright/test';

export type PatientClinicalTopic =
  'Ficha clínica' | 'Laboratorio' | 'Imágenes' | 'Documentos' | 'Explorador clínico';

const ACCESS_KEY: Record<PatientClinicalTopic, string> = {
  'Ficha clínica': 'ficha',
  Laboratorio: 'laboratory',
  Imágenes: 'imaging',
  Documentos: 'documents',
  'Explorador clínico': 'explorer',
};

/** Opens a patient's topic as a user does: the bed's access button, then its sector of the ring. */
export const openPatientClinicalTopic = async (
  page: Page,
  bedId: string,
  topic: PatientClinicalTopic
): Promise<void> => {
  await page.getByTestId(`clinical-access-${bedId}`).click();
  const item = page.getByTestId(`clinical-access-${ACCESS_KEY[topic]}-${bedId}`);
  // The explorer's focus ring rotates continuously. Click the stationary icon at its centre.
  await (topic === 'Explorador clínico' ? item.locator('image') : item).click();
};
