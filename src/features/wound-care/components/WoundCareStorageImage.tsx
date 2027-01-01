import React from 'react';
import { woundCareStorageService } from '@/features/wound-care/services/woundCareStorageService';
import { useAuthenticatedStorageUrl } from '@/features/wound-care/hooks/useAuthenticatedStorageUrl';

interface WoundCareStorageImageProps extends Omit<
  React.ImgHTMLAttributes<HTMLImageElement>,
  'src'
> {
  storagePath?: string | null;
  fallbackUrl?: string | null;
}

/**
 * Renders a wound-care photograph or consent image through an authenticated
 * Firebase Storage `getBlob` fetch so clinical images never depend on public
 * bearer download tokens.
 */
export const WoundCareStorageImage: React.FC<WoundCareStorageImageProps> = ({
  storagePath,
  fallbackUrl,
  alt = '',
  ...imgProps
}) => {
  const { url } = useAuthenticatedStorageUrl({
    storagePath,
    fallbackUrl,
    loadBlob: woundCareStorageService.loadBlob,
  });

  return <img {...imgProps} src={url || undefined} alt={alt} />;
};
