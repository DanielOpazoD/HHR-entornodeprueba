import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, ChevronRight, MoreVertical } from 'lucide-react';
import type { CensusMovementActionDescriptor } from '@/features/census/types/censusMovementActionTypes';
import type { CensusMovementRowBaseViewModel } from '@/features/census/types/censusMovementRowViewModelTypes';
import { formatCensusPatientName } from '@/features/census/domain/patientNameDisplayUtils';
import {
  MOVEMENT_ACTION_BUTTON_CLASS,
  renderCensusMovementActionIcon,
} from './censusMovementActionPresentation';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export type CensusMovementMenuContext = Pick<
  CensusMovementRowBaseViewModel,
  'bedName' | 'patientName'
>;

interface CensusMovementActionViewModel extends CensusMovementActionDescriptor {
  key: string;
}

interface CensusMovementActionsMenuProps {
  actions: CensusMovementActionDescriptor[];
  context: CensusMovementMenuContext;
}

const isFinalAction = ({ kind }: CensusMovementActionViewModel) =>
  kind === 'undo' || kind === 'delete';

const isSecondaryAction = ({ kind }: CensusMovementActionViewModel) =>
  kind === 'convert' || kind === 'invalid';

const actionTextClassName = (kind: CensusMovementActionViewModel['kind']): string => {
  if (kind === 'delete' || kind === 'invalid') return 'text-red-600 hover:bg-red-50';
  return 'text-slate-700 hover:bg-slate-50';
};

const VIEWPORT_PADDING = 8;
const MENU_GAP = 4;

export const resolveMenuPosition = (
  anchorRect: DOMRect,
  menuRect: DOMRect,
  viewportSize: { width: number; height: number }
): React.CSSProperties => {
  const width = menuRect.width || 0;
  const height = menuRect.height || 0;

  const spaceBelow = viewportSize.height - anchorRect.bottom - MENU_GAP;
  const openBelowTop = anchorRect.bottom + MENU_GAP;
  const openAboveTop = anchorRect.top - height - MENU_GAP;

  const preferredTop = height > 0 && height > spaceBelow ? openAboveTop : openBelowTop;
  const minTop = VIEWPORT_PADDING;
  const maxTop = viewportSize.height - height - VIEWPORT_PADDING;

  return {
    position: 'fixed',
    top: `${Math.max(minTop, Math.min(preferredTop, maxTop))}px`,
    right: `${Math.max(
      VIEWPORT_PADDING,
      Math.min(
        viewportSize.width - anchorRect.right - MENU_GAP,
        viewportSize.width - width - VIEWPORT_PADDING
      )
    )}px`,
    left: width > viewportSize.width - VIEWPORT_PADDING * 2 ? `${VIEWPORT_PADDING}px` : undefined,
  };
};

