import React, { useEffect, useState } from 'react';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { LoginScenery } from './LoginScenery';
import { useLoginAppearance } from './useLoginAppearance';
import { LoginPageCard } from './LoginPageCard';
import { useLoginPageController } from './useLoginPageController';

/** Año Nuevo 2027: solo estos dos días del calendario del hospital (Rapa Nui). */
const NEW_YEAR_CELEBRATION_DAYS: ReadonlySet<string> = new Set(['2026-12-31', '2027-01-01']);
const LAST_CELEBRATION_DAY = '2027-01-01';
const DATE_CHECK_MS = 60_000;

export const isNewYearCelebrationDay = (now: Date = new Date()): boolean =>
  NEW_YEAR_CELEBRATION_DAYS.has(getClinicalCalendarDateISO(now));

const useNewYearCelebrationDay = (): boolean => {
  const [celebrating, setCelebrating] = useState(() => isNewYearCelebrationDay());

  useEffect(() => {
    if (getClinicalCalendarDateISO(new Date()) > LAST_CELEBRATION_DAY) return;
    const refresh = () => setCelebrating(isNewYearCelebrationDay());
    const timer = window.setInterval(refresh, DATE_CHECK_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return celebrating;
};

export interface LoginPageProps {
  onLoginSuccess: () => void;
  initialAuthError?: {
    message: string;
    code?: string | null;
  } | null;
  onPreloadPostLoginRoute?: () => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({
  onLoginSuccess,
  initialAuthError,
  onPreloadPostLoginRoute,
}) => {
  const [individualBusy, setIndividualBusy] = useState(false);
  const celebratingNewYear = useNewYearCelebrationDay();
  const {
    error,
    errorCode,
    isGoogleLoading,
    isAnyLoading,
    isDayGradient,
    canRetryGoogleSignIn,
    handleGoogleSignIn,
    toggleBackgroundMode,
  } = useLoginPageController(onLoginSuccess, initialAuthError, onPreloadPostLoginRoute);
  const mode = isDayGradient ? 'day' : 'night';
  const signingIn = isGoogleLoading || individualBusy;
  const { scene, image } = useLoginAppearance(mode, signingIn);
  return (
    <LoginScenery
      mode={mode}
      scene={image ? scene : undefined}
      image={image}
      signingIn={signingIn}
      fireworks={scene?.fireworks ?? celebratingNewYear}
      authState={isGoogleLoading ? 'google-loading' : individualBusy ? 'rut-loading' : 'idle'}
      onToggleMode={toggleBackgroundMode}
    >
      <LoginPageCard
        isDayGradient={isDayGradient}
        isAnyLoading={isAnyLoading || individualBusy}
        onIndividualLoginSuccess={onLoginSuccess}
        onIndividualBusyChange={setIndividualBusy}
        onPreloadPostLoginRoute={onPreloadPostLoginRoute}
        isGoogleLoading={isGoogleLoading}
        error={error}
        errorCode={errorCode}
        canRetryGoogleSignIn={canRetryGoogleSignIn}
        onGoogleSignIn={() => handleGoogleSignIn()}
      />
    </LoginScenery>
  );
};
