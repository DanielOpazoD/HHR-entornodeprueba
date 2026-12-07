import {
  type AuthRuntimeOptions,
  defaultAuthRuntime,
} from '@/services/firebase-runtime/authRuntime';

export const resolveCurrentUserBearerToken = async (
  options?: AuthRuntimeOptions
): Promise<string | null> => {
  const authRuntime = options?.authRuntime ?? defaultAuthRuntime;
  await authRuntime.ready;

  const currentUser = authRuntime.getCurrentUser();
  if (!currentUser || currentUser.isAnonymous) {
    return null;
  }

  return currentUser.getIdToken();
};

export const resolveCurrentUserAuthHeaders = async (
  options?: AuthRuntimeOptions
): Promise<Record<string, string>> => {
  const token = await resolveCurrentUserBearerToken(options);
  if (!token) {
    return {};
  }

  return {
    Authorization: `Bearer ${token}`,
  };
};
