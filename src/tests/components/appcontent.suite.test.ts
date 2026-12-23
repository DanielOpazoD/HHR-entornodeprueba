import {
  buildOpenCensusDateHandler,
  resolveCensusDateSelection,
} from '@/components/layout/app-content/appContentCensusDateController';
import {
  shouldRenderBookmarkBar,
  shouldRenderDateStrip,
} from '@/components/layout/app-content/appContentVisibilityController';
import {
  resolveEmailButtonUiState,
  resolveSaveButtonUiState,
} from '@/components/layout/date-strip/actions/dateStripActionStateController';
import {
  buildDayDateString,
  classifyDateStripDay,
} from '@/components/layout/date-strip/dateStripDayClassification';
import {
  resolveDateStripDayWindow,
  resolveDateStripVisibleDays,
  resolveIsFutureDayBlocked,
} from '@/components/layout/date-strip/dateStripDayWindowController';
import {
  resolveMonthLandingDay,
  resolveShiftedMonthYear,
} from '@/components/layout/date-strip/dateStripNavigationController';
import {
  buildBookmarkInput,
  createBookmarkEditorInitialState,
  DEFAULT_BOOKMARK_ICON,
  normalizeBookmarkUrl,
} from '@/features/bookmarks/controllers/bookmarkEditorController';
import {
  clampBookmarkBarOffset,
  resolveBookmarkBarAlignmentClass,
} from '@/features/bookmarks/hooks/useBookmarkBarPreferences';
import { resolveDeviceMenuPosition } from '@/features/census/components/device-selector/deviceMenuPositionController';
import {
  buildRetireNote,
  normalizeSelectedDevices,
  resolveCustomDeviceOptions,
  resolveDeviceToggleOutcome,
  resolveNextVvpKey,
  resolveVvpDevices,
} from '@/features/census/components/device-selector/deviceSelectorController';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('appContentCensusDateController', () => {
  describe('appContentCensusDateController', () => {
    it('resolves a valid ISO date into census selection fields', () => {
      expect(resolveCensusDateSelection('2026-04-12')).toEqual({
        year: 2026,
        month: 3,
        day: 12,
      });
    });

    it('returns null for malformed ISO-like values', () => {
      expect(resolveCensusDateSelection('2026/04/12')).toBeNull();
      expect(resolveCensusDateSelection('bad-date')).toBeNull();
    });

    it('returns null for impossible calendar dates', () => {
      expect(resolveCensusDateSelection('2026-02-31')).toBeNull();
    });

    it('builds a route callback that normalizes a valid census date selection', () => {
      const setCurrentModule = vi.fn();
      const setCensusViewMode = vi.fn();
      const setSelectedYear = vi.fn();
      const setSelectedMonth = vi.fn();
      const setSelectedDay = vi.fn();

      const openCensusDate = buildOpenCensusDateHandler({
        setCurrentModule,
        setCensusViewMode,
        setSelectedYear,
        setSelectedMonth,
        setSelectedDay,
      });

      openCensusDate('2026-04-12');

      expect(setCurrentModule).toHaveBeenCalledWith('CENSUS');
      expect(setCensusViewMode).toHaveBeenCalledWith('REGISTER');
      expect(setSelectedYear).toHaveBeenCalledWith(2026);
      expect(setSelectedMonth).toHaveBeenCalledWith(3);
      expect(setSelectedDay).toHaveBeenCalledWith(12);
    });

    it('ignores invalid dates when building the census date callback', () => {
      const setCurrentModule = vi.fn();
      const openCensusDate = buildOpenCensusDateHandler({
        setCurrentModule,
        setCensusViewMode: vi.fn(),
        setSelectedYear: vi.fn(),
        setSelectedMonth: vi.fn(),
        setSelectedDay: vi.fn(),
      });

      openCensusDate('bad-date');

      expect(setCurrentModule).not.toHaveBeenCalled();
    });
  });
});

