import type { UserRole } from '@/types/authRoleTypes';

export interface AppRouterShellState {
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  role: UserRole;
  onOpenCensusDate?: (date: string) => void;
}
