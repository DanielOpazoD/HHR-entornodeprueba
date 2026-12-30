import type { Specialty } from '@/types/domain/patientClassification';

export interface PatientTraceability {
  clinicalEpisodeId?: string;
  name: string;
  rut: string;
  documentType?: 'RUT' | 'Pasaporte' | string;
  diagnosis?: string;
  date: string;
  bedName?: string;
  admissionDate?: string;
  dischargeDate?: string;
  movementKind?: 'discharge' | 'transfer' | 'cma';
  movementId?: string;
  originalSpecialty?: string;
  reportingSpecialty?: string;
  reportingSpecialtySource?: 'original' | 'grouped' | 'manual';
  interventionType?: string;
  eventTime?: string;
}

export interface SpecialtyStats {
  specialty: Specialty | string;
  pacientesActuales: number;
  egresos: number;
  fallecidos: number;
  traslados: number;
  aerocardal: number;
  fach: number;
  diasOcupados: number;
  contribucionRelativa: number;
  tasaMortalidad: number;
  promedioDiasEstada: number;
  promedioDiasEstadaMinima?: number;
  promedioDiasEstadaMaxima?: number;
  diasOcupadosList?: PatientTraceability[];
  egresosList?: PatientTraceability[];
  trasladosList?: PatientTraceability[];
  aerocardalList?: PatientTraceability[];
  fachList?: PatientTraceability[];
  fallecidosList?: PatientTraceability[];
}

export type MinsalMovementKind = 'discharge' | 'transfer' | 'cma';

export type SpecialtyGroupingMode = 'detailed' | 'group-other';

export interface SpecialtyReclassification {
  date?: string;
  movementKind: MinsalMovementKind;
  movementId: string;
  specialty: Specialty | string;
  updatedAt?: string;
  updatedBy?: string;
  reason?: string;
}

export interface MinsalCalculationOptions {
  specialtyGroupingMode?: SpecialtyGroupingMode;
  specialtyReclassifications?: SpecialtyReclassification[];
  hospitalCapacity?: number;
}

export interface CmaSpecialtyStats {
  specialty: Specialty | string;
  total: number;
  cirugiaMayorAmbulatoria: number;
  procedimientoMedicoAmbulatorio: number;
  pacientesList?: PatientTraceability[];
}

export interface CmaStatistics {
  total: number;
  cirugiaMayorAmbulatoria: number;
  procedimientoMedicoAmbulatorio: number;
  porEspecialidad: CmaSpecialtyStats[];
  pacientesList?: PatientTraceability[];
}

export interface MinsalStatistics {
  periodStart: string;
  periodEnd: string;
  totalDays: number;
  calendarDays?: number;
  diasCamaDisponibles: number;
  diasCamaOcupados: number;
  tasaOcupacion: number;
  promedioDiasEstada: number;
  promedioDiasEstadaMinima?: number;
  promedioDiasEstadaMaxima?: number;
  egresosTotal: number;
  egresosVivos: number;
  egresosFallecidos: number;
  egresosTraslados: number;
  mortalidadHospitalaria: number;
  indiceRotacion: number;
  pacientesActuales: number;
  camasOcupadas: number;
  camasBloqueadas: number;
  camasDisponibles: number;
  camasLibres: number;
  tasaOcupacionActual: number;
  porEspecialidad: SpecialtyStats[];
  cma?: CmaStatistics;
}

export interface DailyStatsSnapshot {
  date: string;
  ocupadas: number;
  disponibles: number;
  bloqueadas: number;
  egresos: number;
  fallecidos: number;
  tasaOcupacion: number;
  /** False when the date carries corrected exits without an underlying daily census record. */
  hasCensusRecord?: boolean;
}
