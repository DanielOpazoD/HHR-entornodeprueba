// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CensusRouteView } from '@/app-shell/routing/CensusRouteView';

const routeState = vi.hoisted(() => ({
  censusProps: null as Record<string, unknown> | null,
}));

vi.mock('@/features/census/census-view', () => ({
  CensusView: (props: Record<string, unknown>) => {
    routeState.censusProps = props;
    return <div data-testid="census-route-view" />;
  },
}));

vi.mock('@/features/handoff/medical-handoff-spreadsheet', () => ({
  MedicalHandoffSpreadsheetAction: ({ record }: { record: { date: string } }) => (
    <button type="button" data-testid="handoff-action" data-date={record.date} />
  ),
}));

describe('CensusRouteView', () => {
  it('injects the spreadsheet action when medical handoff access is allowed', () => {
    render(
      <CensusRouteView
        selectedDay={15}
        selectedMonth={2}
        currentDateString="2026-02-15"
        showBedManagerModal={false}
        onCloseBedManagerModal={vi.fn()}
        canOpenMedicalHandoffSpreadsheet={true}
      />
    );

    expect(screen.getByTestId('census-route-view')).toBeInTheDocument();
    const renderAction = routeState.censusProps?.renderMedicalHandoffAction;
    expect(renderAction).toEqual(expect.any(Function));

    const context = {
      record: { date: '2026-02-15', beds: {} },
      visibleBeds: [],
      professionalsCatalog: [],
    };
    const renderSpreadsheetAction = renderAction as (
      context: Record<string, unknown>
    ) => React.ReactNode;
    const action = render(renderSpreadsheetAction(context) as React.ReactElement);
    expect(action.getByTestId('handoff-action')).toHaveAttribute('data-date', '2026-02-15');
  });

  it('does not inject the action without access', () => {
    render(
      <CensusRouteView
        selectedDay={15}
        selectedMonth={2}
        currentDateString="2026-02-15"
        showBedManagerModal={false}
        onCloseBedManagerModal={vi.fn()}
      />
    );

    expect(routeState.censusProps?.renderMedicalHandoffAction).toBeUndefined();
  });
});
