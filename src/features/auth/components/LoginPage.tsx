import React, { useState } from 'react';
import { LoginLandscape } from './LoginLandscape';
import { LoginPageCard } from './LoginPageCard';
import { useLoginPageController } from './useLoginPageController';
import { LoginScreenLayout } from '@/components/ui/LoginScreenLayout';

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
  return (
    <LoginScreenLayout
      mode={mode}
      scenery={<LoginLandscape mode={mode} signingIn={isGoogleLoading || individualBusy} />}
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
