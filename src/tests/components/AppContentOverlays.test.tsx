// @vitest-environment jsdom
import React from 'react';
import { render as rtlRender, screen } from '@testing-library/react';
import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest';
import {
  createShellCensusEmailMock,
  createShellModalMock,
  createShellReminderCenterMock,
  createShellRuntimeMock,
  createShellUiMock,
  flushLazyBypassComponents,
} from './appContentTestUtils';

vi.mock('@/components/ui/lazyWithRetry', async () => {
  const { createLazyWithRetryBypass } = await import('./appContentTestUtils');
  return createLazyWithRetryBypass();
});

import { AppContentOverlays } from '@/components/layout/app-content/AppContentOverlays';
import {
  ReminderCenterContext,
  type ReminderCenterContextValue,
} from '@/context/reminderCenterContextContract';

vi.mock('@/components/layout/StorageStatusBadge', () => ({
  default: () => <div data-testid="storage-badge">StorageStatusBadge</div>,
}));

const overlayViews = {
  CensusEmailConfigModal: () => <div data-testid="email-modal">EmailModal</div>,
  GlobalPatientSearchModal: () => <div data-testid="patient-search-modal">PatientSearchModal</div>,
  ReminderModal: () => <div data-testid="reminder-modal">ReminderModal</div>,
};

beforeAll(flushLazyBypassComponents);

describe('AppContentOverlays', () => {
  let reminderCenterValue: ReminderCenterContextValue = createShellReminderCenterMock({
    isOpen: false,
  });

  const render = (element: React.ReactElement) =>
    rtlRender(
      <ReminderCenterContext.Provider value={reminderCenterValue}>
        {element}
      </ReminderCenterContext.Provider>
    );

  const buildUi = (overrides?: Parameters<typeof createShellUiMock>[0]) =>
    createShellUiMock(overrides);

  const buildRuntime = (showEmailConfig = true) =>
    createShellRuntimeMock({
      censusEmail: createShellCensusEmailMock({ showEmailConfig }),
    });

  beforeEach(() => {
    vi.clearAllMocks();
    reminderCenterValue = createShellReminderCenterMock({ isOpen: false });
  });

  it('mounts active shell overlays without a second storage warning', () => {
    render(
      <AppContentOverlays ui={buildUi()} runtime={buildRuntime()} overlayViews={overlayViews} />
    );

    expect(screen.queryByTestId('reminder-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('patient-search-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('storage-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('email-modal')).toBeInTheDocument();
  });

  it('loads the reminder modal only when the reminder center is open', () => {
    reminderCenterValue = createShellReminderCenterMock({ isOpen: true });

    render(
      <AppContentOverlays ui={buildUi()} runtime={buildRuntime()} overlayViews={overlayViews} />
    );

    expect(screen.getByTestId('reminder-modal')).toBeInTheDocument();
  });

  it('mounts patient search only when the modal is open', () => {
    render(
      <AppContentOverlays
        ui={buildUi({ patientSearchModal: createShellModalMock({ isOpen: true }) })}
        runtime={buildRuntime()}
        overlayViews={overlayViews}
      />
    );

    expect(screen.getByTestId('patient-search-modal')).toBeInTheDocument();
  });

  it('hides the census email config modal when the flag is disabled', () => {
    render(
      <AppContentOverlays
        ui={buildUi()}
        runtime={buildRuntime(false)}
        overlayViews={overlayViews}
      />
    );

    expect(screen.queryByTestId('email-modal')).not.toBeInTheDocument();
  });
});
