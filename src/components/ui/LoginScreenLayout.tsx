import React, { useId } from 'react';
import { MoonStar, SunMedium } from 'lucide-react';
import {
  type LoginBackgroundMode,
  resolveLoginBackgroundImage,
} from '@/hooks/controllers/loginBackgroundModeController';

const LoginIslandPulse = () => {
  const id = useId();
  return (
    <div aria-hidden="true" className="login-island">
      <svg viewBox="0 0 300 132" fill="none">
        <defs>
          <path
            id={id}
            pathLength={400}
            d="M2 76H35l5 -5 5 5h8l6 10 8 -32 7 24 5 -2H220l5 -5 5 5h4l6 10 8 -32 7 24 5 -2H298"
          />
        </defs>
        <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
          <use href={'#' + id} stroke="#15726c" opacity=".2" />
          <use
            href={'#' + id}
            data-testid="login-access-progress"
            stroke="#077d72"
            className="login-island-trace"
          />
          <use href={'#' + id} stroke="#efa624" strokeWidth="5.5" className="login-island-spark" />
        </g>
        <circle
          className="login-island-ring"
          cx="150"
          cy="66"
          r="56"
          stroke="#168b81"
          strokeWidth="1.5"
        />
        <circle cx="150" cy="66" r="61" stroke="#166259" strokeOpacity=".18" />
      </svg>
    </div>
  );
};

export const LOGIN_INPUT_CLASS =
  'mt-1.5 min-h-12 w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-base text-slate-950 shadow-[0_2px_4px_-2px_rgba(23,62,58,0.12)] outline-none transition-[border-color,box-shadow,background-color] duration-200 placeholder:text-stone-600 enabled:hover:border-stone-400 focus:border-teal-700 focus:ring-4 focus:ring-teal-700/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-500 motion-reduce:transition-none';
export const LOGIN_SUBMIT_CLASS =
  'min-h-12 w-full rounded-xl border border-white/10 bg-[#173e3a] px-4 py-2.5 text-base font-semibold text-white shadow-[0_1px_0_rgba(255,255,255,0.12)_inset,0_6px_14px_-8px_rgba(23,62,58,0.5)] transition-[background-color,box-shadow,translate] duration-200 motion-safe:enabled:hover:-translate-y-px enabled:hover:bg-[#0f514b] enabled:hover:shadow-[0_1px_0_rgba(255,255,255,0.12)_inset,0_8px_18px_-8px_rgba(23,62,58,0.55)] active:translate-y-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal-700 disabled:cursor-wait disabled:opacity-60 disabled:shadow-none motion-reduce:transition-none';

interface LoginScreenLayoutProps {
  mode: LoginBackgroundMode;
  children: React.ReactNode;
  onToggleMode?: () => void;
  testId: string;
  authState?: string;
  scenery?: React.ReactNode;
  image?: string;
  position?: string;
  message?: React.ReactNode;
  preview?: boolean;
}

