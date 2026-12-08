import { Suspense } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useAuth } from '@/context/AuthContext';

const loadNursingHandoffOverlays = () => import('./NursingHandoffOverlays');
const NursingHandoffLogoutDialog = lazyWithRetry(() =>
  loadNursingHandoffOverlays().then(module => ({ default: module.NursingHandoffLogoutDialog }))
);
const NursingHandoffSessionNotice = lazyWithRetry(() =>
  loadNursingHandoffOverlays().then(module => ({ default: module.NursingHandoffSessionNotice }))
);

export const AuthSessionOverlays = () => {
  const { logoutPrompt, authorizedUser } = useAuth();
  return (
    <Suspense fallback={null}>
      {logoutPrompt && <NursingHandoffLogoutDialog {...logoutPrompt} />}
      {authorizedUser && (
        <NursingHandoffSessionNotice key={authorizedUser.uid} uid={authorizedUser.uid} />
      )}
    </Suspense>
  );
};
