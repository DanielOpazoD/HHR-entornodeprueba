import { useEffect, useRef, useState } from 'react';
import {
  CalendarDays,
  Copy,
  Monitor,
  MoonStar,
  Plus,
  Save,
  Smartphone,
  SunMedium,
  Trash2,
} from 'lucide-react';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { useAuth } from '@/context/AuthContext';
import { useConfirmDialog } from '@/context/UIContext';
import { LoginPageCard, LoginScenery } from '@/features/auth/public';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import {
  builtInImage,
  defaultScene,
  type Scene,
  type Scenes,
} from '@/shared/loginAppearance/model';
import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';
import { AccessRestricted } from '../components/internal/AccessRestricted';
import { BackgroundLibrary } from './BackgroundLibrary';
import { SceneEditor } from './SceneEditor';
import {
  hospitalNow,
  maxPeriods,
  readAppearance,
  saveAppearance,
  validateAppearance,
  type Appearance,
  type Images,
  type Period,
} from './appearanceStore';
import './loginAppearance.css';

function Preview({ mode, scene, src }: { mode: LoginBackgroundMode; scene: Scene; src: string }) {
  const [mobile, setMobile] = useState(false);
  const [available, setAvailable] = useState(0);
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(entry?.contentRect.width ?? 0));
    if (wrapper.current) observer.observe(wrapper.current);
    return () => observer.disconnect();
  }, []);
  const width = mobile ? 390 : 1280;
  const height = mobile ? 900 : 750;
  const zoom = Math.min(available / width, 1);
  return (
    <div
      ref={wrapper}
      className="relative flex justify-center overflow-hidden rounded-xl bg-slate-100"
    >
      {zoom > 0 && (
        <div inert style={{ width, height, zoom }} className="shrink-0 overflow-hidden rounded-xl">
          <LoginScenery preview mode={mode} scene={scene} image={src} fireworks={scene.fireworks}>
            <LoginPageCard
              preview
              isDayGradient={mode === 'day'}
              isAnyLoading={false}
              isGoogleLoading={false}
              error={null}
              errorCode={null}
              onIndividualLoginSuccess={() => {}}
              onGoogleSignIn={() => {}}
            />
          </LoginScenery>
        </div>
      )}
      <button
        className="device"
        aria-label={mobile ? 'Vista de escritorio' : 'Vista de celular'}
        title={mobile ? 'Vista de escritorio' : 'Vista de celular'}
        onClick={() => setMobile(!mobile)}
      >
        {mobile ? <Monitor size={16} /> : <Smartphone size={16} />}
      </button>
    </div>
  );
}

function PeriodFields({
  period,
  change,
  remove,
}: {
  period: Period;
  change: (patch: Partial<Period>) => void;
  remove: () => void;
}) {
  return (
    <div className="period">
      <label>
        Nombre
        <input
          maxLength={48}
          value={period.name}
          onChange={event => change({ name: event.target.value })}
        />
      </label>
      <label>
        Desde
        <input
          type="datetime-local"
          value={period.start}
          onChange={event => change({ start: event.target.value })}
        />
      </label>
      <label>
        Hasta
        <input
          type="datetime-local"
          value={period.end}
          onChange={event => change({ end: event.target.value })}
        />
      </label>
      <button onClick={remove} aria-label="Eliminar período">
        <Trash2 size={16} /> Eliminar
      </button>
    </div>
  );
}

