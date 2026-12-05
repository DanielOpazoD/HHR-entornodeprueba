// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DateStripDayButtons } from '@/components/layout/date-strip/DateStripDayButtons';

describe('DateStripDayButtons day prefetch', () => {
  it('prefetches hovered/focused selectable days and skips selected or blocked future days', () => {
    const onPrefetchDay = vi.fn();
    render(
      <DateStripDayButtons
        selectedDay={3}
        setSelectedDay={vi.fn()}
        daysInMonth={31}
        existingDaysInMonth={[1, 2, 3]}
        selectedYear={2026}
        selectedMonth={11}
        calendarToday="2026-12-03"
        clinicalToday="2026-12-03"
        currentModule="CENSUS"
        onPrefetchDay={onPrefetchDay}
      />
    );

    const day2Button = screen.getByRole('button', { name: /2 de diciembre/i });
    const day3Button = screen.getByRole('button', { name: /3 de diciembre.*hoy/i });
    const day5Button = screen.getByRole('button', { name: /5 de diciembre/i });

    fireEvent.pointerEnter(day2Button);
    expect(onPrefetchDay).toHaveBeenCalledWith('2026-12-02');

    onPrefetchDay.mockClear();
    fireEvent.pointerEnter(day3Button);
    fireEvent.pointerEnter(day5Button);
    expect(onPrefetchDay).not.toHaveBeenCalled();
  });
});
