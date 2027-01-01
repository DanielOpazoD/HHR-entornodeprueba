import {
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  Quality,
  canEncodeVideo,
} from 'mediabunny';
import {
  abortableDicomTask,
  type DicomCineProgress,
  type DicomCineSession,
  type DicomVideoFrame,
} from './dicomCine';
import {
  dicomVideoBitrate,
  fitDicomVideoSize,
  validateDicomVideoFrames,
  type DicomVideoResolution,
} from './dicomVideoPlan';
import { drawDicomFrameIdentity, drawDicomFrameLabels } from './dicomFrameOverlay';
import { drawMeasurementOverlay, type DicomMeasurementOverlay } from './dicomMeasurementOverlay';

const MP4_CONTAINERS = new Set(['moov', 'trak', 'mdia']);
/** Each starts with version/flags, then creation and modification time (ISO/IEC 14496-12). */
const MP4_TIMED_BOXES = new Set(['mvhd', 'tkhd', 'mdhd']);

/** Zeroes MP4 creation/modification timestamps so exported clips carry no study/export clock. */
export const clearMp4CreationTimes = (buffer: ArrayBuffer): ArrayBuffer => {
  const view = new DataView(buffer);
  const cleared = new Set<string>();
  const walk = (start: number, end: number) => {
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset);
      let header = 8;
      if (size === 1) {
        if (offset + 16 > end) throw new Error('No se pudo preparar el MP4.');
        size = Number(view.getBigUint64(offset + 8));
        header = 16;
      } else if (size === 0) size = end - offset;
      if (size < header || offset + size > end) throw new Error('No se pudo preparar el MP4.');
      const type = String.fromCharCode(
        view.getUint8(offset + 4),
        view.getUint8(offset + 5),
        view.getUint8(offset + 6),
        view.getUint8(offset + 7)
      );
      if (MP4_CONTAINERS.has(type)) walk(offset + header, offset + size);
      else if (MP4_TIMED_BOXES.has(type)) {
        const fields = offset + header + 4;
        const width = view.getUint8(offset + header) === 1 ? 8 : 4;
        if (fields + width * 2 > offset + size) throw new Error('No se pudo preparar el MP4.');
        new Uint8Array(buffer, fields, width * 2).fill(0);
        cleared.add(type);
      }
      offset += size;
    }
  };
  walk(0, buffer.byteLength);
  if (!cleared.has('mvhd')) throw new Error('No se pudo preparar el MP4.');
  return buffer;
};

const MAX_BYTES = 64 * 1024 * 1024;

export interface DicomMp4Settings {
  fps: number;
  resolution: DicomVideoResolution;
  /** Name, RUT and date, burned in only when the user turned the anonymous profile off. */
  identity?: string;
}
export interface DicomMp4Result {
  blob: Blob;
  width: number;
  height: number;
  frames: number;
  /** Set when the browser cannot encode the chosen resolution and a smaller one was used. */
  notice?: string;
}

/** Mediabunny derives the H.264 level from size and bitrate: 3.1 for 720p, 4 for 1080p. */
const chooseEncoding = async (
  source: readonly [number, number],
  settings: DicomMp4Settings,
  signal: AbortSignal
) => {
  const tried = new Set<string>();
  for (const resolution of settings.resolution === '1080p'
    ? (['1080p', '720p'] as const)
    : (['720p'] as const)) {
    const size = fitDicomVideoSize(source[0], source[1], resolution);
    const key = `${size.width}x${size.height}`;
    if (tried.has(key)) continue;
    tried.add(key);
    const quality = new Quality({ bitrate: dicomVideoBitrate(size.width, size.height) });
    const supported = await abortableDicomTask(
      canEncodeVideo('avc', { ...size, frameRate: settings.fps, quality }),
      signal
    );
    if (supported)
      return {
        ...size,
        quality,
        notice:
          resolution === settings.resolution
            ? undefined
            : `Este navegador no codifica ${settings.resolution}; el video se generó en ${resolution}.`,
      };
  }
  throw new Error(
    'Este navegador no permite exportar MP4/H.264. Prueba Chrome o Safari actualizado.'
  );
};

const compose = async (
  context: CanvasRenderingContext2D,
  frame: DicomVideoFrame,
  width: number,
  height: number,
  identity: string | undefined,
  measurements: DicomMeasurementOverlay | null
) => {
  context.fillStyle = 'black';
  context.fillRect(0, 0, width, height);
  context.drawImage(frame.canvas, 0, 0, width, height);
  if (measurements) await drawMeasurementOverlay(context, measurements, width, height);
  drawDicomFrameLabels(context, width, height, frame.label, frame.edges);
  if (identity) drawDicomFrameIdentity(context, width, identity, Boolean(frame.edges));
};

