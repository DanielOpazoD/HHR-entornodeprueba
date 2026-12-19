import { postExtensionMessage } from '@/services/transport/postExtensionMessage';
export type BridgeMessage = Record<string, unknown>;

const isSameOriginWindowMessage = (event: MessageEvent): event is MessageEvent<BridgeMessage> => {
  if (event.source !== window || event.origin !== window.location.origin) return false;
  const data: unknown = event.data;
  return Boolean(data && typeof data === 'object');
};

// One window listener while requests are outstanding. Each reply reaches only its own decoder.
const pending = new Map<string, (data: BridgeMessage) => void>();
const receive = (event: MessageEvent) => {
  if (!isSameOriginWindowMessage(event)) return;
  const { reqId } = event.data;
  if (typeof reqId === 'string') pending.get(reqId)?.(event.data);
};

/** Subscribes to same-origin extension push messages of a single `type`. */
export const subscribeToBridgeMessage = (
  messageType: string,
  onMessage: (data: BridgeMessage) => void
): (() => void) => {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: MessageEvent): void => {
    if (!isSameOriginWindowMessage(event)) return;
    if (event.data.type === messageType) onMessage(event.data);
  };
  window.addEventListener('message', handler);
  return () => window.removeEventListener('message', handler);
};

interface BridgeRequest<T> {
  prefix?: string;
  requestType: string;
  resultType: string;
  payload: BridgeMessage;
  timeoutMs: number;
  onTimeout: (reqId: string) => T;
  mapResult: (data: BridgeMessage) => T;
  signal?: AbortSignal;
  onAbort?: (reqId: string) => T;
  onDispatchError?: (error: unknown) => T;
  onUpdate?: (data: BridgeMessage, restartTimeout: (ms: number) => void) => void;
}

export const requestViaBridgeChannel = <T>(request: BridgeRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const { prefix, signal, requestType, resultType, payload, onDispatchError, onAbort } = request;
    // Exalab requires a bare UUID. The other relays accept a prefixed correlation id.
    const reqId = prefix
      ? `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
      : crypto.randomUUID();
    if ('type' in payload || 'reqId' in payload)
      throw new Error('Campos reservados en la solicitud.');
    if (pending.has(reqId)) throw new Error('Identificador de solicitud duplicado.');
    let timer: ReturnType<typeof setTimeout>;

    const finish = (read: () => T) => {
      if (!pending.delete(reqId)) return;
      if (!pending.size) window.removeEventListener('message', receive);
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      try {
        resolve(read());
      } catch (error) {
        reject(error);
      }
    };
    const cancelled = () => {
      if (onAbort) return onAbort(reqId);
      throw signal?.reason ?? new DOMException('Clinical read cancelled', 'AbortError');
    };
    const abort = () => finish(cancelled);
    const waitFor = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(() => request.onTimeout(reqId)), ms);
    };
    if (signal?.aborted) return resolve(cancelled());
    if (!pending.size) window.addEventListener('message', receive);
    pending.set(reqId, data => {
      if (data.type === resultType) finish(() => request.mapResult(data));
      else request.onUpdate?.(data, waitFor);
    });
    signal?.addEventListener('abort', abort, { once: true });
    waitFor(request.timeoutMs);
    try {
      postExtensionMessage({ type: requestType, reqId, ...payload });
    } catch (error) {
      finish(() => {
        if (onDispatchError) return onDispatchError(error);
        throw error;
      });
    }
  });
