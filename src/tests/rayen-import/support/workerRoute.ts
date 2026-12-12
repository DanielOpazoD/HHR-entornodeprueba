import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { resolveExtensionPath } from '../extensionSourcePath';

const worker = readFileSync(resolveExtensionPath('salud/worker-routes.js'), 'utf8');

// Exercise the real route (including the request projection), without starting Chrome.
export const workerRoute = (message: string, owners: Record<string, unknown>) =>
  vm.runInNewContext(worker + '\nHhrWorkerRoutes.create(ctx).selected.handle', {
    ctx: new Proxy(
      {
        messages: { [message]: 'selected' },
        monthlyCudyrRoutes: () => ({}),
        healthHeartbeat: { pushAfter: (fn: unknown) => fn },
        ...owners,
      },
      { get: (target, key) => Reflect.get(target, key) ?? {} }
    ),
  });
