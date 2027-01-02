import {
  render,
  renderHook,
  type RenderHookOptions,
  type RenderOptions,
} from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { StaffContext, useStaffContext, type StaffContextType } from '@/context/StaffContext';

export const createTestStaffValue = (
  overrides: Partial<StaffContextType> = {}
): StaffContextType => ({
  nursesList: [],
  setNursesList: vi.fn(),
  nursesLoading: false,
  tensList: [],
  setTensList: vi.fn(),
  tensLoading: false,
  professionalsCatalog: [],
  setProfessionalsCatalog: vi.fn(),
  professionalsLoading: false,
  showNurseManager: false,
  setShowNurseManager: vi.fn(),
  showTensManager: false,
  setShowTensManager: vi.fn(),
  ...overrides,
});

export type TestStaffSource = StaffContextType | (() => StaffContextType);

type Wrapper = NonNullable<RenderOptions['wrapper']>;

/** `src/tests/setup.ts` doubles StaffContext in DOM tests, and that double ignores providers. */
const AssertStaffReachesContext = ({ expected }: { expected: StaffContextType }) => {
  if (useStaffContext() !== expected) {
    throw new Error(
      "Add vi.unmock('@/context/StaffContext') to this test: useStaffContext is still mocked"
    );
  }
  return null;
};

export const createStaffWrapper = (staff: TestStaffSource, Inner: Wrapper = React.Fragment) =>
  function StaffTestWrapper({ children }: { children: React.ReactNode }) {
    const value = typeof staff === 'function' ? staff() : staff;
    return (
      <StaffContext.Provider value={value}>
        <AssertStaffReachesContext expected={value} />
        <Inner>{children}</Inner>
      </StaffContext.Provider>
    );
  };

export const createStaffRenderHook =
  (staff: TestStaffSource, Inner?: Wrapper) =>
  <Result, Props>(callback: (props: Props) => Result, options?: RenderHookOptions<Props>) =>
    renderHook(callback, {
      ...options,
      wrapper: createStaffWrapper(staff, options?.wrapper ?? Inner),
    });

export const createStaffRender =
  (staff: TestStaffSource, Inner?: Wrapper) =>
  (element: React.ReactElement, options?: Omit<RenderOptions, 'queries'>) =>
    render(element, { ...options, wrapper: createStaffWrapper(staff, options?.wrapper ?? Inner) });
