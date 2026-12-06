import { useCallback } from 'react';
import type { Bookmark } from '@/features/bookmarks/types/bookmarks';
import { deleteBookmark, reorderBookmarks } from '@/features/bookmarks/services/bookmarkService';

export const useBookmarkManagerActions = () => {
  const saveBookmarkOrder = useCallback(async (bookmarks: Bookmark[]) => {
    await reorderBookmarks(bookmarks);
  }, []);

  const removeBookmark = useCallback(async (id: string) => {
    await deleteBookmark(id);
  }, []);

  return {
    saveBookmarkOrder,
    removeBookmark,
  };
};
