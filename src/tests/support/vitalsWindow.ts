import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/** Rows of the vital signs table that hold a control; none while there is no table. */
export const vitalsControls = (): HTMLElement[] =>
  screen.queryAllByRole('button', { name: /^(\d\d:\d\d|Sin hora)/ });

/** Waits for the table to show that many controls. */
export const findVitalsControls = async (count: number): Promise<HTMLElement[]> => {
  await waitFor(() => expect(vitalsControls()).toHaveLength(count));
  return vitalsControls();
};