describe('appContentVisibilityController', () => {
  describe('appContentVisibilityController', () => {
    it('renders date strip for clinical modules and hides it for statistics', () => {
      expect(
        shouldRenderDateStrip({
          currentModule: 'CENSUS',
          censusViewMode: 'REGISTER',
        })
      ).toBe(true);

      expect(
        shouldRenderDateStrip({
          currentModule: 'ANALYTICS',
          censusViewMode: 'REGISTER',
        })
      ).toBe(false);
    });

    it('renders bookmark bar only for allowed roles and context', () => {
      expect(
        shouldRenderBookmarkBar({
          currentModule: 'CENSUS',
          censusViewMode: 'REGISTER',
          showBookmarksBar: true,
          role: 'admin',
        })
      ).toBe(true);

      expect(
        shouldRenderBookmarkBar({
          currentModule: 'CENSUS',
          censusViewMode: 'REGISTER',
          showBookmarksBar: true,
          role: 'doctor_urgency',
        })
      ).toBe(false);
    });
  });
});

describe('bookmarkBarPreferencesController', () => {
  describe('bookmarkBarPreferencesController', () => {
    it('resolves alignment classes', () => {
      expect(resolveBookmarkBarAlignmentClass('left')).toBe('justify-start');
      expect(resolveBookmarkBarAlignmentClass('center')).toBe('justify-center');
      expect(resolveBookmarkBarAlignmentClass('right')).toBe('justify-end');
      expect(resolveBookmarkBarAlignmentClass('custom')).toBe('');
    });

    it('clamps custom offset in allowed range', () => {
      expect(clampBookmarkBarOffset(-5)).toBe(0);
      expect(clampBookmarkBarOffset(42)).toBe(42);
      expect(clampBookmarkBarOffset(99)).toBe(80);
      expect(clampBookmarkBarOffset(Number.NaN)).toBe(0);
    });
  });
});

describe('bookmarkEditorController', () => {
  describe('bookmarkEditorController', () => {
    it('builds empty initial state when initialData is missing', () => {
      expect(createBookmarkEditorInitialState()).toEqual({
        name: '',
        url: '',
        icon: DEFAULT_BOOKMARK_ICON,
        notes: '',
      });
    });

    it('builds initial state from bookmark data', () => {
      expect(
        createBookmarkEditorInitialState({
          id: 'a1',
          name: 'Fonasa',
          url: 'https://fonasa.cl',
          icon: '🏥',
          notes: 'credenciales',
          order: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        })
      ).toEqual({
        name: 'Fonasa',
        url: 'https://fonasa.cl',
        icon: '🏥',
        notes: 'credenciales',
      });
    });

    it('normalizes url by trimming and adding protocol when needed', () => {
      expect(normalizeBookmarkUrl(' ejemplo.cl ')).toBe('https://ejemplo.cl');
      expect(normalizeBookmarkUrl('http://intranet.local')).toBe('http://intranet.local');
      expect(normalizeBookmarkUrl('')).toBe('');
    });

    it('builds BookmarkInput with normalized url', () => {
      expect(
        buildBookmarkInput({
          name: 'Extranet',
          url: 'extranet.hospital.cl',
          icon: '📋',
          notes: 'ok',
        })
      ).toEqual({
        name: 'Extranet',
        url: 'https://extranet.hospital.cl',
        icon: '📋',
        notes: 'ok',
      });
    });
  });
});

