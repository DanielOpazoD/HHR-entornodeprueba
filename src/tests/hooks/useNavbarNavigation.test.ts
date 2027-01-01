// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { createAuthRenderHook, createTestAuthValue } from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';

// Mock dependencies
const authState = vi.hoisted(() => ({ role: 'admin' as UserRole }));

vi.unmock('@/context/AuthContext');
const renderHook = createAuthRenderHook(() => createTestAuthValue(authState));

vi.mock('@/shared/access/operationalAccessPolicy', () => ({
  canUseAdminMaintenanceActions: (role: string) => role === 'admin',
  canAccessAppModuleRoute: ({
    role,
    module,
    visibleModules,
  }: {
    role: string;
    module: string;
    visibleModules?: string[];
  }) => role === 'admin' || Boolean(visibleModules?.includes(module)),
}));

vi.mock('@/constants/navigationConfig', () => ({
  NAVIGATION_CONFIG: [
    { id: 'handoff', module: 'NURSING_HANDOFF', isUtility: false, isSystem: false },
    { id: 'census', module: 'CENSUS', isUtility: true, isSystem: false },
    { id: 'admin', module: 'DATA', isUtility: false, isSystem: true, adminOnly: true },
    { id: 'viewer', module: 'AUDIT', excludeFromRoles: ['viewer'] },
    { id: 'history', module: 'DATA_MAINTENANCE', requiredModule: 'DATA_MAINTENANCE' },
  ],
  ModuleType: {},
}));

import { useNavbarNavigation, useSystemItems } from '@/hooks/useNavbarNavigation';

describe('useNavbarNavigation', () => {
  const visible = ['NURSING_HANDOFF', 'CENSUS', 'DATA'] as const;
  const navigation = () =>
    renderHook(() => ({
      ...useNavbarNavigation('CENSUS', visible, 'REGISTER'),
      systemItems: useSystemItems(visible),
    })).result.current;

  it('partitions items and identifies the active utility', () => {
    const { clinicalTabs, utilityItems, systemItems, isUtilityActive } = navigation();
    expect(clinicalTabs.map(item => item.id)).toEqual(['handoff', 'viewer']);
    expect(utilityItems.map(item => item.id)).toEqual(['census']);
    expect(systemItems.map(item => item.id)).toEqual(['admin']);
    expect(isUtilityActive).toBe(true);
  });

  it('applies admin, role and route restrictions in both menus', () => {
    authState.role = 'viewer';
    try {
      const { clinicalTabs, systemItems } = navigation();
      expect(systemItems).toEqual([]);
      expect(clinicalTabs.map(item => item.id)).toEqual(['handoff']);
    } finally {
      authState.role = 'admin';
    }
  });

  it('only includes history with the required module', () => {
    const { result, rerender } = renderHook(
      (includeHistory: boolean) =>
        useNavbarNavigation(
          'NURSING_HANDOFF',
          includeHistory ? [...visible, 'DATA_MAINTENANCE'] : visible,
          'REGISTER'
        ),
      { initialProps: false }
    );
    expect(result.current.clinicalTabs.map(item => item.id)).not.toContain('history');
    rerender(true);
    expect(result.current.clinicalTabs.map(item => item.id)).toContain('history');
    expect(result.current.isUtilityActive).toBe(false);
  });
});
