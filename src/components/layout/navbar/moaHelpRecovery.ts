import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

// Only the explicit recovery buttons call this action.
export const reloadMoaHelp = () => defaultBrowserWindowRuntime.reload();
