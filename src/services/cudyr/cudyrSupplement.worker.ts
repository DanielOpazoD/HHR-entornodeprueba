import { parseCudyrSupplementBinary, readCudyrWorkbookMatrix } from './cudyrSupplementBinary';

// Dedicated XLS worker for monthly Eloísa categorization archive and workbook matrix reads.
self.onmessage = (event: MessageEvent<ArrayBuffer | { buffer: ArrayBuffer; kind: 'workbook' }>) => {
  try {
    if (event.data instanceof ArrayBuffer) {
      self.postMessage({ result: parseCudyrSupplementBinary(event.data) });
      return;
    }
    const matrix = readCudyrWorkbookMatrix(event.data.buffer, true);
    self.postMessage({ kind: 'workbook', matrix });
  } catch {
    self.postMessage({
      error: 'No se pudo leer el XLS/XLSX. Revise formato, fechas, fórmulas y límites del archivo.',
    });
  }
};
