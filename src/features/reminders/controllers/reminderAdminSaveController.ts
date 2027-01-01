/**
 * Pure orchestrator for the "save reminder" admin flow.
 *
 * Extracted from `useReminderAdmin.saveReminder` (which had grown into
 * a 115-LOC callback mixing validation, domain construction, four
 * separate use-case calls, conditional image upload, error mapping,
 * notification dispatch and local state updates). The controller keeps
 * the orchestration deterministic and side-effect-free at the React
 * boundary: it takes a submission + a context (use cases, current
 * user, current form state, now-timestamp) and returns a tagged
 * outcome. The calling hook stays thin — it owns React state, dispatch
 * to UI notifications, and the exception → user-facing-message
 * mapping that needs the real error object (`resolveReminderAdminErrorMessage`).
 *
 * This split makes the save flow exhaustively unit-testable without
 * rendering the admin screen, and gives the hook a single switch over
 * the outcome instead of nested try/catches.
 */

import {
  buildReminderFromDraft,
  validateReminderDraft,
  type ReminderDraftInput,
} from '@/features/reminders/domain/reminderValidation';
import { buildReminderTabImageFileName } from '@/features/reminders/domain/reminderTabs';
import type { Reminder, ReminderTab } from '@/types/reminders';
import type { createReminderUseCases } from '@/features/reminders/application/reminderUseCases';

type ReminderUseCases = ReturnType<typeof createReminderUseCases>;

export type ReminderImageOutcome =
  'saved_without_image' | 'saved_with_image' | 'permission_denied_image_upload';

/** Cambio de imagen de una pestaña adicional, indexado por el id de la pestaña. */
export interface ReminderTabImageChange {
  imageFile?: File | null;
  removeImage?: boolean;
}

export interface ReminderAdminSaveSubmission {
  draft: ReminderDraftInput;
  imageFile: File | null;
  removeImage: boolean;
  tabImages?: Record<string, ReminderTabImageChange>;
}

export interface ReminderAdminCurrentUser {
  uid?: string | null;
  displayName?: string | null;
  email?: string | null;
}

export interface ReminderAdminSaveContext {
  reminderId: string;
  formReminder: Reminder | null;
  currentUser: ReminderAdminCurrentUser | null | undefined;
  useCases: Pick<
    ReminderUseCases,
    'createReminder' | 'deleteReminderImage' | 'uploadReminderImage' | 'updateReminder'
  >;
  /** ISO timestamp captured at the start of the save attempt. */
  now: string;
}

export type ReminderAdminSaveOutcome =
  | { kind: 'invalid'; message: string }
  | { kind: 'failed_with_message'; message: string }
  | {
      kind: 'saved';
      /** `permission_denied_image_upload` when any image (main or tab) could not be uploaded. */
      imageOutcome: ReminderImageOutcome;
      /** Non-fatal, user-relevant warnings collected during save (e.g. an
       * old image could not be deleted but the new state was persisted). */
      warnings: string[];
    };

const resolveCreatedByName = (currentUser: ReminderAdminCurrentUser | null | undefined): string =>
  currentUser?.displayName?.trim() || currentUser?.email?.trim() || 'Jefatura';

const withoutTabImage = (tab: ReminderTab): ReminderTab => ({
  id: tab.id,
  title: tab.title,
  message: tab.message,
});

const renameFile = (file: File, name: string): File =>
  new File([file], name, { type: file.type, lastModified: file.lastModified });

