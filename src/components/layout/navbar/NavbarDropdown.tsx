import type { ComponentPropsWithoutRef } from 'react';
import type { LucideIcon } from 'lucide-react';
import clsx from 'clsx';

export const NavbarDropdown = ({ className, ...props }: ComponentPropsWithoutRef<'div'>) => (
  <div
    role="group"
    className={clsx(
      'absolute top-full z-50 mt-2 max-h-[calc(100dvh-80px)] max-w-[calc(100vw-24px)] overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-md',
      className
    )}
    {...props}
  />
);

interface NavbarMenuItemProps {
  icon: LucideIcon;
  label: string;
  isActive?: boolean;
  href?: string;
  onClick: () => void;
  onPrefetch?: () => void;
}

export const NavbarMenuItem = ({
  icon: Icon,
  label,
  isActive,
  href,
  onClick,
  onPrefetch,
}: NavbarMenuItemProps) => {
  const className = clsx(
    'flex min-h-9 w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700 motion-reduce:transition-none pointer-coarse:min-h-11',
    isActive ? 'bg-teal-50 text-teal-800' : 'text-slate-700 hover:bg-slate-50'
  );
  const content = (
    <>
      <Icon
        size={16}
        aria-hidden="true"
        className={clsx('shrink-0', !isActive && 'text-slate-500')}
      />
      <span>{label}</span>
    </>
  );

  return href ? (
    <a href={href} onClick={onClick} className={className}>
      {content}
    </a>
  ) : (
    <button
      type="button"
      aria-current={isActive ? 'page' : undefined}
      onClick={onClick}
      onPointerEnter={onPrefetch}
      onFocus={onPrefetch}
      className={className}
    >
      {content}
    </button>
  );
};
