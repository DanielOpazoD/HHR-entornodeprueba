import type { UserRole } from './authRoleTypes';

export type ReminderType = 'info' | 'warning' | 'urgent';
export type ReminderShift = 'day' | 'night';

/** Pestaña adicional de un aviso avanzado. El contenido principal del aviso es la primera pestaña. */
export interface ReminderTab {
  id: string;
  title: string;
  message: string;
  imageUrl?: string;
  imagePath?: string;
}

export interface Reminder {
  id: string;
  title: string;
  message: string;
  imageUrl?: string;
  imagePath?: string;
  /** Etiqueta de la pestaña del contenido principal; sin valor se muestra "General". */
  mainTabLabel?: string;
  /** Pestañas adicionales, en orden. Ausente en los avisos simples. */
  tabs?: ReminderTab[];
  type: ReminderType;
  targetRoles: UserRole[];
  targetShifts: ReminderShift[];
  startDate: string;
  /** Fecha de término `YYYY-MM-DD`; `9999-12-31` marca vigencia indefinida. */
  endDate: string;
  priority: number;
  isActive: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface ReminderReadReceipt {
  userId: string;
  userName: string;
  readAt: string;
  shift: ReminderShift;
  dateKey?: string;
}

export interface ReminderVisibilityContext {
  role?: UserRole;
  shift: ReminderShift;
  currentDate: string;
  readReminderIds?: string[];
}
