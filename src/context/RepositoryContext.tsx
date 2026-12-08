import { createContext, useContext } from 'react';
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

const RepositoryContext = createContext<IRepositoryContainer>(defaultRepositoryImplementations);

export const useRepositories = (): IRepositoryContainer => useContext(RepositoryContext);

export const RepositoryProvider = RepositoryContext.Provider;
