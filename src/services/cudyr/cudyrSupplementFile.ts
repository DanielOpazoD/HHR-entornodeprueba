import type { CudyrSupplementParseResult } from '@/types/domain/cudyrSupplement';

// The worker is not precached, so its first read after a release also downloads it.
const READ_TIMEOUT_MS = 30000;

/** Runs one read in the XLS worker. `accept` turns its reply into a result, or throws. */
export const readInCudyrWorker = <Reply, Result>(
  message: ArrayBuffer | { buffer: ArrayBuffer; kind: string },
  signal: AbortSignal,
  startFailure: string,
  accept: (data: Reply) => Result
) =>
  new Promise<Result>((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./cudyrSupplement.worker.ts', import.meta.url), {
      type: 'module',
    });
    const finish = () => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      worker.terminate();
    };
    const abort = () => {
      finish();
      reject(new Error('Lectura cancelada.'));
    };
    const timeout = setTimeout(() => {
      finish();
      reject(new Error('El archivo excedió el tiempo de lectura.'));
    }, READ_TIMEOUT_MS);
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = () => {
      finish();
      reject(new Error(startFailure));
    };
    worker.onmessage = (event: MessageEvent<Reply>) => {
      finish();
      try {
        resolve(accept(event.data));
      } catch (error) {
        reject(error);
      }
    };
    worker.postMessage(message, [message instanceof ArrayBuffer ? message : message.buffer]);
  });

/** The file arrived but its content cannot be read: repeating the same read gives the same result. */
export class CudyrReportUnreadableError extends Error {}

export const readCudyrSupplementFile = async (file: File, signal: AbortSignal) => {
  if (!/\.(xls|xlsx)$/i.test(file.name) || file.size > 262144 || file.size < 8)
    throw new CudyrReportUnreadableError('Seleccione un XLS/XLSX de hasta 256 KiB.');
  const buffer = await file.arrayBuffer();
  signal.throwIfAborted();
  let binary = '';
  for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte);
  const base64 = btoa(binary);
  const result = await readInCudyrWorker(
    buffer,
    signal,
    'No se pudo iniciar la lectura del archivo.',
    (data: { result?: CudyrSupplementParseResult; error?: string }) => {
      if (data.result) return data.result;
      throw new CudyrReportUnreadableError(data.error || 'Archivo no válido.');
    }
  );
  if (!result.ok)
    throw new CudyrReportUnreadableError(
      result.issues
        .slice(0, 3)
        .map(i => `Fila ${i.row}: ${i.message}`)
        .join(' ')
    );
  return {
    report: result.report,
    file: { name: file.name, base64 },
    operationId: crypto.randomUUID(),
  };
};
