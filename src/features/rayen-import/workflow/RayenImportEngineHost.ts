import type React from 'react';
import { useEffect } from 'react';
import type { RayenImportPolicy } from '../settings/rayenImportSettings';
import type { RayenImportPolicyStatus } from '../hooks/useRayenImportMode';
import { useRayenImportEngine, type RayenImportEngineValue } from '../hooks/useRayenImportEngine';

interface RayenImportEngineHostProps {
  selectedDate?: string;
  policy: RayenImportPolicy;
  policyStatus: RayenImportPolicyStatus;
  onEngineReady: (value: RayenImportEngineValue) => void;
}

/**
 * Headless lazy host for the full Rayen sync/capture/diff/clinicalFill engine.
 * Mounted on demand on the first interactive sync/staffing/retry trigger so Census
 * mount avoids downloading and evaluating the heavy Rayen runtime (~165+ KB).
 */
export const RayenImportEngineHost: React.FC<RayenImportEngineHostProps> = ({
  selectedDate,
  policy,
  policyStatus,
  onEngineReady,
}) => {
  const value = useRayenImportEngine({ selectedDate, policy, policyStatus });
  useEffect(() => {
    onEngineReady(value);
  }, [onEngineReady, value]);
  return null;
};
