import { parseCudyrCensusSource } from './cudyrCensusParser';
import { parseCudyrSupplementBinary, readCudyrWorkbookMatrix } from './cudyrSupplementBinary';

// Dedicated XLS worker for monthly Eloísa categorization archive and census source reads.
self.onmessage = (
  event: MessageEvent<ArrayBuffer | { buffer: ArrayBuffer; kind: 'census' | 'workbook' }>
) => {
  try {
    if (event.data instanceof ArrayBuffer) {
      self.postMessage({ result: parseCudyrSupplementBinary(event.data) });
      return;
    }
    const matrix = readCudyrWorkbookMatrix(event.data.buffer, event.data.kind === 'workbook');
    if (event.data.kind === 'workbook') {
      self.postMessage({ kind: 'workbook', matrix });
    } else {
      self.postMessage({ kind: 'census', report: parseCudyrCensusSource(matrix) });
    }
  } catch {
    self.postMessage({
      error: 'No se pudo leer el XLS/XLSX. Revise formato, fechas, fórmulas y límites del archivo.',
    });
  }
};
