// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { activeAppearance } from '../../../functions/lib/loginAppearance/publicAppearance';
import { createPublicSettingsHandler } from '../../../functions/lib/publicSettings';
import {
  initialAppearance,
  validateAppearance,
} from '@/features/admin/loginAppearance/appearanceStore';
import { getVisibleAppModules } from '@/shared/access/operationalAccessPolicy';

const image = 'a'.repeat(32);
const setup = () => {
  const data = initialAppearance();
  data.assets = [{ id: image, name: 'Foto privada' }];
  data.periods = [
    {
      id: 'f4c616ba-2893-48f3-8154-1eab1ee6c020',
      name: 'Navidad',
      start: '2027-12-24T18:00',
      end: '2027-12-26T00:00',
      scenes: {
        day: { ...data.permanent.day, text: '¡Feliz Navidad!', image: 'dawn' },
        night: { ...data.permanent.night, image, fireworks: true },
      },
    },
  ];
  return data;
};

describe('Configuración del acceso', () => {
  it('reserva el editor a administradores', () => {
    expect(getVisibleAppModules('admin')).toContain('LOGIN_APPEARANCE');
    expect(getVisibleAppModules('nurse_hospital')).not.toContain('LOGIN_APPEARANCE');
  });

  it('activa ambos temas al inicio y recupera el permanente al término en hora de Rapa Nui', () => {
    const data = setup();
    const at = (iso: string) => activeAppearance(data, new Date(iso));
    expect(at('2027-12-24T22:59:59Z')).toEqual(data.permanent);
    expect(at('2027-12-24T23:00:00Z')).toEqual(data.periods[0]?.scenes);
    expect(at('2027-12-26T04:59:59Z')).toEqual(data.periods[0]?.scenes);
    expect(at('2027-12-26T05:00:00Z')).toEqual(data.permanent);
    expect(activeAppearance(undefined)).toBeNull();
  });

  it('permite períodos contiguos y rechaza solapamientos, días imposibles y fondos ausentes', () => {
    const data = setup();
    const first = data.periods[0]!;
    const second = {
      ...first,
      id: 'fdca60f5-766b-463f-b687-bad4232c172d',
      start: first.end,
      end: '2027-12-27T00:00',
    };
    data.periods.push(second);
    expect(validateAppearance(data)).toBe('');
    second.start = '2027-12-25T23:59';
    expect(validateAppearance(data)).toContain('superponen');
    second.start = '2027-02-30T00:00';
    expect(validateAppearance(data)).toContain('fechas');
    second.start = first.end;
    data.assets = [];
    expect(validateAppearance(data)).toContain('Falta una imagen');
  });

  it('omite metadatos y rechaza el acceso a imágenes futuras antes de leer el archivo', async () => {
    const data = setup();
    data.periods[0]!.start = '2099-12-24T18:00';
    data.periods[0]!.end = '2099-12-26T00:00';
    const doc = vi.fn(() => ({ get: async () => ({ data: () => data }) }));
    const handler = createPublicSettingsHandler({ getFirestore: () => ({ doc }) });
    const response = { set: vi.fn(), json: vi.fn(), status: vi.fn(), end: vi.fn() };
    response.status.mockReturnValue(response);
    const req = { method: 'GET', headers: {}, query: { surface: 'login' } };
    await handler(req, response);
    expect(response.json).toHaveBeenCalledWith(data.permanent);
    await handler({ ...req, query: { surface: 'login', image } }, response);
    expect(response.status).toHaveBeenCalledWith(404);
    expect(doc).toHaveBeenCalledTimes(2);
    await handler({ method: 'GET', headers: {} }, response);
    expect(doc).toHaveBeenLastCalledWith('hospitals/hanga_roa/settings/eloisaExtensionPolicy');
    expect(response.json).toHaveBeenLastCalledWith(
      expect.objectContaining({ schemaVersion: 1, medical: expect.any(Object) })
    );
  });
});
