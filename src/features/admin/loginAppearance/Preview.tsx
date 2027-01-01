import { useEffect, useRef, useState } from 'react';
import { Monitor, Smartphone } from 'lucide-react';
import { LoginScenery, LoginPageCard } from '@/features/auth/public';
import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';
import type { Scene } from '@/shared/loginAppearance/model';

export function Preview({
  mode,
  scene,
  src,
}: {
  mode: LoginBackgroundMode;
  scene: Scene;
  src: string;
}) {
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
