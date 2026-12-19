import { createLocalProfileStore } from '@/utils/localStorageStore';

export interface UserAvatarProfile {
  uid: string;
  email: string;
  photoURL: string;
  storagePath: string;
  updatedAt: string;
}

const avatarProfileStore = createLocalProfileStore<UserAvatarProfile>(
  'hhr_user_avatar_profiles_v1'
);

export const normalizeUserAvatarUid = (uid: string): string => String(uid || '').trim();

export const readCachedUserAvatarProfile = (
  uidInput: string | null | undefined
): UserAvatarProfile | null => {
  const uid = normalizeUserAvatarUid(uidInput || '');
  return uid ? avatarProfileStore.read(uid) : null;
};

export const writeCachedUserAvatarProfile = (
  profile: UserAvatarProfile | null,
  uidInput: string
): void => {
  const uid = normalizeUserAvatarUid(uidInput);
  if (!uid) return;
  avatarProfileStore.write(uid, profile);
};

export const clearCachedUserAvatarProfiles = (): void => {
  avatarProfileStore.clear();
};
