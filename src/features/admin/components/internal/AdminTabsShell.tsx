import React, { useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import clsx from 'clsx';

export interface AdminTab {
  id: string;
  label: string;
  icon: LucideIcon;
  content: React.ReactNode;
}

interface AdminTabsShellProps {
  title: string;
  icon: LucideIcon;
  /** The first tab opens selected unless `initialTabId` specifies another valid tab. */
  tabs: readonly AdminTab[];
  initialTabId?: string;
  contentClassName?: string;
}

/**
 * Compact sub-navigation frame shared by multi-section admin views inside AdminWorkspaceLayout.
 * Renders a calm inline bar with title + teal-tinted active pills and mounts only the active tab.
 */
export const AdminTabsShell: React.FC<AdminTabsShellProps> = ({
  title,
  icon: TitleIcon,
  tabs,
  initialTabId,
  contentClassName,
}) => {
  const defaultTabId =
    initialTabId && tabs.some(tab => tab.id === initialTabId) ? initialTabId : tabs[0]?.id;
  const [selection, setSelection] = useState<{
    seed: string | undefined;
    activeId: string | undefined;
  }>(() => ({ seed: initialTabId, activeId: defaultTabId }));
  if (selection.seed !== initialTabId) {
    setSelection({ seed: initialTabId, activeId: defaultTabId });
  }
  const activeTabId = selection.activeId;
  const activeTab = tabs.find(tab => tab.id === activeTabId) ?? tabs[0];
  const showTabStrip = tabs.length > 1;

  return (
    <div className="font-sans pb-12">
      <div className="mb-4 rounded-xl border border-slate-200/80 bg-white px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div
            className={clsx(
              'flex items-center gap-2',
              showTabStrip && 'border-r border-slate-200 pr-3'
            )}
          >
            <TitleIcon size={15} className="text-slate-500" aria-hidden="true" />
            <h1 className="text-sm font-semibold text-slate-900">{title}</h1>
          </div>

          {showTabStrip && (
            <div className="flex flex-wrap gap-1" role="group" aria-label={`Secciones de ${title}`}>
              {tabs.map(tab => {
                const Icon = tab.icon;
                const isActive = tab.id === activeTab?.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setSelection({ seed: initialTabId, activeId: tab.id })}
                    className={clsx(
                      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
                      isActive
                        ? 'bg-teal-50 font-semibold text-teal-800'
                        : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    )}
                  >
                    <Icon
                      size={13}
                      aria-hidden="true"
                      className={isActive ? 'text-teal-700' : 'text-slate-400'}
                    />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className={contentClassName}>
        {/* Keyed by tab so switching tabs mounts the new content fresh. */}
        {activeTab && <React.Fragment key={activeTab.id}>{activeTab.content}</React.Fragment>}
      </div>
    </div>
  );
};
