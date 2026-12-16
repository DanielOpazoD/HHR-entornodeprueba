import { WoundCareConsentRepository } from '@/features/wound-care/services/WoundCareConsentRepository';
import { WoundCarePhotoRepository } from '@/features/wound-care/services/WoundCarePhotoRepository';
import { woundCareStorageService } from '@/features/wound-care/services/woundCareStorageService';
import type { WoundCareAuditActor } from '@/features/wound-care/types/woundCare';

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
