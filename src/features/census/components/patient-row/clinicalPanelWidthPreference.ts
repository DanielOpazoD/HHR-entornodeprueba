export const CLINICAL_PANEL_WIDE_STORAGE_KEY = 'hhr_clinical_panel_wide';

export const clinicalPanelDrawerClass = (wide: boolean) =>
  'clinical-panel-drawer fixed right-0 top-0 flex h-full max-w-full cursor-auto select-text flex-col border-l border-slate-200 bg-slate-50 shadow-[-12px_0_36px_-8px_rgba(15,23,42,0.16)] focus:outline-none ' +
  (wide ? 'w-[624px]' : 'w-[440px] lg:w-[464px] xl:w-[480px]');

export const clinicalPanelHeaderClass =
  'flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-b border-slate-200 bg-white px-2.5 py-1.5';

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
