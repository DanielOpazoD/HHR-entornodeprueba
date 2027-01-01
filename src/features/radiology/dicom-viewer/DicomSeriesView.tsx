import { DicomNavigationTools } from './DicomNavigationTools';
import { DicomComparisonView } from './DicomComparisonView';
import type { DicomStudyPrefetch } from '../services/dicomStudyPrefetch';
import type { DicomLoadState } from '../services/dicomLoadState';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DicomMeasureTools } from './DicomMeasureTools';
import { DicomMeasurementsPanel } from './DicomMeasurementsPanel';
import { useDicomMeasurementFocus, type DicomMeasurementRequest } from './useDicomMeasurementFocus';
import type { DicomMeasurementStore } from '../services/dicomMeasurementStore';
import { Camera, Columns2, Contrast, Download, Keyboard, Undo2 } from 'lucide-react';
import type { DicomCapture, DicomSeries, DicomStudy } from '@/domain/radiology/dicomTypes';
import type {
  DicomMode,
  DicomRuntime,
  DicomTool,
  DicomOrientation,
} from '../services/dicomRuntime';
import { DicomCineControls } from './DicomCineControls';
import { DicomVolumeVideoControls } from './DicomVolumeVideoControls';
import { DicomAdvancedControls } from './DicomAdvancedControls';
import { DicomLoadControls } from './DicomLoadControls';
import { DicomViewportGrid, dicomPlaneLabels as labels } from './DicomViewportGrid';
import { DicomFullscreenButton } from './DicomFullscreenButton';
import type { DicomStackState } from '../services/dicomProgressiveStack';
import { saveDicomPng } from '../services/saveDicomPng';
import { useLatestRef } from '@/hooks/useLatestRef';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const DicomWindowControls: React.FC<{
  runtime: DicomRuntime | null;
  mode: DicomMode;
  modality: string;
  disabled: boolean;
}> = ({ runtime, mode, modality, disabled }) => {
  const [inverted, setInverted] = useState(false);
  return (
    <>
      <select
        aria-label="Ventana predefinida"
        defaultValue=""
        disabled={!runtime || disabled || mode === '3d' || modality !== 'CT'}
        onChange={e => {
          const [width, center] = e.target.value.split(',').map(Number);
          if (width && center !== undefined) runtime?.window(width, center);
        }}
      >
        <option value="" disabled>
          Ventana
        </option>
        <option value="400,40">Tejidos blandos</option>
        <option value="1500,-600">Pulmón</option>
        <option value="2000,500">Hueso</option>
        <option value="80,40">Cerebro</option>
      </select>
      {mode !== '3d' && (
        <button
          type="button"
          aria-label="Invertir grises"
          title="Invertir grises"
          aria-pressed={inverted}
          disabled={!runtime || disabled}
          onClick={() => {
            setInverted(!inverted);
            runtime?.invert(!inverted);
          }}
        >
          <Contrast size={16} />
        </button>
      )}
    </>
  );
};

const DicomKeyboardControls: React.FC<{
  enabled: boolean;
  change: (value: boolean) => void;
  undo: () => void;
  disabled: boolean;
  canUndo: boolean;
}> = ({ enabled, change, undo, disabled, canUndo }) => (
  <details className="dicom-popover dicom-keyboard">
    <summary aria-label="Teclado" title="Teclado">
      <Keyboard size={16} />
    </summary>
    <div className="dicom-popover-body">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={disabled}
          onChange={e => change(e.target.checked)}
        />{' '}
        Atajos en el plano
      </label>
      <dl>
        <dt>↑ / ↓</dt>
        <dd>Corte anterior / siguiente</dd>
        <dt>Re Pág / Av Pág</dt>
        <dd>10 cortes</dd>
        <dt>← / →</dt>
        <dd>Plano anterior / siguiente</dd>
        <dt>⌘ Z / Ctrl Z</dt>
        <dd>Deshacer última medición</dd>
        <dt>Tab</dt>
        <dd>Recorrer controles</dd>
      </dl>
      <button type="button" disabled={disabled || !canUndo} onClick={undo}>
        <Undo2 size={15} /> Deshacer medición
      </button>
    </div>
  </details>
);

