import { createContext, useContext, type ReactNode } from 'react';
import {
  defaultDailyRecordRepositoryPort,
  type DailyRecordRepositoryPort,
} from '@/application/ports/dailyRecordPort';

export interface IRepositoryContainer {
  dailyRecord: DailyRecordRepositoryPort;
}

const defaultRepositoryImplementations: IRepositoryContainer = {
  dailyRecord: defaultDailyRecordRepositoryPort,
};

export const createRepositoryContainer = (
  overrides: Partial<IRepositoryContainer> = {}
): IRepositoryContainer => ({
  ...defaultRepositoryImplementations,
  ...overrides,
});

const RepositoryContext = createContext<IRepositoryContainer | undefined>(undefined);

export const useRepositories = (): IRepositoryContainer => {
  const context = useContext(RepositoryContext);
  if (!context) {
    throw new Error('useRepositories must be used within a RepositoryProvider');
  }
  return context;
};

/** Optional variant for read-only detail dialogs that also mount in isolated unit tests. */
export const useOptionalRepositories = (): IRepositoryContainer | undefined =>
  useContext(RepositoryContext);

export const RepositoryProvider = RepositoryContext.Provider;

export const DefaultRepositoryProvider = ({ children }: { children: ReactNode }) => (
  <RepositoryProvider value={defaultRepositoryImplementations}>{children}</RepositoryProvider>
);
