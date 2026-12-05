import type { UserRole } from '@/types/authRoleTypes';

export interface AppRouterShellState {
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  role: UserRole;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  onOpenCensusDate?: (date: string) => void;
}
