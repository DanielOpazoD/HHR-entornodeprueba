import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import type { BrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

export interface CensusDialogRuntime {
  alert: (message: string) => void;
  confirm: (message: string) => boolean;
  open: (url: string, target?: string) => void;
}

export const createCensusDialogRuntime = (
  runtime: BrowserWindowRuntime = defaultBrowserWindowRuntime
): CensusDialogRuntime => ({
  alert: message => {
    runtime.alert(message);
  },
  confirm: message => runtime.confirm(message),
  open: (url, target = '_blank') => {
    runtime.open(url, target);
  },
});