function Studio({ initial, initialImages }: { initial: Appearance; initialImages: Images }) {
  const { confirm } = useConfirmDialog();
  const [data, setData] = useState(initial);
  const [images, setImages] = useState(initialImages);
  const [draft, setDraft] = useState(initial);
  const [mode, setMode] = useState<LoginBackgroundMode>('night');
  const [now, setNow] = useState(hospitalNow);
  const [selection, setSelection] = useState(
    () => initial.periods.find(item => item.start <= now && now < item.end)?.id ?? ''
  );
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => {
    const timer = window.setInterval(() => setNow(hospitalNow()), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const dirty = draft !== data;
  const period = draft.periods.find(item => item.id === selection);
  const active = draft.periods.find(item => item.start <= now && now < item.end);
  const pair = period?.scenes ?? draft.permanent;
  const scene = pair[mode];
  const issue = validateAppearance(draft);
  const change = (next: Appearance) => {
    setStatus('');
    setDraft(next);
  };
  const editPeriod = (patch: Partial<Period>) =>
    change({
      ...draft,
      periods: draft.periods.map(item => (item.id === selection ? { ...item, ...patch } : item)),
    });
  const update = (patch: Partial<Scene>, assets = draft.assets) => {
    const scenes: Scenes = { ...pair, [mode]: { ...scene, ...patch } };
    change({
      ...draft,
      assets,
      permanent: period ? draft.permanent : scenes,
      periods: draft.periods.map(item => (item.id === selection ? { ...item, scenes } : item)),
    });
  };
  const addPeriod = () => {
    const id = crypto.randomUUID();
    const start = draft.periods.reduce(
      (time, item) => (item.end > time ? item.end : time),
      hospitalNow()
    );
    const next: Period = {
      id,
      name: 'Período ' + (draft.periods.length + 1),
      start,
      end: addCalendarDays(start.slice(0, 10), 1) + 'T00:00',
      scenes: pair,
    };
    change({ ...draft, periods: [...draft.periods, next] });
    setSelection(id);
  };
  const removePeriod = () => {
    change({ ...draft, periods: draft.periods.filter(item => item.id !== selection) });
    setSelection('');
  };
  const removeImage = (id: string) => {
    const pairs = [draft.permanent, ...draft.periods.map(item => item.scenes)];
    if (pairs.some(scenes => scenes.day.image === id || scenes.night.image === id)) {
      setStatus(
        'Esta imagen está en uso. Elige otro fondo en los temas y períodos que la utilizan.'
      );
      return;
    }
    change({ ...draft, assets: draft.assets.filter(item => item.id !== id) });
  };
  const save = async () => {
    if (issue || busy) return;
    setBusy(true);
    setStatus('Guardando…');
    try {
      const saved = await saveAppearance(draft, images);
      setData(saved);
      setDraft(saved);
      setStatus('Cambios guardados. El inicio de sesión se actualiza en un minuto.');
    } catch (error) {
      setStatus(
        error instanceof Error && error.message.startsWith('Otra sesión')
          ? error.message
          : 'No se pudo guardar. Revisa la conexión y vuelve a intentarlo.'
      );
    } finally {
      setBusy(false);
    }
  };
  const discard = async () => {
    if (
      !(await confirm({
        title: 'Descartar cambios',
        message: 'Se recuperará la última configuración guardada.',
        confirmText: 'Descartar',
        cancelText: 'Volver',
        variant: 'warning',
      }))
    )
      return;
    setSelection('');
    change(data);
  };
  return (
    <fieldset className="appearance-studio" disabled={busy}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1>Inicio de sesión</h1>
        <div className="flex items-center gap-2">
          {dirty && <button onClick={discard}>Descartar</button>}
          <button className="primary" disabled={!dirty || !!issue} onClick={() => void save()}>
            <Save size={17} /> Guardar cambios
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 max-w-full">
          <CalendarDays size={17} className="pointer-events-none absolute left-3 top-2.5" />
          <select
            className="period-choice"
            value={selection}
            aria-label="Período de publicación"
            onChange={event => setSelection(event.target.value)}
          >
            <option value="">Permanente</option>
            {draft.periods.map(item => (
              <option key={item.id} value={item.id}>
                {item.name} · {item.start.slice(5, 10).split('-').reverse().join('/')}
              </option>
            ))}
          </select>
        </div>
        <button
          className="outline"
          disabled={draft.periods.length >= maxPeriods}
          onClick={addPeriod}
        >
          <Plus size={17} /> Programar
        </button>
        <div className="modes" role="group" aria-label="Tema">
          <button aria-pressed={mode === 'day'} onClick={() => setMode('day')}>
            <SunMedium size={17} /> Día
          </button>
          <button aria-pressed={mode === 'night'} onClick={() => setMode('night')}>
            <MoonStar size={17} /> Noche
          </button>
        </div>
      </div>
      {period && <PeriodFields period={period} change={editPeriod} remove={removePeriod} />}
      <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
        <span>
          Hora de Rapa Nui · {dirty ? 'Vista del borrador' : 'Vigente'} ·{' '}
          {active?.name || 'Permanente'}
        </span>
        {period && <span>Al terminar, vuelve el fondo permanente.</span>}
      </div>
      {(issue || status) && (
        <p role="status" className={issue ? 'text-rose-700' : 'text-teal-800'}>
          {issue || status}
        </p>
      )}
      <div className="studio-grid">
        <div className="min-w-0 space-y-4">
          <Preview
            mode={mode}
            scene={scene}
            src={builtInImage(scene.image) ?? images[scene.image] ?? ''}
          />
          <div className="flex flex-wrap gap-2">
            <button onClick={() => update(pair[mode === 'day' ? 'night' : 'day'])}>
              <Copy size={14} /> Copiar de {mode === 'day' ? 'Noche' : 'Día'}
            </button>
            <button onClick={() => update(defaultScene(mode))}>
              Restaurar {mode === 'day' ? 'Día' : 'Noche'}
            </button>
          </div>
          <BackgroundLibrary
            data={draft}
            images={images}
            selected={scene.image}
            onSelect={image =>
              update({ image, x: image === 'sunset' || image === 'dawn' ? 75 : 50, y: 50 })
            }
            onUpload={(asset, src) => {
              setImages({ ...images, [asset.id]: src });
              update({ image: asset.id, x: 50, y: 50 }, [...draft.assets, asset]);
            }}
            onRename={(id, name) =>
              change({
                ...draft,
                assets: draft.assets.map(item => (item.id === id ? { ...item, name } : item)),
              })
            }
            onRemove={removeImage}
            onBusy={setBusy}
            onError={setStatus}
          />
        </div>
        <SceneEditor scene={scene} onChange={update} />
      </div>
    </fieldset>
  );
}

function LoadStudio() {
  const [result, setResult] = useState<Awaited<ReturnType<typeof readAppearance>>>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    readAppearance()
      .then(value => {
        if (current) setResult(value);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [attempt]);
  if (failed)
    return (
      <div className="rounded-xl bg-white p-5 text-sm">
        No se pudo cargar la configuración.{' '}
        <button
          className="text-teal-800 underline"
          onClick={() => {
            setFailed(false);
            retry(attempt + 1);
          }}
        >
          Reintentar
        </button>
      </div>
    );
  if (!result) return <p className="p-5 text-sm">Cargando fondos…</p>;
  return <Studio initial={result.data} initialImages={result.images} />;
}

export default function LoginAppearanceView() {
  const { role } = useAuth();
  return isAdminAppRole(role) ? <LoadStudio /> : <AccessRestricted />;
}