describe('dateStripActionStateController', () => {
  describe('resolveSaveButtonUiState', () => {
    it('returns loading state for census variant', () => {
      const state = resolveSaveButtonUiState({
        isArchived: false,
        isBackingUp: true,
        variant: 'census',
      });

      expect(state.label).toBe('Guardando…');
      expect(state.iconKind).toBe('loading');
      expect(state.buttonClassName).toContain('slate');
      expect(state.buttonClassName).not.toContain('bg-teal-700');
      expect(state.widthClassName).toBe('w-[34px]');
    });

    it('returns archived state with success style', () => {
      const state = resolveSaveButtonUiState({
        isArchived: true,
        isBackingUp: false,
        variant: 'handoff',
      });

      expect(state.label).toBe('Sincronizado');
      expect(state.iconKind).toBe('archived');
      expect(state.buttonClassName).toContain('emerald');
      expect(state.widthClassName).toBe('min-w-[40px]');
    });

    it('returns default save state when idle', () => {
      const state = resolveSaveButtonUiState({
        isArchived: false,
        isBackingUp: false,
        variant: 'handoff',
      });

      expect(state.label).toBe('Guardar');
      expect(state.iconKind).toBe('default');
      expect(state.widthClassName).toBe('min-w-[40px]');
    });

    it('keeps census save secondary to the send action', () => {
      const state = resolveSaveButtonUiState({
        isArchived: false,
        isBackingUp: false,
        variant: 'census',
      });

      expect(state.buttonClassName).toContain('bg-white');
      expect(state.buttonClassName).not.toContain('bg-teal-700');
      expect(resolveEmailButtonUiState({ status: 'idle' }).buttonClassName).toContain(
        'bg-teal-700 text-white'
      );
    });
  });

  describe('resolveEmailButtonUiState', () => {
    it('returns loading label for loading status', () => {
      const state = resolveEmailButtonUiState({
        status: 'loading',
      });

      expect(state.label).toBe('Enviando…');
      expect(state.title).toBe('Enviar censo');
      expect(state.widthClassName).toBe('min-w-[116px]');
    });

    it('returns error title when status is error', () => {
      const state = resolveEmailButtonUiState({
        status: 'error',
        errorMessage: 'Error custom',
      });

      expect(state.label).toBe('Enviar censo');
      expect(state.title).toBe('Error custom');
      expect(state.widthClassName).toBe('min-w-[116px]');
    });
  });
});

describe('dateStripDayClassification', () => {
  describe('dateStripDayClassification', () => {
    it('builds a zero-padded YYYY-MM-DD from 0-based month parts', () => {
      expect(buildDayDateString(2026, 5, 9)).toBe('2026-06-09');
    });

    it('marks the clinical today, tracking the clinical day rather than the calendar date', () => {
      // Pre-rollover (e.g. 02:00 on the 29th) the clinical day is still the 28th.
      const classification = classifyDateStripDay({
        year: 2026,
        monthZeroBased: 5,
        day: 28,
        clinicalToday: '2026-06-28',
      });
      expect(classification.isClinicalToday).toBe(true);
      expect(classification.isBeforeClinicalToday).toBe(false);
    });

    it('flags a day before the clinical today', () => {
      const classification = classifyDateStripDay({
        year: 2026,
        monthZeroBased: 5,
        day: 27,
        clinicalToday: '2026-06-28',
      });
      expect(classification.isClinicalToday).toBe(false);
      expect(classification.isBeforeClinicalToday).toBe(true);
    });

    it('does not flag a day after the clinical today', () => {
      const classification = classifyDateStripDay({
        year: 2026,
        monthZeroBased: 5,
        day: 29,
        clinicalToday: '2026-06-28',
      });
      expect(classification.isClinicalToday).toBe(false);
      expect(classification.isBeforeClinicalToday).toBe(false);
    });
  });
});

