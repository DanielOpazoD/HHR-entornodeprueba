import React, { lazy, Suspense, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { LoginLandscape } from './LoginLandscape';
import { isNewYearCelebrationDay } from './newYearCelebration';
import { LoginPageCard } from './LoginPageCard';
import { useLoginPageController } from './useLoginPageController';
import { LoginScreenLayout } from '@/components/ui/LoginScreenLayout';

// Seasonal decoration: fetched only on the celebration days and never allowed to block login.
const LoginNewYearFireworks = lazy(() => import('./LoginNewYearFireworks'));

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
  const [celebratingNewYear] = useState(() => isNewYearCelebrationDay());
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
  return (
    <LoginScreenLayout
      mode={mode}
      scenery={
        <>
          <LoginLandscape mode={mode} signingIn={signingIn} />
          {celebratingNewYear && (
            <ErrorBoundary fallback={null}>
              <Suspense fallback={null}>
                <LoginNewYearFireworks mode={mode} paused={signingIn} />
              </Suspense>
            </ErrorBoundary>
          )}
        </>
      }
      testId="login-page"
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
    </LoginScreenLayout>
  );
};
