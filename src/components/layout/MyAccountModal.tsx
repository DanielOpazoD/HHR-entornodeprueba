import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { UserRound } from 'lucide-react';
import clsx from 'clsx';
import { BaseModal } from '@/components/shared/BaseModal';
import { useNursingPasswordChange } from '@/hooks/useNursingPasswordChange';
import { NursingPasswordPanel } from './NursingPasswordPanel';
import { UserAvatarPanel, type UserAvatarActions } from './UserAvatarPanel';
import UserSignaturePanel from './UserSignaturePanel';

export type MyAccountTab = 'profile' | 'signature' | 'password';

const TAB_LABELS: Record<MyAccountTab, string> = {
  profile: 'Perfil y foto',
  signature: 'Firma y timbre',
  password: 'Clave',
};

export interface MyAccountModalProps {
  userLabel: string;
  avatarUrl?: string | null;
  /** Present when this person may change their photo. */
  avatarActions?: UserAvatarActions;
  /** The signed-in person's own uid; with it they manage their signature and stamp. */
  signatureUid?: string;
  /** Private nursing accounts change their own password here. */
  isIndividualAccount?: boolean;
  initialTab?: MyAccountTab;
  onClose: () => void;
}

/**
 * One place for the person's own account: photo, signature and stamp, password. A section is
 * mounted the first time it is shown and then only hidden, so switching sections never drops a
 * selected image, a signature upload or a typed password, and an unvisited section reads nothing.
 */
export default function MyAccountModal({
  userLabel,
  avatarUrl,
  avatarActions,
  signatureUid,
  isIndividualAccount = false,
  initialTab,
  onClose,
}: MyAccountModalProps) {
  const id = useId();
  const tabs: MyAccountTab[] = [];
  if (avatarActions) tabs.push('profile');
  if (signatureUid) tabs.push('signature');
  if (isIndividualAccount) tabs.push('password');

  const [selected, setSelected] = useState<MyAccountTab | undefined>(() =>
    initialTab && tabs.includes(initialTab) ? initialTab : tabs[0]
  );
  const active = selected && tabs.includes(selected) ? selected : tabs[0];
  const [visited, setVisited] = useState<ReadonlySet<MyAccountTab>>(
    () => new Set(active ? [active] : [])
  );

  const passwordForm = useNursingPasswordChange();
  const passwordBusyRef = useRef(passwordForm.busy);
  const activeTabRef = useRef(active);
  const onCloseRef = useRef(onClose);

  useLayoutEffect(() => {
    passwordBusyRef.current = passwordForm.busy;
    activeTabRef.current = active;
    onCloseRef.current = onClose;
  }, [passwordForm.busy, active, onClose]);

  // A password change in flight finishes here; closing would hide its outcome.
  // Reading from refs ensures stale closures from in-flight async saves always see the latest state.
  const requestClose = useCallback(() => {
    if (!passwordBusyRef.current) onCloseRef.current();
  }, []);

  const requestProfileClose = useCallback(() => {
    if (!passwordBusyRef.current && activeTabRef.current === 'profile') {
      onCloseRef.current();
    }
  }, []);

  if (!active) return null;

  const select = (tab: MyAccountTab) => {
    setSelected(tab);
    setVisited(prev => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  };
  const tabId = (tab: MyAccountTab) => `${id}-tab-${tab}`;
  const panelId = (tab: MyAccountTab) => `${id}-panel-${tab}`;
  const showTabs = tabs.length > 1;

  const renderPanel = (tab: MyAccountTab) => {
    switch (tab) {
      case 'profile':
        return avatarActions ? (
          <UserAvatarPanel
            {...avatarActions}
            userLabel={userLabel}
            avatarUrl={avatarUrl}
            onClose={requestProfileClose}
          />
        ) : null;
      case 'signature':
        return signatureUid ? (
          <UserSignaturePanel uid={signatureUid} onClose={requestClose} />
        ) : null;
      case 'password':
        return <NursingPasswordPanel form={passwordForm} onClose={requestClose} />;
    }
  };

  return (
    <BaseModal
      isOpen={true}
      onClose={requestClose}
      title="Mi cuenta"
      icon={<UserRound size={18} />}
      size="lg"
      closeOnBackdrop={false}
      dataTestId="my-account-modal"
    >
      {showTabs && (
        <div
          role="tablist"
          aria-label="Secciones de mi cuenta"
          className="flex flex-wrap gap-1 border-b border-slate-100 pb-2"
        >
          {tabs.map((tab, index) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={tabId(tab)}
              aria-controls={panelId(tab)}
              aria-selected={active === tab}
              tabIndex={active === tab ? 0 : -1}
              onClick={() => select(tab)}
              onKeyDown={event => {
                const step =
                  event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : undefined;
                const target =
                  event.key === 'Home'
                    ? tabs[0]
                    : event.key === 'End'
                      ? tabs[tabs.length - 1]
                      : step !== undefined
                        ? tabs[(index + step + tabs.length) % tabs.length]
                        : undefined;
                if (!target) return;
                event.preventDefault();
                select(target);
                document.getElementById(tabId(target))?.focus();
              }}
              className={clsx(
                'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors',
                active === tab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              )}
            >
              {TAB_LABELS[tab]}
            </button>
          ))}
        </div>
      )}
      {tabs.map(tab =>
        visited.has(tab) || tab === active ? (
          <div
            key={tab}
            id={panelId(tab)}
            role={showTabs ? 'tabpanel' : undefined}
            aria-labelledby={showTabs ? tabId(tab) : undefined}
            hidden={tab !== active}
          >
            {renderPanel(tab)}
          </div>
        ) : null
      )}
    </BaseModal>
  );
}
