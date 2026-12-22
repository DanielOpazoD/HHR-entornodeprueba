import { expect, it, vi } from 'vitest';
import { patientMovementBrowserRuntime } from '@/features/census/controllers/patientMovementRuntimeController';

const warn = vi.hoisted(() => vi.fn());
vi.mock('@/services/utils/loggerScope', () => ({ createScopedLogger: () => ({ warn }) }));

it('registra el aviso de movimiento sin abrir una alerta del navegador', () => {
  patientMovementBrowserRuntime.alert('Aviso de prueba');
  expect(warn).toHaveBeenCalledExactlyOnceWith('Aviso de prueba');
});
