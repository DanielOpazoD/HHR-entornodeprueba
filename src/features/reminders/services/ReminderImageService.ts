import { getActiveHospitalId } from '@/constants/firestorePaths';
import { defaultReminderStorageRuntime } from '@/features/reminders/services/reminderRuntime';
import { REMINDER_IMAGE_MAX_BYTES } from './reminderShared';
import { usesFirebaseGateway } from '@/services/firebase-runtime/firebaseGateway';
import { storageImageReference } from '@/services/storage/storageImageSource';

const sanitizeFileName = (name: string): string =>
  name.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-');

const buildReminderImagePath = (reminderId: string, filename: string): string =>
  `reminders/${getActiveHospitalId()}/${reminderId}/${sanitizeFileName(filename)}`;

export interface ReminderImageServiceDependencies {
  runtime?: typeof defaultReminderStorageRuntime;
}

export const createReminderImageService = ({
  runtime = defaultReminderStorageRuntime,
}: ReminderImageServiceDependencies = {}) => ({
  async uploadImage(
    reminderId: string,
    file: File
  ): Promise<{ imageUrl: string; imagePath: string }> {
    if (!file.type.startsWith('image/')) {
      throw new Error('Solo se permiten imágenes PNG, JPG o WEBP.');
    }
    if (file.size > REMINDER_IMAGE_MAX_BYTES) {
      throw new Error('La imagen supera el límite de 2MB.');
    }

    const storage = await runtime.getStorage();
    const imagePath = buildReminderImagePath(reminderId, file.name);
    const storageRef = runtime.ref(storage, imagePath);
    const managed = usesFirebaseGateway();
    const upload = await runtime.uploadBytes(storageRef, file, {
      contentType: file.type,
      ...(managed ? { cacheControl: 'private, no-store' } : {}),
      customMetadata: {
        module: 'reminders',
        reminderId,
      },
    });
    const imageUrl = managed
      ? storageImageReference(storageRef.bucket, imagePath, upload.metadata.generation)
      : await runtime.getDownloadURL(storageRef);
    return { imageUrl, imagePath };
  },

  async deleteImage(imagePath?: string): Promise<void> {
    if (!imagePath) return;
    const storage = await runtime.getStorage();
    await runtime.deleteObject(runtime.ref(storage, imagePath));
  },
});

export const ReminderImageService = createReminderImageService();
