import React from 'react';
import { BellRing } from 'lucide-react';
import clsx from 'clsx';
import { useReminderCenter } from '@/context/reminderCenterContextContract';

export const ReminderBadge: React.FC = () => {
  const { unreadCount, hasUrgentUnread, loading, isAvailable, openCenter } = useReminderCenter();
  const visibleCount = loading ? '...' : unreadCount > 99 ? '99+' : unreadCount;
  const showCountPill = loading || unreadCount > 0;

  return (
    <button
      type="button"
      onClick={openCenter}
      aria-busy={loading}
      data-reminder-center-available={isAvailable ? 'true' : 'false'}
      className={clsx(
        'relative flex h-8 w-[58px] items-center justify-center gap-1.5 rounded-full border px-0 py-0 text-xs font-black transition-colors',
        hasUrgentUnread
          ? 'border-rose-300/80 bg-rose-500/25 text-rose-50 hover:bg-rose-500/35'
          : unreadCount > 0
            ? 'border-white/20 bg-white/10 text-white/90 hover:bg-white/20'
            : 'border-white/10 bg-white/[0.06] text-white/75 hover:bg-white/15 hover:text-white'
      )}
      aria-label={`Abrir avisos, ${visibleCount} sin leer`}
    >
      <BellRing size={14} aria-hidden="true" />
      <span
        data-testid="reminder-badge-count"
        className={clsx(
          'w-5 rounded-full px-0 py-0.5 text-center text-[10px] leading-none',
          showCountPill
            ? hasUrgentUnread
              ? 'bg-rose-500 text-white'
              : unreadCount > 0
                ? 'bg-white text-slate-900'
                : 'bg-white/10 text-white/75'
            : 'sr-only'
        )}
      >
        {visibleCount}
      </span>
    </button>
  );
};
