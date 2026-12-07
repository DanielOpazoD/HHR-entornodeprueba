export interface CensusEmailBrowserRuntime {
  getLegacyRecipients: () => string | null;
  clearLegacyRecipients: () => void;
}

export const defaultCensusEmailBrowserRuntime: CensusEmailBrowserRuntime = {
  getLegacyRecipients: () => {
    try {
      return typeof localStorage !== 'undefined'
        ? localStorage.getItem('censusEmailRecipients')
        : null;
    } catch {
      return null;
    }
  },
  clearLegacyRecipients: () => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem('censusEmailRecipients');
      }
    } catch {
      // Storage may be unavailable in restricted browser contexts.
    }
  },
};