/** Shared, auth-free presentation: startup and the ready form keep the same geometry. */
export const LoginScreenLayout: React.FC<LoginScreenLayoutProps> = ({
  mode,
  children,
  onToggleMode,
  testId,
  authState,
  scenery,
  image = resolveLoginBackgroundImage(mode),
  position,
  message,
  preview,
}) => {
  const backdropClass = mode === 'day' ? 'bg-[#10282c]' : 'bg-[#09171c]';
  const ModeIcon = mode === 'day' ? SunMedium : MoonStar;
  return (
    <div
      data-testid={testId}
      data-auth-state={authState}
      data-background-mode={mode}
      data-background-image={image}
      className={`@container relative overflow-x-clip bg-[#f3efe6] ${preview ? 'h-full' : 'min-h-dvh'}`}
    >
      <button
        type="button"
        onClick={onToggleMode}
        disabled={!onToggleMode}
        className="absolute right-4 top-4 z-30 inline-flex h-9 items-center gap-2 rounded-full border border-white/40 bg-[#071d20]/45 px-3 text-xs font-semibold text-white shadow-sm backdrop-blur-md transition hover:bg-[#071d20]/65 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white disabled:cursor-default @min-[1024px]:right-6 @min-[1024px]:top-6"
        aria-label="Cambiar modo de fondo"
        title="Cambiar modo de fondo"
      >
        <ModeIcon className="h-4 w-4" aria-hidden="true" />
        <span className="hidden @min-[400px]:inline">{mode === 'day' ? 'Día' : 'Noche'}</span>
      </button>

      <div
        className={`relative z-10 grid @min-[1024px]:grid-cols-[minmax(20rem,25rem)_minmax(0,1fr)] ${preview ? 'h-full' : 'min-h-dvh'}`}
      >
        <aside
          className={`absolute inset-x-0 top-0 overflow-hidden ${message ? 'h-60' : 'h-36'} ${backdropClass} @min-[1024px]:relative @min-[1024px]:order-last @min-[1024px]:h-auto`}
          aria-label="Hospital Hanga Roa"
        >
          <div
            data-testid="login-background-image"
            className="absolute inset-0 bg-cover bg-[58%_center] bg-no-repeat @min-[1024px]:bg-center"
            style={{ backgroundImage: `url('${image}')`, backgroundPosition: position }}
            aria-hidden="true"
          />
          {scenery}
          <div
            className="absolute inset-0 bg-[linear-gradient(180deg,rgba(6,24,27,0.45)_0%,rgba(6,24,27,0.12)_46%,rgba(243,239,230,0.98)_100%)] @min-[1024px]:hidden"
            style={
              message
                ? {
                    background:
                      'linear-gradient(180deg, #06181b70, #06181b55 55%, #06181b99 80%, #f3efe6 100%)',
                  }
                : undefined
            }
            aria-hidden="true"
          />
          <div
            className="absolute inset-0 hidden @min-[1024px]:block bg-[linear-gradient(180deg,rgba(4,20,24,0.08)_0%,rgba(4,20,24,0.12)_56%,rgba(4,20,24,0.72)_100%)]"
            aria-hidden="true"
          />
          {message}
        </aside>
        <section
          className={`relative flex flex-col px-5 pb-4 ${message ? 'pt-52' : 'pt-24 @max-[1024px]:[@media(max-height:600px)]:pt-16'} @min-[640px]:px-8 @min-[1024px]:bg-[#f3efe6] @min-[1024px]:px-8 @min-[1024px]:py-6`}
        >
          <header className="absolute left-5 right-20 top-4 z-20 flex items-center justify-between @min-[640px]:left-8 @min-[1024px]:static @min-[1024px]:right-auto @min-[1024px]:top-auto @min-[1024px]:z-auto @min-[1024px]:justify-start">
            <div className="hidden items-center gap-3 @min-[1024px]:flex">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-stone-300/80 bg-white/75 p-2 shadow-[0_8px_20px_-14px_rgba(15,23,42,0.5)]">
                <img
                  src="/images/logos/logo_HHR.svg"
                  alt="Hospital Hanga Roa"
                  className="h-full w-full object-contain"
                  width="32"
                  height="32"
                />
              </div>
              <div>
                <p className="font-display text-[15px] font-semibold text-slate-950">
                  Hospital Hanga Roa
                </p>
                <p className="mt-0.5 text-[11px] text-stone-600">Servicio de Hospitalizados</p>
              </div>
            </div>
            <div className="flex items-center gap-2.5 text-white drop-shadow-[0_1px_3px_rgba(4,20,24,0.8)] @min-[1024px]:hidden">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/45 bg-[#071d20]/35 p-2 backdrop-blur-md">
                <img
                  src="/images/logos/logo_HHR.svg"
                  alt=""
                  className="h-full w-full object-contain"
                  width="32"
                  height="32"
                />
              </div>
              <div>
                <p className="font-display text-sm font-semibold">Hospital Hanga Roa</p>
                <p className="text-[11px] text-white/80">Servicio de Hospitalizados</p>
              </div>
            </div>
          </header>

          <main className="mx-auto flex w-full max-w-[21rem] flex-1 flex-col justify-center py-3 @min-[1024px]:mx-0">
            <div className="mb-6">
              <h1 className="font-display text-[1.85rem] font-semibold leading-tight tracking-[-0.025em] text-slate-950">
                Iniciar sesión
              </h1>
            </div>
            {children}
          </main>

          <footer className="login-support-footer mx-auto w-full max-w-[21rem] border-t border-stone-300/80 pt-2 text-[11px] leading-4 text-stone-600 @min-[1024px]:mx-0">
            <p>
              <span className="font-medium text-stone-700">
                Hospital Hanga Roa · Rapa Nui, Chile
              </span>
              <span className="mx-1.5 text-stone-400" aria-hidden="true">
                ·
              </span>
              Soporte:{' '}
              <a
                href="mailto:daniel.opazo@hospitalhangaroa.cl"
                className="text-teal-800 underline decoration-teal-800/35 underline-offset-4 transition hover:text-teal-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
              >
                daniel.opazo@hospitalhangaroa.cl
              </a>
            </p>
          </footer>
        </section>
      </div>
    </div>
  );
};

export const LoginCardFrame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <section aria-label="Acceso a HHR" className="text-slate-950">
    {children}
  </section>
);

export const LoginAccessPending = ({
  title = 'Validando tu acceso…',
  hint = 'Estamos comprobando los permisos de tu cuenta.',
  testId,
}: {
  title?: string;
  hint?: string;
  testId?: string;
}) => (
  <div
    role="status"
    aria-atomic="true"
    data-testid={testId}
    className="flex h-full flex-col items-center justify-center gap-3 py-3 text-center"
  >
    <LoginIslandPulse />
    <div>
      <p className="text-base font-semibold tracking-tight text-[#173e3a]">{title}</p>
      <p className="mx-auto mt-1 max-w-64 text-balance text-xs leading-5 text-stone-600">{hint}</p>
    </div>
  </div>
);

export type LoginShellLoadingPhase = 'preparing' | 'validating' | 'closing';

const LOADING_MESSAGES = {
  preparing: {
    title: 'Preparando pantalla de acceso…',
    hint: 'Enseguida podrás ingresar con tu cuenta.',
  },
  validating: {},
  closing: {
    title: 'Cerrando sesión…',
    hint: 'Enseguida volverás a la pantalla de acceso.',
  },
};

/**
 * Startup preparation and post-submit validation share the exact `h-64` form slot
 * geometry, while using calm preparation copy on cold boot and active validation
 * copy only when credentials or a session are actually being verified.
 */
export const LoginAccessLoadingPlaceholder = ({
  phase = 'preparing',
}: {
  phase?: LoginShellLoadingPhase;
}) => (
  <div className="space-y-4">
    <div className="h-64">
      <LoginAccessPending {...LOADING_MESSAGES[phase]} />
    </div>
    <div
      className="flex items-start gap-4 border-t border-stone-200 pt-3 text-xs text-stone-600"
      aria-hidden="true"
    >
      <div className="h-11 w-11 shrink-0 rounded-full border border-stone-300 bg-white" />
      <div className="flex min-h-11 flex-1 items-center justify-end gap-3 font-medium text-stone-700">
        <span>Ayuda de acceso</span>
        <span className="text-base">+</span>
      </div>
    </div>
  </div>
);