describe('dateStripDayWindowController', () => {
  describe('dateStripDayWindowController', () => {
    it('resolves visible days by viewport width', () => {
      expect(resolveDateStripVisibleDays(375)).toBe(5);
      expect(resolveDateStripVisibleDays(900)).toBe(7);
      expect(resolveDateStripVisibleDays(768, 'CENSUS')).toBe(3);
      expect(resolveDateStripVisibleDays(1280)).toBe(13);
      expect(resolveDateStripVisibleDays(1280, 'CENSUS')).toBe(9);
      expect(resolveDateStripVisibleDays(1280, 'NURSING_HANDOFF')).toBe(9);
    });

    it('centers selected day and clamps to month boundaries', () => {
      expect(
        resolveDateStripDayWindow({
          selectedDay: 1,
          daysInMonth: 31,
          windowWidth: 1280,
        })
      ).toEqual({ startDay: 1, endDay: 13, visibleDays: 13 });

      expect(
        resolveDateStripDayWindow({
          selectedDay: 31,
          daysInMonth: 31,
          windowWidth: 1280,
        })
      ).toEqual({ startDay: 19, endDay: 31, visibleDays: 13 });

      expect(
        resolveDateStripDayWindow({
          selectedDay: 19,
          daysInMonth: 31,
          windowWidth: 1280,
          currentModule: 'CENSUS',
        })
      ).toEqual({ startDay: 15, endDay: 23, visibleDays: 9 });
    });

    it('blocks only dates after tomorrow, across month and year ends', () => {
      const referenceDay = '2026-02-15';

      expect(
        resolveIsFutureDayBlocked({
          selectedYear: 2026,
          selectedMonth: 1,
          day: 16,
          referenceDay,
        })
      ).toBe(false);

      expect(
        resolveIsFutureDayBlocked({
          selectedYear: 2026,
          selectedMonth: 1,
          day: 17,
          referenceDay,
        })
      ).toBe(true);

      const blocked = (selectedYear: number, selectedMonth: number, day: number) =>
        resolveIsFutureDayBlocked({ selectedYear, selectedMonth, day, referenceDay: '2026-12-31' });
      expect(blocked(2026, 11, 31)).toBe(false);
      expect(blocked(2027, 0, 1)).toBe(false);
      expect(blocked(2027, 0, 2)).toBe(true);
    });
  });

  describe('resolveIsFutureDayBlocked on a device far from the hospital zone', () => {
    const deviceZone = process.env.TZ;
    afterEach(() => {
      if (deviceZone === undefined) delete process.env.TZ;
      else process.env.TZ = deviceZone;
    });

    it.each(['Pacific/Auckland', 'Pacific/Pago_Pago', 'Pacific/Easter'])(
      'keeps tomorrow selectable and blocks the day after on a device in %s',
      zone => {
        process.env.TZ = zone;
        const at = (day: number) =>
          resolveIsFutureDayBlocked({
            selectedYear: 2026,
            selectedMonth: 10,
            day,
            referenceDay: '2026-11-12',
          });
        expect(at(12)).toBe(false);
        expect(at(13)).toBe(false);
        expect(at(14)).toBe(true);
      }
    );
  });
});

describe('dateStripNavigationController', () => {
  describe('dateStripNavigationController', () => {
    it('shifts months inside same year', () => {
      expect(resolveShiftedMonthYear({ month: 5, year: 2026, delta: 1 })).toEqual({
        month: 6,
        year: 2026,
      });
      expect(resolveShiftedMonthYear({ month: 5, year: 2026, delta: -1 })).toEqual({
        month: 4,
        year: 2026,
      });
    });

    it('handles year rollover forward and backward', () => {
      expect(resolveShiftedMonthYear({ month: 11, year: 2026, delta: 1 })).toEqual({
        month: 0,
        year: 2027,
      });
      expect(resolveShiftedMonthYear({ month: 0, year: 2026, delta: -1 })).toEqual({
        month: 11,
        year: 2025,
      });
    });

    it('supports deltas larger than one month', () => {
      expect(resolveShiftedMonthYear({ month: 10, year: 2026, delta: 3 })).toEqual({
        month: 1,
        year: 2027,
      });
      expect(resolveShiftedMonthYear({ month: 1, year: 2026, delta: -3 })).toEqual({
        month: 10,
        year: 2025,
      });
    });
  });

  it('lands CUDYR on the last calendar day of completed months, independent of missing census days', () => {
    const now = new Date('2026-10-08T18:00:00Z');
    expect(resolveMonthLandingDay(2026, 7, 'CUDYR', now)).toBe(31);
    expect(resolveMonthLandingDay(2026, 8, 'CUDYR', now)).toBe(30);
    expect(resolveMonthLandingDay(2024, 1, 'CUDYR', now)).toBe(29);
    expect(resolveMonthLandingDay(2026, 9, 'CUDYR', now)).toBe(8);
    expect(resolveMonthLandingDay(2026, 8, 'CENSUS', now)).toBe(1);
  });
});