export const CensusMovementActionsMenu: React.FC<CensusMovementActionsMenuProps> = ({
  actions,
  context,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [menuPosition, setMenuPosition] = useState<React.CSSProperties | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const patientName = formatCensusPatientName(context.patientName) || '—';
  const bedName = context.bedName || '—';
  const keyedActions = useMemo<CensusMovementActionViewModel[]>(
    () => actions.map((action, index) => ({ ...action, key: `${action.kind}-${index}` })),
    [actions]
  );

  const primaryActions = keyedActions.filter(
    action => !isFinalAction(action) && !isSecondaryAction(action)
  );
  const secondaryActions = keyedActions.filter(isSecondaryAction);
  const finalActions = keyedActions.filter(isFinalAction);
  const foldSecondary = secondaryActions.length >= 2;
  const visiblePrimaryActions = foldSecondary
    ? primaryActions
    : [...primaryActions, ...secondaryActions];
  const hasTopGroup = visiblePrimaryActions.length > 0 || foldSecondary;

  const closeMenu = useCallback(() => {
    setIsOpen(false);
    setShowMore(false);
  }, []);

  const updateMenuPosition = useCallback(() => {
    const trigger = rootRef.current;
    if (!trigger) return;

    const rect = trigger.getBoundingClientRect();
    const menuRect = menuRef.current?.getBoundingClientRect() ?? new DOMRect();
    setMenuPosition(
      resolveMenuPosition(rect, menuRect, {
        width: window.innerWidth,
        height: window.innerHeight,
      })
    );
  }, []);

  const setMenuNode = useCallback(
    (node: HTMLDivElement | null) => {
      menuRef.current = node;
      if (node) {
        updateMenuPosition();
      }
    },
    [updateMenuPosition]
  );

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        closeMenu();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeMenu();
      }
    };
    const handleReposition = () => updateMenuPosition();

    updateMenuPosition();
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isOpen, closeMenu, updateMenuPosition]);

  useEffect(() => {
    if (isOpen) {
      updateMenuPosition();
    }
  }, [isOpen, showMore, updateMenuPosition]);

  const handleActionClick = useCallback(
    (action: CensusMovementActionViewModel) => {
      closeMenu();
      action.onClick();
    },
    [closeMenu]
  );

  if (actions.length === 0) return null;

  return (
    <div ref={rootRef} className="relative inline-flex">
      <button
        type="button"
        onClick={() => {
          if (isOpen) {
            closeMenu();
          } else {
            setIsOpen(true);
          }
        }}
        className={`${MOVEMENT_ACTION_BUTTON_CLASS} w-7 border-transparent hover:border-slate-200`}
        title="Abrir menú de acciones"
        aria-label={`Acciones de ${patientName} en ${bedName}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
      >
        <MoreVertical size={14} aria-hidden="true" />
      </button>
      {isOpen &&
        menuPosition &&
        createPortal(
          <div
            ref={setMenuNode}
            role="menu"
            aria-label={`Acciones de ${patientName} en ${bedName}`}
            style={{ ...menuPosition, zIndex: LAYER_Z_INDEX.pagePopover }}
            className="w-56 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] overflow-y-auto overflow-x-hidden rounded-md border border-slate-200 bg-white py-1 shadow-md print:hidden"
          >
            <div className="flex items-center gap-1.5 border-b border-slate-100 px-2.5 py-1.5 text-[11px]">
              <span className="shrink-0 font-semibold text-slate-400">{bedName}</span>
              <span className="truncate font-semibold text-slate-700">{patientName}</span>
            </div>
            {visiblePrimaryActions.map(action => (
              <button
                key={action.key}
                type="button"
                role="menuitem"
                onClick={() => handleActionClick(action)}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium ${actionTextClassName(action.kind)}`}
              >
                {renderCensusMovementActionIcon(action.kind)}
                <span>{action.title}</span>
              </button>
            ))}
            {foldSecondary && (
              <div>
                <button
                  type="button"
                  aria-expanded={showMore}
                  onClick={() => setShowMore(value => !value)}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                >
                  {showMore ? (
                    <ChevronDown size={13} className="shrink-0 text-slate-400" aria-hidden="true" />
                  ) : (
                    <ChevronRight
                      size={13}
                      className="shrink-0 text-slate-400"
                      aria-hidden="true"
                    />
                  )}
                  <span>Más opciones</span>
                </button>
                {showMore && (
                  <div className="bg-slate-50/70 py-0.5">
                    {secondaryActions.map(action => (
                      <button
                        key={action.key}
                        type="button"
                        role="menuitem"
                        onClick={() => handleActionClick(action)}
                        className={`flex w-full items-center gap-2 py-1.5 pl-6 pr-2.5 text-left text-xs font-medium ${actionTextClassName(action.kind)}`}
                      >
                        {renderCensusMovementActionIcon(action.kind)}
                        <span>{action.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {hasTopGroup && finalActions.length > 0 && (
              <div role="separator" className="my-1 border-t border-slate-100" />
            )}
            {finalActions.map(action => (
              <button
                key={action.key}
                type="button"
                role="menuitem"
                onClick={() => handleActionClick(action)}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs font-medium ${actionTextClassName(action.kind)}`}
              >
                {renderCensusMovementActionIcon(action.kind)}
                <span>{action.title}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
};
