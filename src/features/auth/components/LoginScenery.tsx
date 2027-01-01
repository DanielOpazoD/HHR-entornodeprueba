import { lazy, Suspense } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { LoginScreenLayout } from '@/components/ui/LoginScreenLayout';
import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';
import type { Scene } from '@/shared/loginAppearance/model';
import { LoginLandscape } from './LoginLandscape';

const LoginNewYearFireworks = lazy(() => import('./LoginNewYearFireworks'));

const fonts = { sans: 'system-ui', serif: 'Georgia, serif', mono: 'monospace' };
const alignment = { top: 'items-start', center: 'items-center', bottom: 'items-end' };

function LoginMessage({ scene }: { scene: Scene }) {
  const { text, color, font, style, size, position } = scene;
  const scale = Math.min(size, text.length > 70 ? 32 : text.length > 42 ? 44 : size);
  return (
    <div
      className={`pointer-events-none absolute inset-x-0 top-16 bottom-12 flex justify-center px-5 @min-[1024px]:bottom-[9%] @min-[1024px]:justify-start @min-[1024px]:px-[7%] ${alignment[position]}`}
    >
      <p
        className={`max-w-full whitespace-pre-line [overflow-wrap:anywhere] break-words [text-wrap:balance] text-center leading-[1.12] @min-[1024px]:text-left ${style === 'panel' ? 'rounded-xl bg-slate-950/70 px-4 py-2' : ''}`}
        style={{
          color,
          fontFamily: fonts[font],
          fontWeight: style === 'bold' ? 700 : 400,
          fontStyle: style === 'italic' ? 'italic' : 'normal',
          fontSize: `clamp(18px, ${scale / 18}cqw, ${scale}px)`,
          textShadow: '0 2px 5px #071d20, 0 1px 12px #071d20',
        }}
      >
        {text}
      </p>
    </div>
  );
}

interface Props {
  mode: LoginBackgroundMode;
  scene?: Scene;
  image?: string;
  fireworks: boolean;
  signingIn?: boolean;
  preview?: boolean;
  onToggleMode?: () => void;
  authState?: string;
  children: React.ReactNode;
}

export function LoginScenery({
  mode,
  scene,
  image,
  fireworks,
  signingIn = false,
  preview,
  children,
  ...props
}: Props) {
  const landscape = scene ? scene.image : mode;
  const position = scene ? `${scene.x}% ${scene.y}%` : undefined;
  return (
    <LoginScreenLayout
      {...props}
      mode={mode}
      image={image}
      position={position}
      preview={preview}
      testId={preview ? 'login-preview' : 'login-page'}
      message={scene?.text.trim() ? <LoginMessage scene={scene} /> : undefined}
      scenery={
        <>
          {(landscape === 'day' || landscape === 'night') && (
            <LoginLandscape mode={landscape} signingIn={signingIn} position={position} />
          )}
          {fireworks && (
            <ErrorBoundary fallback={null}>
              <Suspense fallback={null}>
                <LoginNewYearFireworks mode={mode} paused={signingIn} position={position} />
              </Suspense>
            </ErrorBoundary>
          )}
        </>
      }
    >
      {children}
    </LoginScreenLayout>
  );
}
