import type { CesareanLabor, DeliveryRoute, PatientData } from '@/types/domain/patient';

/**
 * Shared types for patient input cell components
 */

import type { ChangeEvent } from 'react';

import type {
  PatientDeviceCallbacks,
  PatientRowPatientField,
  PatientRowPatientPatch,
} from '@/features/census/components/patient-row/patientRowContracts';
import type { DeviceDetails, DeviceInstance } from '@/types/domain/devices';

/**
 * Common props shared by all input cell components
 */
export interface BaseCellProps {
  /** Patient data object */
  data: PatientData;
  /** Whether this is a sub-row (clinical crib) */
  isSubRow?: boolean;
  /** Whether the row is empty (no patient) */
  isEmpty?: boolean;
  /** Whether the field is read-only */
  readOnly?: boolean;
  /** User-facing reason shown when a field is temporarily locked */
  readOnlyReason?: string;
}

/**
 * Handler for text field changes - adapts debounced value to event-based API
 */
export type PatientRowSaveResult = boolean | void | Promise<boolean | void>;

export type DebouncedTextHandler = (field: PatientRowPatientField) => (value: string) => void;

/**
 * Handler for native event-based changes (selects, etc.)
 */
export type EventTextHandler = (
  field: PatientRowPatientField
) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => void;

/**
 * Handler for checkbox changes
 */
export type CheckHandler = (
  field: PatientRowPatientField
) => (e: ChangeEvent<HTMLInputElement>) => void;

/**
 * Props for device-related components
 */
export type DeviceHandlers = PatientDeviceCallbacks;

export interface PatientInputChangeHandlers {
  text: EventTextHandler;
  textValue: DebouncedTextHandler;
  check: CheckHandler;
  devices: (newDevices: string[]) => void;
  deviceDetails: (details: DeviceDetails) => void;
  deviceHistory: (history: DeviceInstance[]) => void;
  toggleDocType?: () => void;
  deliveryRoute?: (
    route: DeliveryRoute | undefined,
    date: string | undefined,
    cesareanLabor: CesareanLabor | undefined
  ) => void;
  multiple?: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

export interface MainPatientInputChangeHandlers extends Omit<
  PatientInputChangeHandlers,
  'toggleDocType' | 'deliveryRoute' | 'multiple'
> {
  toggleDocType: () => void;
  deliveryRoute: (
    route: DeliveryRoute | undefined,
    date: string | undefined,
    cesareanLabor: CesareanLabor | undefined
  ) => void;
  multiple: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

export interface ClinicalCribInputChangeHandlers extends Omit<
  PatientInputChangeHandlers,
  'toggleDocType' | 'deliveryRoute'
> {
  multiple: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

export interface PatientInputSectionSharedProps {
  readonly data: PatientData;
  readonly currentDateString: string;
  readonly isNewAdmission?: boolean;
  readonly isSubRow: boolean;
  readonly isEmpty: boolean;
  readonly isLocked: boolean;
  readonly clinicalEditingDisabled?: boolean;
}

export interface PatientInputIdentitySectionBindings {
  readonly shared: PatientInputSectionSharedProps;
  readonly hasRutError: boolean;
  readonly handleDebouncedText: DebouncedTextHandler;
  readonly onDemo: () => void;
  readonly onChange: PatientInputChangeHandlers;
}

export interface PatientInputClinicalSectionBindings {
  readonly shared: PatientInputSectionSharedProps;
  readonly handleDebouncedText: DebouncedTextHandler;
  readonly onChange: PatientInputChangeHandlers;
}

export interface PatientInputFlowSectionBindings {
  readonly shared: PatientInputSectionSharedProps;
  readonly handleDebouncedText: DebouncedTextHandler;
  readonly onChange: PatientInputChangeHandlers;
}

export interface PatientInputFlagsSectionBindings {
  readonly shared: PatientInputSectionSharedProps;
  readonly onChange: PatientInputChangeHandlers;
}
