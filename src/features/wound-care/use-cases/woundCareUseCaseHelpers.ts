/**
 * Internal helpers and repository contracts shared by wound-care use case modules.
 *
 * Re-exported through woundCareUseCases.ts for the single public surface;
 * individual use-case modules (consent, photo) import from here directly.
 */

import { WoundCareConsentRepository } from '@/features/wound-care/services/WoundCareConsentRepository';
import { WoundCarePhotoRepository } from '@/features/wound-care/services/WoundCarePhotoRepository';
import { woundCareStorageService } from '@/features/wound-care/services/woundCareStorageService';
import type { WoundCareAuditActor } from '@/features/wound-care/types/woundCare';
import { getTodayISO } from '@/utils/dateCoreUtils';

export type WoundCareConsentPort = Pick<
  typeof WoundCareConsentRepository,
  'getByEpisode' | 'getAnyByEpisode' | 'listByPatientRut' | 'create'
> & {
  revoke: (
    consentId: string,
    patch: {
      revokedAt: string;
      revokedBy: WoundCareAuditActor;
      revocationReason: string;
    },
    hospitalId?: string
  ) => Promise<void>;
};

export type WoundCarePhotoPort = Pick<
  typeof WoundCarePhotoRepository,
  'listByEpisode' | 'listByPatientRut' | 'create' | 'updateDescription' | 'softDelete'
>;

export type WoundCareStoragePort = Pick<
  typeof woundCareStorageService,
  'uploadPhoto' | 'uploadConsent' | 'uploadThumbnail' | 'deleteFile'
>;

export const defaultWoundCareConsentPort: WoundCareConsentPort = WoundCareConsentRepository;
export const defaultWoundCarePhotoPort: WoundCarePhotoPort = WoundCarePhotoRepository;
export const defaultWoundCareStoragePort: WoundCareStoragePort = woundCareStorageService;

export interface EpisodeContext {
  episodeKey: string;
  patientRut: string;
  patientName: string;
}

export interface WoundCareConsentDeps {
  consentPort?: WoundCareConsentPort;
  storagePort?: WoundCareStoragePort;
}

export interface WoundCarePhotoDeps {
  photoPort?: WoundCarePhotoPort;
  consentPort?: WoundCareConsentPort;
  storagePort?: WoundCareStoragePort;
}

export const generateId = (): string => crypto.randomUUID();

export const todayDateString = (): string => getTodayISO();

export const extractFileExtension = (file: File): string => {
  const parts = file.name.split('.');
  const extension = parts.length > 1 ? parts[parts.length - 1] : undefined;
  return extension !== undefined ? extension.toLowerCase() : 'bin';
};

export const buildConsentStoragePath = (
  hospitalId: string,
  patientRut: string,
  episodeKey: string,
  consentId: string,
  extension: string
): string =>
  `wound-care/consents/${hospitalId}/${patientRut}/${episodeKey}/${consentId}.${extension}`;

export const buildPhotoStoragePath = (
  hospitalId: string,
  patientRut: string,
  episodeKey: string,
  date: string,
  photoId: string
): string => `wound-care/photos/${hospitalId}/${patientRut}/${episodeKey}/${date}/${photoId}.webp`;

export const buildThumbnailStoragePath = (
  hospitalId: string,
  patientRut: string,
  episodeKey: string,
  date: string,
  photoId: string
): string =>
  `wound-care/thumbnails/${hospitalId}/${patientRut}/${episodeKey}/${date}/${photoId}_thumb.webp`;
