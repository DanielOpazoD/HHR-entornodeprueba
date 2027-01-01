// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { buildCudyrViewModel } from '@/features/cudyr/controllers/cudyrViewModelController';
import { CudyrArchiveStatus } from '@/features/cudyr/components/CudyrArchiveStatus';
import { applyLocalPendingCudyrOverlay } from '@/services/cudyr/cudyrMonthProjectionMerge';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { confirmedReportInput } from '../../services/cudyr/reportFixtures';

it.each(['unapproved', 'pending', 'saved'] as const)(
  'shows the actual official persistence state: %s',
  state => {
    const data = buildCudyrReport(confirmedReportInput());
    if (state !== 'unapproved')
      data.coverage.forEach(day => {
        day.reconstructionApproval = {
          approvedAt: data.generatedAt,
          approvedBy: 'Responsable',
          reason: 'Comprobado',
        };
      });
    if (state === 'saved') data.officialSnapshot = { version: 'v1', savedAt: data.generatedAt };
    const { archive } = buildCudyrViewModel({
      data,
      date: data.to,
      filter: 'all',
      selectedRowKey: '',
      busy: false,
      error: '',
    });
    render(<CudyrArchiveStatus data={data} archive={archive} busy={false} error="" />);
    expect(
      screen.getByText(
        state === 'saved'
          ? 'Oficial · guardado en HHR'
          : state === 'pending'
            ? 'Copia oficial pendiente'
            : 'Datos consultados en HHR'
      )
    ).toBeInTheDocument();
    if (state !== 'saved')
      expect(screen.queryByText('Oficial · guardado en HHR')).not.toBeInTheDocument();
  }
);

const wholeMonth = () => {
  const data = buildCudyrReport(confirmedReportInput());
  const days = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`);
  return {
    ...data,
    from: '2026-09-01',
    to: '2026-09-30',
    rows: [],
    issues: [] as string[],
    dayStatuses: undefined,
    coverage: days.map(date => ({ ...data.coverage[0]!, date, state: 'disponible' as const })),
    archivedCoverage: days.map(date => ({ date, state: 'complete' as const, reason: '' })),
  };
};
const renderStatus = (data: ReturnType<typeof wholeMonth>) => {
  const view = buildCudyrViewModel({
    data,
    date: data.to,
    filter: 'all',
    selectedRowKey: '',
    busy: false,
    error: '',
  });
  render(
    <CudyrArchiveStatus
      data={data}
      archive={view.archive}
      busy={false}
      error=""
      canApprove
      onApproved={vi.fn()}
    />
  );
  return view;
};

it('counts only the day a pending save touches, and still blocks export and approval', () => {
  const view = renderStatus(
    applyLocalPendingCudyrOverlay(wholeMonth(), [
      { clinicalEpisodeId: 'ep-sin-fila', dates: ['2026-09-20'] },
    ]) as ReturnType<typeof wholeMonth>
  );
  expect(screen.getByText(/CUDYR verificados · 29\/30 días/)).toBeInTheDocument();
  expect(screen.getByText('1 día pendiente')).toBeInTheDocument();
  expect(view.canExport).toBe(false);
  expect(screen.queryByText('Aprobar censo reconstruido')).not.toBeInTheDocument();
});

it('keeps every day pending when the month itself could not be read', () => {
  renderStatus({ ...wholeMonth(), issues: ['Lectura incompleta de Firebase.'] });
  expect(screen.getByText(/CUDYR verificados · 0\/30 días/)).toBeInTheDocument();
});

it('offers the approval only when the whole month is on screen', () => {
  const month = wholeMonth();
  renderStatus(month);
  expect(screen.getByText('Aprobar censo reconstruido')).toBeInTheDocument();
  cleanup();

  renderStatus({
    ...month,
    to: '2026-09-10',
    coverage: month.coverage.slice(0, 10),
    archivedCoverage: month.archivedCoverage.slice(0, 10),
  });
  expect(screen.queryByText('Aprobar censo reconstruido')).not.toBeInTheDocument();
  expect(screen.getByText(/abra su último día, 30-09-2026/)).toBeInTheDocument();
});