describe('deviceMenuPositionController', () => {
  describe('deviceMenuPositionController', () => {
    it('positions menu below anchor when there is enough space', () => {
      const position = resolveDeviceMenuPosition({
        anchorRect: { top: 100, bottom: 128, left: 40 },
        viewportWidth: 1200,
        viewportHeight: 900,
      });

      expect(position).toEqual({
        top: 136,
        left: 40,
        placement: 'bottom',
      });
    });

    it('positions menu above when below space is constrained', () => {
      const position = resolveDeviceMenuPosition({
        anchorRect: { top: 700, bottom: 730, left: 100 },
        viewportWidth: 1200,
        viewportHeight: 900,
        menuMaxHeight: 300,
      });

      expect(position).toEqual({
        top: 692,
        left: 100,
        placement: 'top',
      });
    });

    it('clamps horizontal position to viewport padding', () => {
      const leftClamped = resolveDeviceMenuPosition({
        anchorRect: { top: 100, bottom: 120, left: 2 },
        viewportWidth: 1200,
        viewportHeight: 800,
      });
      const rightClamped = resolveDeviceMenuPosition({
        anchorRect: { top: 100, bottom: 120, left: 1190 },
        viewportWidth: 1200,
        viewportHeight: 800,
        menuWidth: 360,
        viewportPadding: 12,
      });

      expect(leftClamped.left).toBe(12);
      expect(rightClamped.left).toBe(828);
    });
  });
});

describe('deviceSelectorController', () => {
  describe('deviceSelectorController', () => {
    it('normalizes legacy and explicit VVP keys into bounded VVP slots', () => {
      expect(normalizeSelectedDevices(['CVC', 'VVP', '2 VVP'])).toEqual([
        'CVC',
        'VVP#1',
        'VVP#2',
        'VVP#3',
      ]);
      expect(normalizeSelectedDevices(['SNG', 'VVP#2'])).toEqual(['SNG', 'VVP#1']);
    });

    it('resolves active VVP keys in canonical order', () => {
      const normalized = ['CVC', 'VVP#1', 'VVP#3', 'VVP#2'];
      expect(resolveVvpDevices(normalized)).toEqual(['VVP#1', 'VVP#2', 'VVP#3']);
    });

    it('resolves next available VVP slot or null when full', () => {
      expect(resolveNextVvpKey(['VVP#1'])).toBe('VVP#2');
      expect(resolveNextVvpKey(['VVP#1', 'VVP#2', 'VVP#3'])).toBeNull();
    });

    it('maps VVP toggle intent to pending addition when slot exists', () => {
      expect(
        resolveDeviceToggleOutcome({
          requestedDevice: 'VVP',
          normalizedDevices: ['CVC', 'VVP#1'],
        })
      ).toEqual({
        kind: 'pendingAddition',
        device: 'VVP#2',
      });
    });

    it('maps toggle intent to retire for selected device and pending for new one', () => {
      expect(
        resolveDeviceToggleOutcome({
          requestedDevice: 'CVC',
          normalizedDevices: ['CVC', 'VVP#1'],
        })
      ).toEqual({
        kind: 'retire',
        device: 'CVC',
      });

      expect(
        resolveDeviceToggleOutcome({
          requestedDevice: 'SNG',
          normalizedDevices: ['CVC', 'VVP#1'],
        })
      ).toEqual({
        kind: 'pendingAddition',
        device: 'SNG',
      });
    });

    it('filters custom device options excluding standard and VVP aliases', () => {
      expect(resolveCustomDeviceOptions(['CVC', 'Bomba', 'VVP#1', 'VVP', '2 VVP'])).toEqual([
        'Bomba',
      ]);
    });

    it('builds retire note preserving prior note when present', () => {
      expect(buildRetireNote(undefined, 'fin de uso')).toBe('[Retiro] fin de uso');
      expect(buildRetireNote('seguimiento', 'fin de uso')).toBe('seguimiento\n[Retiro] fin de uso');
    });
  });
});
