import { useLayoutEffect, useRef, useState } from 'react';

export interface PreparedPdf {
  revision: string | number;
  blob: Blob;
  url: string;
}

/** One immutable file for preview, download and printing, owned even before React commits. */
export const usePreparedPdf = (revision: PreparedPdf['revision']) => {
  const [prepared, setPrepared] = useState<PreparedPdf | null>(null);
  const owned = useRef<PreparedPdf | null>(null);
  const currentPdf = prepared?.revision === revision ? prepared : null;
  if (prepared && !currentPdf) setPrepared(null);

  useLayoutEffect(
    () => () => {
      if (owned.current) URL.revokeObjectURL(owned.current.url);
      owned.current = null;
    },
    [revision]
  );

  const getPrepared = () => (owned.current?.revision === revision ? owned.current : null);
  const publish = (bytes: Uint8Array) => {
    const previous = getPrepared();
    if (previous) return previous;
    const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
    const file = { revision, blob, url: URL.createObjectURL(blob) };
    owned.current = file;
    setPrepared(file);
    return file;
  };

  return { currentPdf, getPrepared, publish };
};