export const executeReminderAdminSave = async (
  submission: ReminderAdminSaveSubmission,
  context: ReminderAdminSaveContext
): Promise<ReminderAdminSaveOutcome> => {
  const { reminderId, formReminder, currentUser, useCases, now } = context;
  const tabImages = submission.tabImages ?? {};
  const previousTabs = formReminder?.tabs ?? [];
  const findPreviousTab = (tabId: string): ReminderTab | undefined =>
    previousTabs.find(tab => tab.id === tabId);

  // The stored image of each tab comes from the saved reminder, never from the form draft.
  const draft: ReminderDraftInput = {
    ...submission.draft,
    tabs: submission.draft.tabs?.map(tab => ({
      ...tab,
      imageUrl: tabImages[tab.id]?.removeImage ? undefined : findPreviousTab(tab.id)?.imageUrl,
    })),
  };

  const [firstIssue] = validateReminderDraft(draft, {
    tabIdsWithPendingImage: Object.keys(tabImages).filter(tabId => tabImages[tabId]?.imageFile),
  });
  if (firstIssue) {
    return { kind: 'invalid', message: firstIssue.message };
  }

  const previousImagePath = formReminder?.imagePath;
  const nextImageWasRemoved = submission.removeImage && Boolean(previousImagePath);
  const warnings: string[] = [];
  const requestedImageDeletions = new Set<string>();

  const deleteStoredImage = async (imagePath: string, fallbackWarning: string): Promise<void> => {
    if (requestedImageDeletions.has(imagePath)) return;
    requestedImageDeletions.add(imagePath);
    const deleteResult = await useCases.deleteReminderImage(imagePath);
    if (deleteResult.status !== 'success') {
      warnings.push(deleteResult.userSafeMessage || fallbackWarning);
    }
  };

  const reminder = buildReminderFromDraft(
    reminderId,
    {
      ...draft,
      imageUrl: submission.removeImage ? undefined : formReminder?.imageUrl,
    },
    {
      createdBy: currentUser?.uid ?? 'system',
      createdByName: resolveCreatedByName(currentUser),
      createdAt: now,
      updatedAt: now,
    },
    formReminder
  );

  let tabs: ReminderTab[] = (reminder.tabs ?? []).map(tab =>
    tabImages[tab.id]?.removeImage ? withoutTabImage(tab) : tab
  );
  const hasTabs = tabs.length > 0;

  const createResult = await useCases.createReminder({
    ...reminder,
    imageUrl: submission.removeImage ? undefined : reminder.imageUrl,
    imagePath: submission.removeImage ? undefined : formReminder?.imagePath,
    ...(hasTabs ? { tabs } : {}),
  });

  if (createResult.status !== 'success') {
    return {
      kind: 'failed_with_message',
      message: createResult.userSafeMessage || 'No se pudo crear el aviso.',
    };
  }

  if (nextImageWasRemoved && previousImagePath) {
    await deleteStoredImage(previousImagePath, 'No se pudo eliminar la imagen del aviso.');
  }

  // Images of tabs that were deleted, or whose image was removed, no longer belong to the reminder.
  const keptTabImagePaths = new Set(tabs.flatMap(tab => (tab.imagePath ? [tab.imagePath] : [])));
  for (const previousTab of previousTabs) {
    if (previousTab.imagePath && !keptTabImagePaths.has(previousTab.imagePath)) {
      await deleteStoredImage(
        previousTab.imagePath,
        `No se pudo eliminar la imagen de la pestaña "${previousTab.title}".`
      );
    }
  }

  let uploadedCount = 0;
  let failedUploadCount = 0;
  const patch: Partial<Reminder> = {};
  const replacedImages: Array<{ imagePath: string; fallbackWarning: string }> = [];
  const uploadedImagePaths: string[] = [];
  // What the reminder already saved above points at; an upload may reuse one of these paths.
  const savedImagePaths = new Set(keptTabImagePaths);
  if (!submission.removeImage && previousImagePath) savedImagePaths.add(previousImagePath);

  if (submission.imageFile) {
    const uploadResult = await useCases.uploadReminderImage({
      reminderId,
      file: submission.imageFile,
    });

    if (uploadResult.status !== 'success' || !uploadResult.data) {
      failedUploadCount += 1;
      warnings.push(uploadResult.userSafeMessage || 'No se pudo subir la imagen del aviso.');
    } else {
      uploadedCount += 1;
      uploadedImagePaths.push(uploadResult.data.imagePath);
      patch.imageUrl = uploadResult.data.imageUrl;
      patch.imagePath = uploadResult.data.imagePath;
      if (previousImagePath && previousImagePath !== uploadResult.data.imagePath) {
        replacedImages.push({
          imagePath: previousImagePath,
          fallbackWarning: 'No se pudo eliminar la imagen anterior del aviso.',
        });
      }
    }
  }

  let uploadedTabImageCount = 0;
  for (const tab of tabs) {
    const tabImageFile = tabImages[tab.id]?.imageFile;
    if (!tabImageFile) continue;

    const uploadResult = await useCases.uploadReminderImage({
      reminderId,
      file: renameFile(tabImageFile, buildReminderTabImageFileName(tab.id, tabImageFile.name)),
    });

    if (uploadResult.status !== 'success' || !uploadResult.data) {
      failedUploadCount += 1;
      warnings.push(
        `Pestaña "${tab.title}": ${uploadResult.userSafeMessage || 'no se pudo subir la imagen.'}`
      );
      continue;
    }

    const uploaded = uploadResult.data;
    const previousTabImagePath = findPreviousTab(tab.id)?.imagePath;
    uploadedCount += 1;
    uploadedTabImageCount += 1;
    uploadedImagePaths.push(uploaded.imagePath);
    tabs = tabs.map(item =>
      item.id === tab.id
        ? { ...item, imageUrl: uploaded.imageUrl, imagePath: uploaded.imagePath }
        : item
    );
    if (previousTabImagePath && previousTabImagePath !== uploaded.imagePath) {
      replacedImages.push({
        imagePath: previousTabImagePath,
        fallbackWarning: `No se pudo eliminar la imagen anterior de la pestaña "${tab.title}".`,
      });
    }
  }

  if (uploadedCount > 0) {
    const updateResult = await useCases.updateReminder(reminderId, {
      ...patch,
      ...(uploadedTabImageCount > 0 ? { tabs } : {}),
      updatedAt: new Date().toISOString(),
    });

    if (updateResult.status !== 'success') {
      // The reminder keeps its earlier images, so the files just uploaded belong to nothing.
      for (const imagePath of uploadedImagePaths) {
        if (!savedImagePaths.has(imagePath)) {
          await deleteStoredImage(imagePath, 'No se pudo eliminar una imagen sin usar.');
        }
      }
      return {
        kind: 'failed_with_message',
        message: updateResult.userSafeMessage || 'No se pudo actualizar el aviso.',
      };
    }

    for (const replaced of replacedImages) {
      await deleteStoredImage(replaced.imagePath, replaced.fallbackWarning);
    }
  }

  const imageOutcome: ReminderImageOutcome =
    failedUploadCount > 0
      ? 'permission_denied_image_upload'
      : uploadedCount > 0
        ? 'saved_with_image'
        : 'saved_without_image';

  return { kind: 'saved', imageOutcome, warnings };
};
