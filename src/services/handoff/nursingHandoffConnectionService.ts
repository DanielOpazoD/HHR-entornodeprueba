import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';

const HANDOFF_CALLABLE_TIMEOUT_MS = 15_000;

export async function connectNursingHandoff(deviceId: string, challenge: string): Promise<number> {
  const data = await invokeSantiagoCallable<
    { action: 'connect'; deviceId: string; challenge: string },
    { expiresAt: number }
  >(
    { action: 'connect', deviceId, challenge },
    {
      name: 'nursingHandoffHostedSantiago',
      timeoutMs: HANDOFF_CALLABLE_TIMEOUT_MS,
    }
  );
  return data.expiresAt;
}

export async function registerNursingHandoffDevice(
  deviceId: string,
  challenge: string
): Promise<void> {
  const data = await invokeSantiagoCallable<
    { deviceId: string; challenge: string },
    { registered: boolean }
  >(
    { deviceId, challenge },
    {
      name: 'registerNursingHandoffDeviceSantiago',
      timeoutMs: HANDOFF_CALLABLE_TIMEOUT_MS,
    }
  );
  if (data.registered !== true) throw new Error('HHR no confirmó el registro');
}