/** One frame per planned position, each after IMAGE_RENDERED, with timestamps from its order
 * (never wall-clock speed or screen recording). No partial file, audio or creation date. */
export const exportDicomMp4 = async (
  session: DicomCineSession,
  positions: readonly number[],
  settings: DicomMp4Settings,
  signal: AbortSignal,
  progress: (value: DicomCineProgress) => void
): Promise<DicomMp4Result> => {
  const count = validateDicomVideoFrames(positions, settings.fps);
  const { fps } = settings;
  const encodingFailure = new AbortController();
  signal = AbortSignal.any([signal, encodingFailure.signal]);
  signal.throwIfAborted();
  const firstPosition = positions[0];
  if (firstPosition === undefined) throw new Error('No hay cuadros para el video.');
  progress({ completed: 0, total: count, stage: 'Preparando MP4' });
  const first = await session.frame(firstPosition, signal);
  const sourceSize = [first.canvas.width, first.canvas.height] as const;
  // Copy now: the live canvas may redraw while the encoder support check is pending.
  const snapshot = document.createElement('canvas');
  snapshot.width = sourceSize[0];
  snapshot.height = sourceSize[1];
  snapshot.getContext('2d')?.drawImage(first.canvas, 0, 0);
  const firstMeasurements = (await session.measurements?.(signal)) ?? null;
  const canvas = document.createElement('canvas');
  let source: CanvasSource | undefined;
  let output: Output | undefined;
  const cancel = () => {
    void output?.cancel().catch(() => undefined);
  };
  try {
    const encoding = await chooseEncoding(sourceSize, settings, signal);
    signal.throwIfAborted();
    canvas.width = encoding.width;
    canvas.height = encoding.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No se pudo preparar el video.');
    await compose(
      context,
      { ...first, canvas: snapshot },
      canvas.width,
      canvas.height,
      settings.identity,
      firstMeasurements
    );
    snapshot.width = snapshot.height = 0;
    const target = new BufferTarget();
    output = new Output({ format: new Mp4OutputFormat(), target });
    let encodedBytes = 0;
    const timestamps = new Set<number>();
    source = new CanvasSource(canvas, {
      codec: 'avc',
      quality: encoding.quality,
      onEncodedPacket: packet => {
        if (signal.aborted) return;
        encodedBytes += packet.data.byteLength;
        if (encodedBytes > MAX_BYTES) {
          encodingFailure.abort(new Error('El video supera 64 MB. Selecciona menos cortes.'));
          return;
        }
        const frame = Math.round(packet.timestamp * fps);
        if (!Number.isFinite(frame) || frame < 0 || frame >= count || timestamps.has(frame)) {
          encodingFailure.abort(new Error('El codificador alteró la secuencia de cuadros.'));
          return;
        }
        timestamps.add(frame);
      },
    });
    output.addVideoTrack(source, { frameRate: fps });
    signal.addEventListener('abort', cancel, { once: true });
    await abortableDicomTask(output.start(), signal);
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      progress({ completed: index, total: count, stage: 'Preparando cuadro' });
      if (index) {
        const position = positions[index];
        if (position === undefined) throw new Error('No hay cuadros para el video.');
        const frame = await session.frame(position, signal);
        const measurements = (await session.measurements?.(signal)) ?? null;
        signal.throwIfAborted();
        if (frame.canvas.width !== sourceSize[0] || frame.canvas.height !== sourceSize[1])
          throw new Error('El tamaño de la vista cambió. Vuelve a generar el video.');
        await compose(context, frame, canvas.width, canvas.height, settings.identity, measurements);
      }
      await abortableDicomTask(source.add(index / fps, 1 / fps), signal);
      progress({ completed: index + 1, total: count, stage: 'Codificando MP4' });
    }
    progress({ completed: count, total: count, stage: 'Finalizando MP4' });
    await abortableDicomTask(output.finalize(), signal);
    signal.throwIfAborted();
    if (timestamps.size !== count || !target.buffer || target.buffer.byteLength > MAX_BYTES)
      throw new Error('No se pudo completar un MP4 con todos los cuadros seleccionados.');
    return {
      blob: new Blob([clearMp4CreationTimes(target.buffer)], { type: 'video/mp4' }),
      width: canvas.width,
      height: canvas.height,
      frames: count,
      notice: encoding.notice,
    };
  } finally {
    signal.removeEventListener('abort', cancel);
    if (output && output.state !== 'finalized') await output.cancel().catch(() => undefined);
    source?.close();
    snapshot.width = snapshot.height = 0;
    canvas.width = canvas.height = 0;
  }
};