export const DicomSeriesView: React.FC<{
  study: DicomStudy;
  prefetch?: DicomStudyPrefetch;
  series: DicomSeries;
  title: string;
  /** Name, RUT and study date for a video whose anonymous profile the user turned off. */
  identity?: string;
  onCapture?: (capture: DicomCapture) => void;
  /** The viewer's measurements; they outlive this series view. */
  measurements?: DicomMeasurementStore;
  focus?: DicomMeasurementRequest | null;
  openSeries?: (seriesUid: string, request: DicomMeasurementRequest) => void;
}> = ({ study, series, title, identity, onCapture, prefetch, measurements, focus, openSeries }) => {
  const [comparing, setComparing] = useState(false);
  const [keyboard, setKeyboard] = useState(true);
  const [loading, setLoading] = useState<DicomLoadState | null>(null);
  const [runtime, setRuntime] = useState<DicomRuntime | null>(null);
  const [mode, setMode] = useState<DicomMode>('original');
  const [activeTool, setActiveTool] = useState<DicomTool>('window');
  const [activePlane, setActivePlane] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [complete, setComplete] = useState(false);
  const [stackState, setStackState] = useState<DicomStackState | null>(null);
  const [orientations, setOrientations] = useState<DicomOrientation[]>([]);
  const [progress, setProgress] = useState([0, series.instances.length]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resampled, setResampled] = useState(false);
  const [preparing, setBusy] = useState(true);
  const [graphics, setGraphics] = useState('ready');
  const busy = preparing || graphics === 'recovering';
  const [cineBusy, setCineBusy] = useState(false);
  const elements = useRef<Array<HTMLDivElement | null>>([]);
  const alive = useRef(true);
  const captureSequence = useRef(0);
  const captureContext = JSON.stringify([
    mode,
    activePlane,
    stackState?.current,
    stackState?.requested,
    stackState?.pending,
  ]);
  const latestCaptureContext = useLatestRef(captureContext);
  useEffect(() => {
    const controller = new AbortController();
    let current: DicomRuntime | undefined;
    alive.current = true;
    prefetch?.select(series.uid);
    void import('../services/dicomRuntime')
      .then(({ createDicomRuntime }) =>
        createDicomRuntime(
          study,
          series,
          controller.signal,
          (loaded, total) => {
            if (!controller.signal.aborted) setProgress([loaded, total]);
          },
          prefetch?.fetch,
          measurements
        )
      )
      .then(value => {
        current = value;
        if (controller.signal.aborted) value.dispose();
        else {
          setRuntime(value);
          void value.completion
            .then(() => {
              if (!controller.signal.aborted) {
                setComplete(true);
                prefetch?.complete(series.uid);
              }
            })
            .catch(reason => {
              if (!controller.signal.aborted) {
                setError(
                  reason instanceof Error ? reason.message : 'No se pudo completar la serie.'
                );
                setBusy(false);
              }
            });
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(reason instanceof Error ? reason.message : 'No se pudo cargar la serie.');
          setBusy(false);
        }
      });
    return () => {
      alive.current = false;
      controller.abort();
      current?.dispose();
    };
  }, [study, series, prefetch, measurements]);

  if (useChangedOnRender([runtime, mode, comparing]) && runtime && !comparing) {
    setBusy(true);
    setError('');
    setResampled(false);
  }
  useEffect(() => {
    if (!runtime || comparing) return;
    let active = true;
    const targets = elements.current
      .slice(0, labels[mode].length)
      .filter((item): item is HTMLDivElement => Boolean(item));
    void runtime
      .show(mode, targets)
      .then(() => {
        if (active) {
          setActiveTool(mode === '3d' ? 'rotate' : mode === 'mpr' ? 'reference' : 'window');
          setActivePlane(0);
          setOrientations(runtime.orientations());
          setResampled(runtime.isResampled());
        }
      })
      .catch((reason: unknown) => {
        if (active)
          setError(reason instanceof Error ? reason.message : 'No se pudo reconstruir la vista.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [runtime, mode, comparing]);

  useEffect(
    () =>
      runtime?.onStack(state => {
        setStackState(state);
        if (!state.pending) setOrientations(runtime.orientations());
      }),
    [runtime]
  );
  useEffect(() => runtime?.loading.subscribe(setLoading), [runtime]);
  useEffect(
    () =>
      runtime?.onGraphics(state => {
        setGraphics(state);
        setError(
          state === 'failed'
            ? 'No se pudo recuperar la imagen. Cierra y vuelve a abrir el visor.'
            : ''
        );
        if (state === 'ready') setOrientations(runtime.orientations());
      }),
    [runtime]
  );
  const waitingForSlice = mode === 'original' && Boolean(stackState?.pending || stackState?.error);
  const capture = async (): Promise<DicomCapture> => {
    if (!alive.current || latestCaptureContext.current !== captureContext)
      throw new DOMException('Captura cancelada', 'AbortError');
    if (!runtime || busy || error || waitingForSlice)
      throw new Error('Espera a que termine de cargar la vista.');
    const sequence = ++captureSequence.current;
    const image = await runtime.capture(activePlane);
    if (
      !alive.current ||
      sequence !== captureSequence.current ||
      latestCaptureContext.current !== captureContext
    )
      throw new DOMException('Captura cancelada', 'AbortError');
    return {
      ...image,
      id: crypto.randomUUID(),
      patientId: study.patientId,
      studyUid: study.uid,
      seriesUid: series.uid,
      caption: `${title} · ${study.date} · ${series.description || `Serie ${series.number}`} · ${labels[mode][activePlane]} · ${image.sliceLabel}`,
    };
  };
  const act = async (action: () => Promise<void>) => {
    setNotice('');
    try {
      await action();
    } catch (reason) {
      if (alive.current && !(reason instanceof DOMException && reason.name === 'AbortError'))
        setNotice(reason instanceof Error ? reason.message : 'No se pudo capturar la imagen.');
    }
  };
  const volumetric =
    (series.modality === 'CT' || series.modality === 'MR') && series.instances.length >= 3;
  const changeMode = useCallback((value: DicomMode) => {
    captureSequence.current++;
    setBusy(true);
    setExpanded(null);
    setMode(value);
  }, []);
  const focusMeasurement = useDicomMeasurementFocus({
    runtime,
    seriesUid: series.uid,
    mode,
    ready: Boolean(runtime) && !busy && !cineBusy && !error && !comparing,
    complete: complete && volumetric,
    request: focus,
    changeMode,
    openSeries,
  });
  if (comparing && runtime)
    return (
      <DicomComparisonView
        study={study}
        primary={series}
        runtime={runtime}
        prefetch={prefetch}
        exam={title}
        close={() => setComparing(false)}
        focusElsewhere={item => {
          setComparing(false);
          focusMeasurement(item);
        }}
      />
    );
  return (
    <>
      <fieldset className="dicom-interaction-lock">
        <div className="dicom-toolbar" aria-label="Herramientas DICOM">
          <div className="dicom-button-group" aria-label="Modo de visualización">
            {(['original', 'mpr', '3d'] as const).map(value => (
              <button
                key={value}
                type="button"
                disabled={
                  cineBusy ||
                  graphics === 'failed' ||
                  !runtime ||
                  busy ||
                  (value !== 'original' && (!volumetric || !complete))
                }
                aria-pressed={mode === value}
                onClick={() => {
                  if (mode !== value) changeMode(value);
                }}
              >
                {value === 'original' ? 'Original' : value === 'mpr' ? 'MPR' : '3D'}
              </button>
            ))}
          </div>
          <DicomNavigationTools
            runtime={runtime}
            mode={mode}
            activeTool={activeTool}
            choose={setActiveTool}
            disabled={cineBusy || !runtime || busy || waitingForSlice || Boolean(error)}
          />
          <DicomWindowControls
            key={mode}
            runtime={runtime}
            mode={mode}
            modality={series.modality}
            disabled={cineBusy || busy || waitingForSlice || Boolean(error)}
          />
          {runtime && mode === 'original' && (
            <DicomCineControls
              key={runtime.sessionId}
              runtime={runtime}
              total={series.instances.length}
              complete={complete}
              available={loading?.available ?? []}
              disabled={busy || waitingForSlice || Boolean(error)}
              busyChanged={setCineBusy}
              identity={identity}
            />
          )}
          {runtime && mode !== 'original' && (
            <DicomVolumeVideoControls
              key={`${runtime.sessionId}:${mode}`}
              runtime={runtime}
              mode={mode}
              plane={activePlane}
              disabled={busy || graphics === 'failed' || Boolean(error)}
              busyChanged={setCineBusy}
              identity={identity}
            />
          )}
          <button
            type="button"
            disabled={!complete || busy || cineBusy || !!error}
            onClick={() => {
              prefetch?.select(series.uid);
              setComparing(true);
            }}
          >
            <Columns2 size={16} /> Comparar
          </button>
          <span className="dicom-toolbar-spacer" />
          {runtime && (
            <DicomMeasurementsPanel
              store={runtime.measurements}
              exam={title}
              focus={focusMeasurement}
              sliceInterval={runtime.sliceInterval}
            />
          )}
          <DicomKeyboardControls
            enabled={keyboard}
            change={setKeyboard}
            undo={() => runtime?.undoMeasurement()}
            disabled={cineBusy || busy || !!error}
            canUndo={mode !== '3d'}
          />
          <DicomFullscreenButton disabled={cineBusy} />
          <button
            type="button"
            aria-label="PNG"
            title="Descargar PNG"
            disabled={cineBusy || !runtime || busy || waitingForSlice || Boolean(error)}
            onClick={() => void act(() => saveDicomPng(capture))}
          >
            <Download size={15} />
            <span className="dicom-export-label">PNG</span>
          </button>
          {onCapture && (
            <button
              type="button"
              aria-label="Añadir al informe"
              title="Añadir al informe"
              disabled={cineBusy || !runtime || busy || waitingForSlice || Boolean(error)}
              onClick={() =>
                void act(async () => {
                  onCapture(await capture());
                  setNotice('Captura añadida a los anexos del informe.');
                })
              }
            >
              <Camera size={15} />
              <span className="dicom-export-label">Añadir al informe</span>
            </button>
          )}
        </div>
        {runtime && (
          <DicomAdvancedControls
            key={mode}
            runtime={runtime}
            mode={mode}
            modality={series.modality}
            disabled={cineBusy || busy || waitingForSlice || Boolean(error)}
            activeTool={activeTool}
            chooseTool={tool => {
              runtime.tool(tool);
              setActiveTool(tool);
            }}
          />
        )}
        {runtime && mode === 'original' && (
          <DicomMeasureTools
            activeTool={activeTool}
            choose={tool => {
              runtime.tool(tool);
              setActiveTool(tool);
            }}
            undo={() => runtime.undoMeasurement()}
            clear={() => runtime.clearMeasurements()}
            disabled={cineBusy || busy || waitingForSlice || Boolean(error)}
            onCursorHu={runtime.onCursorHu}
          />
        )}
      </fieldset>
      {preparing && (
        <div className="dicom-loading" role="status">
          {loading?.volumeBuilding
            ? 'Construyendo volumen…'
            : runtime
              ? 'Preparando vista…'
              : `Cargando imágenes · ${progress[0]}/${progress[1]}`}
          {!runtime && (
            <progress max={progress[1]} value={progress[0]} aria-label="Carga de imágenes" />
          )}
        </div>
      )}
      {graphics === 'recovering' && (
        <div className="dicom-recovery-status" role="status">
          Recuperando imagen…
        </div>
      )}
      {resampled && !busy && !error && (
        <p className="dicom-status dicom-volume-notice" role="status">
          Volumen remuestreado para combinar distintas matrices. La interpolación no añade detalle;
          comprueba los hallazgos en Original.
        </p>
      )}
      {error && (
        <p className="dicom-status" role="alert">
          {error}
          {runtime && mode !== 'original' && graphics !== 'failed' && (
            <button type="button" onClick={() => setMode('original')}>
              Volver a original
            </button>
          )}
        </p>
      )}
      <DicomLoadControls
        progress={progress}
        loading={loading}
        controller={runtime?.loading}
        state={mode === 'original' ? stackState : null}
        disabled={cineBusy || !runtime || busy || Boolean(error)}
        select={index => runtime?.select(index)}
      />
      <DicomViewportGrid
        mode={mode}
        keyboard={keyboard}
        title={title}
        busy={busy || cineBusy}
        error={error}
        pending={waitingForSlice}
        activePlane={activePlane}
        expanded={expanded}
        orientations={orientations}
        runtime={runtime}
        elements={elements}
        activate={setActivePlane}
        expand={setExpanded}
      />
      {notice && (
        <div className="dicom-footer" role="status">
          {notice}
        </div>
      )}
    </>
  );
};
