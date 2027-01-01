import React, { useState } from 'react';
import { LoginScenery } from './LoginScenery';
import { useLoginAppearance } from './useLoginAppearance';
import { useNewYearCelebrationDay } from './newYearCelebration';
import { LoginPageCard } from './LoginPageCard';
import { useLoginPageController } from './useLoginPageController';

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
