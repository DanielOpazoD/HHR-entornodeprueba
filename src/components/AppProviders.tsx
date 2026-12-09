/**
 * AppProviders
 * Centralized context providers for the application.
 * Reduces nesting complexity in App.tsx.
 */

import React, { ReactNode } from 'react';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { DeferredStaffProvider } from '@/context/DeferredStaffProvider';
import { DeferredTableConfigProvider } from '@/context/DeferredTableConfigProvider';
import { PostRemoteStartupProvider } from '@/context/PostRemoteStartupContext';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';

interface AppProvidersProps {
  children: ReactNode;
  dailyRecordHook: DailyRecordContextType;
  /** Allows secondary providers (staff catalogs, remote table config) to yield to first census paint. */
  secondaryStartupReady?: boolean;
}

/**
 * Wraps children with all necessary context providers.
 * Order matters for provider nesting.
 *
 * @example
 * ```tsx
 * <AppProviders dailyRecordHook={dailyRecordHook}>
 *   <AppContent />
 * </AppProviders>
 * ```
 */
export const AppProviders: React.FC<AppProvidersProps> = ({
  children,
  dailyRecordHook,
  secondaryStartupReady = true,
}) => {
  return (
    <PostRemoteStartupProvider ready={secondaryStartupReady}>
      <DailyRecordProvider value={dailyRecordHook}>
        <DeferredStaffProvider ready={secondaryStartupReady}>
          <DeferredTableConfigProvider ready={secondaryStartupReady}>
            {children}
          </DeferredTableConfigProvider>
        </DeferredStaffProvider>
      </DailyRecordProvider>
    </PostRemoteStartupProvider>
  );
};
