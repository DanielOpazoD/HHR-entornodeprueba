import {
  EmailAuthProvider,
  GoogleAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
} from 'firebase/auth';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';

// Reconfirm the existing identity. Never sign in as a different user or replay a mutation.
export async function confirmAdminSession(uid: string, password: string) {
  const user = defaultAuthRuntime.getCurrentUser();
  if (!user?.email || user.uid !== uid) throw new Error('Sesión no disponible');
  if (uid.startsWith('hhrn_')) {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  } else {
    await reauthenticateWithPopup(user, new GoogleAuthProvider());
  }
}
