import { useEffect, useRef, useState } from 'react';
import {
  saveBookmarkPreferences,
  subscribeToBookmarkPreferences,
  type BookmarkBarPreferences,
} from '@/features/bookmarks/services/bookmarkService';
export type BookmarkBarAlignment = BookmarkBarPreferences['alignment'];

export const useBookmarkBarPreferences = () => {
  const [{ alignment, customOffset }, setPreferences] = useState<BookmarkBarPreferences>({
    alignment: 'left',
    customOffset: 50,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const unsubscribe = subscribeToBookmarkPreferences(prefs =>
      setPreferences({
        alignment: prefs.alignment,
        customOffset: clampBookmarkBarOffset(prefs.customOffset),
      })
    );
    return () => {
      unsubscribe();
      clearTimeout(timer.current);
    };
  }, []);
  const change = (next: BookmarkBarPreferences) => {
    if (next.alignment === alignment && next.customOffset === customOffset) return;
    setPreferences(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void saveBookmarkPreferences(next), 500);
  };
  return {
    alignment,
    customOffset,
    alignmentClass: resolveBookmarkBarAlignmentClass(alignment),
    customPaddingStyle:
      alignment === 'custom' ? { paddingLeft: String(customOffset) + '%' } : undefined,
    setAlignmentPreference: (next: BookmarkBarAlignment) =>
      change({ alignment: next, customOffset }),
    setCustomOffsetPreference: (offset: number) =>
      change({ alignment, customOffset: clampBookmarkBarOffset(offset) }),
  };
};

export const resolveBookmarkBarAlignmentClass = (alignment: BookmarkBarAlignment): string => {
  switch (alignment) {
    case 'left':
      return 'justify-start';
    case 'center':
      return 'justify-center';
    case 'right':
      return 'justify-end';
    case 'custom':
      return '';
    default:
      return 'justify-start';
  }
};

export const clampBookmarkBarOffset = (offset: number): number => {
  if (Number.isNaN(offset)) return 0;
  return Math.max(0, Math.min(80, offset));
};
