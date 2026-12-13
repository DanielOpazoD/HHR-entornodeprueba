import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { useUserSignatureImage, type UserSignatureImage } from '@/hooks/useUserSignatureImage';
import {
  describeUserSignatureFileProblem,
  type UserSignatureAssetKind,
} from '@/services/user-profile/userSignatureService';
import type { PdfBottomLeftRect, PdfSignatureAssets } from '@/services/pdf/pdfSignatureOverlay';
import { normalizeSignatureImageToPngBytes } from '@/utils/signatureImageUtils';

export interface DocumentSignatureAssetSlot {
  kind: UserSignatureAssetKind;
  saved: UserSignatureImage;
  localUrl: string | null;
  include: boolean;
  setInclude: (value: boolean) => void;
  error: string;
  attach: (file?: File) => void;
  url: string | null;
  busy: boolean;
  failed: boolean;
  useSaved: () => void;
  retry: () => void;
}

export interface DocumentSignatureSelectionOptions {
  /** Whether saved signature/stamp assets start checked for the current scope (defaults to true). */
  defaultInclude?: boolean;
  /** Optional document/context scope key; changing it resets `include` back to `defaultInclude`. */
  scopeKey?: string;
}

export interface DocumentSignatureSelection {
  uid: string | null;
  signature: DocumentSignatureAssetSlot;
  stamp: DocumentSignatureAssetSlot;
  hasAnyAsset: boolean;
  hasLocalOverride: boolean;
  busy: boolean;
  failed: boolean;
  contextKey: string;
  resolvePdfAssets: (rectOverrides?: {
    signatureRect?: PdfBottomLeftRect;
    stampRect?: PdfBottomLeftRect;
  }) => Promise<PdfSignatureAssets | undefined>;
}

const useAssetSlot = (
  uid: string | null,
  kind: UserSignatureAssetKind,
  defaultInclude: boolean,
  scopeKey: string
): DocumentSignatureAssetSlot => {
  const epoch = useSessionEpoch();
  const ownerKey = `${uid ?? ''}|${epoch}`;
  const includeScopeKey = `${ownerKey}|${scopeKey}|${defaultInclude ? '1' : '0'}`;
  const [reloadToken, setReloadToken] = useState(0);
  const [localState, setLocalState] = useState<{ ownerKey: string; url: string | null }>({
    ownerKey,
    url: null,
  });
  const [includeState, setIncludeState] = useState<{ key: string; value: boolean } | null>(null);
  // A colleague's draft only needs the asset the viewer selects. Keep it through further toggles.
  const selected = includeState?.key === includeScopeKey;
  if (includeState && !selected) setIncludeState(null);
  const saved = useUserSignatureImage(
    defaultInclude || selected ? uid : null,
    reloadToken,
    undefined,
    kind
  );
  const [errorState, setErrorState] = useState<{ ownerKey: string; message: string }>({
    ownerKey,
    message: '',
  });
  const owned = useRef<string | null>(null);

  const include = selected ? includeState.value : defaultInclude;
  const setInclude = useCallback(
    (value: boolean) => {
      setIncludeState({ key: includeScopeKey, value });
    },
    [includeScopeKey]
  );

  const localUrl = localState.ownerKey === ownerKey ? localState.url : null;
  const error = errorState.ownerKey === ownerKey ? errorState.message : '';

  // Revoke any local object URL whenever the session/user changes or the caller unmounts.
  useEffect(
    () => () => {
      if (owned.current) {
        URL.revokeObjectURL(owned.current);
        owned.current = null;
      }
    },
    [ownerKey]
  );

  const replace = useCallback(
    (next: string | null) => {
      if (owned.current) URL.revokeObjectURL(owned.current);
      owned.current = next;
      setLocalState({ ownerKey, url: next });
    },
    [ownerKey]
  );

  const attach = useCallback(
    (file?: File) => {
      if (!file) return;
      const problem = describeUserSignatureFileProblem(file, kind);
      if (problem) {
        setErrorState({ ownerKey, message: problem });
        return;
      }
      replace(URL.createObjectURL(file));
      setInclude(true);
      setErrorState({ ownerKey, message: '' });
    },
    [kind, ownerKey, replace, setInclude]
  );

  const useSaved = useCallback(() => {
    replace(null);
    setInclude(true);
    setErrorState({ ownerKey, message: '' });
  }, [ownerKey, replace, setInclude]);

  const retry = useCallback(() => {
    setErrorState({ ownerKey, message: '' });
    setReloadToken(prev => prev + 1);
  }, [ownerKey]);

  return {
    kind,
    saved,
    localUrl,
    include,
    setInclude,
    error,
    attach,
    url: include ? (localUrl ?? saved.url) : null,
    busy: include && !localUrl && saved.status === 'loading',
    failed: include && !localUrl && saved.status === 'error',
    useSaved,
    retry,
  };
};

/**
 * Unified, session-safe document signing hook for both handwritten signature and professional
 * stamp across Lab, Imaging, Clinical Library forms and MEDIF.
 */
export const useDocumentSignatureSelection = (
  uid: string | null,
  options?: DocumentSignatureSelectionOptions
): DocumentSignatureSelection => {
  const defaultInclude = options?.defaultInclude ?? true;
  const scopeKey = options?.scopeKey ?? '';
  const signature = useAssetSlot(uid, 'signature', defaultInclude, scopeKey);
  const stamp = useAssetSlot(uid, 'stamp', defaultInclude, scopeKey);

  const resolvePdfAssets = useCallback(
    async (rectOverrides?: {
      signatureRect?: PdfBottomLeftRect;
      stampRect?: PdfBottomLeftRect;
    }): Promise<PdfSignatureAssets | undefined> => {
      if (signature.busy || signature.failed) {
        throw new Error('Revisa la firma antes de exportar.');
      }
      if (stamp.busy || stamp.failed) {
        throw new Error('Revisa el timbre antes de exportar.');
      }
      const [signaturePng, stampPng] = await Promise.all([
        signature.url ? normalizeSignatureImageToPngBytes(signature.url, 'la firma') : undefined,
        stamp.url ? normalizeSignatureImageToPngBytes(stamp.url, 'el timbre') : undefined,
      ]);
      if (!signaturePng && !stampPng) return undefined;
      return {
        signaturePng,
        stampPng,
        signatureRect: signaturePng ? rectOverrides?.signatureRect : undefined,
        stampRect: stampPng ? rectOverrides?.stampRect : undefined,
      };
    },
    [signature.busy, signature.failed, signature.url, stamp.busy, stamp.failed, stamp.url]
  );

  const busy = signature.busy || stamp.busy;
  const failed = signature.failed || stamp.failed;

  return {
    uid,
    signature,
    stamp,
    hasAnyAsset: Boolean(signature.url || stamp.url),
    hasLocalOverride: Boolean(signature.localUrl || stamp.localUrl),
    busy,
    failed,
    contextKey: JSON.stringify([
      signature.url,
      signature.include,
      signature.busy,
      signature.failed,
      stamp.url,
      stamp.include,
      stamp.busy,
      stamp.failed,
    ]),
    resolvePdfAssets,
  };
};
