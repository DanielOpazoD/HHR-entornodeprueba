export const CLINICAL_PANEL_WIDE_STORAGE_KEY = 'hhr_clinical_panel_wide';

export const clinicalPanelDrawerClass = (wide: boolean) =>
  'clinical-panel-drawer fixed right-0 top-0 flex h-full max-w-full cursor-auto select-text flex-col border-l border-slate-200 bg-slate-50 shadow-lg focus:outline-none ' +
  (wide ? 'w-[680px]' : 'w-[460px] lg:w-[500px] xl:w-[532px]');

export const clinicalPanelHeaderClass =
  'shrink-0 border-b border-slate-200 bg-white px-3 py-2 lg:px-4 lg:py-3';

export const readClinicalPanelWidePreference = (): boolean => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(CLINICAL_PANEL_WIDE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
};

export const writeClinicalPanelWidePreference = (isWide: boolean): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CLINICAL_PANEL_WIDE_STORAGE_KEY, isWide ? 'true' : 'false');
  } catch {
    // Storage may be unavailable in restricted contexts; keep in-memory width only.
  }
};
