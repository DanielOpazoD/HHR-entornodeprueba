import React from 'react';
import clsx from 'clsx';
import type { CensusMovementTableHeader } from '@/features/census/controllers/censusMovementTableHeaders';

interface CensusMovementSectionLayoutProps {
  title: string;
  emptyMessage: string;
  icon: React.ReactNode;
  iconClassName: string;
  itemCount: number;
  headers: readonly CensusMovementTableHeader[];
  children: React.ReactNode;
  subtitle?: string;
  rootClassName?: string;
  tableClassName?: string;
  bodyClassName?: string;
}

export const CensusMovementSectionLayout: React.FC<CensusMovementSectionLayoutProps> = ({
  title,
  emptyMessage,
  icon,
  iconClassName,
  itemCount,
  headers,
  children,
  subtitle,
  rootClassName,
  tableClassName,
  bodyClassName,
}) => (
  <div
    className={clsx(
      'census-movement-section mt-3 overflow-hidden rounded-[10px] border border-[#dbe3ed] bg-white shadow-[var(--hhr-surface-shadow)] animate-fade-in print:overflow-visible print:shadow-none',
      rootClassName
    )}
  >
    <div
      className={clsx(
        'census-movement-heading flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 transition-colors',
        itemCount > 0
          ? 'min-h-9 border-b border-slate-200/90 bg-slate-50/90 py-1.5'
          : 'min-h-8 bg-white/90 py-1'
      )}
    >
      <div className="flex items-center gap-2">
        <div className={clsx('rounded-md p-1', iconClassName)}>{icon}</div>
        <div className="flex flex-wrap items-center gap-x-1.5">
          <h2 className="text-[13px] font-semibold text-slate-800 leading-tight">{title}</h2>
          <span
            className={clsx(
              'inline-flex items-center justify-center rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums leading-tight',
              itemCount > 0 ? 'bg-slate-200/75 text-slate-700' : 'bg-slate-100 text-slate-400'
            )}
            aria-label={`${itemCount} ${itemCount === 1 ? 'registro' : 'registros'} en esta sección`}
            title="Cantidad de registros mostrados"
          >
            {itemCount}
          </span>
          {subtitle ? (
            <span className="text-[11px] text-slate-500 font-medium">{subtitle}</span>
          ) : null}
        </div>
      </div>
      {itemCount === 0 && <p className="text-[11px] text-slate-400">{emptyMessage}</p>}
    </div>

    <div>
      {itemCount > 0 && (
        <div
          className="census-movement-table-scroll overflow-x-auto"
          tabIndex={0}
          role="region"
          aria-label={title}
        >
          <table
            className={clsx(
              'w-full text-left text-xs [&_td]:px-2.5 [&_td]:align-middle [&_td]:break-words',
              tableClassName
            )}
          >
            <thead className="hhr-table-head border-b text-[11px] font-medium">
              <tr>
                {headers.map(header => (
                  <th
                    key={header.label}
                    scope="col"
                    className={clsx('px-2.5 py-1.5', header.className)}
                  >
                    {header.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className={bodyClassName}>{children}</tbody>
          </table>
        </div>
      )}
    </div>
  </div>
);
