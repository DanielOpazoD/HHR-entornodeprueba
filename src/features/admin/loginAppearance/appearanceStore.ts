import * as z from 'zod/mini';
import { getSettingsDocPath } from '@/constants/firestorePaths';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  builtInImage,
  defaultScene,
  isUploadedImage,
  type Scenes,
} from '@/shared/loginAppearance/model';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

const scene = z.object({
  image: z.string().check(z.refine(id => !!builtInImage(id) || isUploadedImage(id))),
  text: z.string().check(z.maxLength(120)),
  font: z.enum(['sans', 'serif', 'mono']),
  style: z.enum(['normal', 'bold', 'italic', 'panel']),
  color: z.string().check(z.regex(/^#[a-f0-9]{6}$/i)),
  position: z.enum(['top', 'center', 'bottom']),
  size: z.int().check(z.minimum(20), z.maximum(80)),
  x: z.int().check(z.minimum(0), z.maximum(100)),
  y: z.int().check(z.minimum(0), z.maximum(100)),
  fireworks: z.boolean(),
});
const scenes = z.object({ day: scene, night: scene });
export const maxAssets = 24;
// A single atomic save can include the entire catalog. Base64 plus metadata
// must fit within Firestore's 10 MiB request, even for a brand new catalog.
export const maxEncodedImageLength = 380000;
export const maxPeriods = 36;
const config = z.object({
  schemaVersion: z.literal(1),
  revision: z.int().check(z.minimum(0)),
  permanent: scenes,
  periods: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string().check(z.maxLength(48)),
        start: z.string(),
        end: z.string(),
        scenes,
      })
    )
    .check(z.maxLength(maxPeriods)),
  assets: z
    .array(
      z.object({
        id: z.string().check(z.refine(isUploadedImage)),
        name: z.string().check(z.maxLength(48)),
      })
    )
    .check(z.maxLength(maxAssets)),
});
export type Appearance = z.infer<typeof config>;
export type Period = Appearance['periods'][number];
export type Images = Record<string, string>;

export const hospitalNow = () => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone();
  return iso + 'T' + hhmm;
};

export function initialAppearance(): Appearance {
  const permanent: Scenes = { day: defaultScene('day'), night: defaultScene('night') };
  return {
    schemaVersion: 1,
    revision: 0,
    permanent,
    assets: [],
    periods:
      hospitalNow() < '2027-01-02T00:00'
        ? [
            {
              id: 'f4c616ba-2893-48f3-8154-1eab1ee6c020',
              name: 'Año Nuevo 2027',
              start: '2026-12-31T00:00',
              end: '2027-01-02T00:00',
              scenes: {
                day: { ...permanent.day, fireworks: true },
                night: { ...permanent.night, fireworks: true },
              },
            },
          ]
        : [],
  };
}

const validTime = (time: string) => {
  return (
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) && isCalendarDate(time.slice(0, 10))
  );
};

export function validateAppearance(data: Appearance): string {
  if (!config.safeParse(data).success) return 'Revisa los datos y los límites del catálogo.';
  const periods = [...data.periods].sort((a, b) => a.start.localeCompare(b.start));
  for (const [index, period] of periods.entries()) {
    if (
      !period.name.trim() ||
      !validTime(period.start) ||
      !validTime(period.end) ||
      period.start >= period.end
    ) {
      return (
        'Indica el nombre y las fechas de «' +
        (period.name || 'Nuevo período') +
        '». El término debe ser posterior al inicio.'
      );
    }
    const previous = periods[index - 1];
    if (previous && previous.end > period.start) {
      return 'Se superponen «' + previous.name + '» y «' + period.name + '». Ajusta los horarios.';
    }
  }
  if (data.assets.some(asset => !asset.name.trim())) return 'Asigna un nombre a cada imagen.';
  if (
    new Set(data.assets.map(asset => asset.id)).size !== data.assets.length ||
    new Set(periods.map(period => period.id)).size !== periods.length
  )
    return 'Hay identificadores repetidos.';
  for (const pair of [data.permanent, ...periods.map(period => period.scenes)]) {
    for (const item of Object.values(pair)) {
      if (!builtInImage(item.image) && !data.assets.some(asset => asset.id === item.image)) {
        return 'Falta una imagen seleccionada en la programación.';
      }
    }
  }
  return '';
}

async function store() {
  const [firestore, { defaultFirestoreServiceRuntime: runtime }] = await Promise.all([
    import('firebase/firestore'),
    import('@/services/storage/firestore/firestoreServiceRuntime'),
  ]);
  await runtime.ready;
  const db = runtime.getDb();
  const ref = (id: string) => firestore.doc(db, getSettingsDocPath(id, 'hanga_roa'));
  return {
    ...firestore,
    db,
    settings: ref('loginAppearance'),
    asset: (id: string) => ref('loginImage_' + id),
  };
}

export async function readAppearance() {
  const session = guardAuthoringSession();
  const { settings, asset, getDocFromServer } = await store();
  session.check();
  const snapshot = await getDocFromServer(settings);
  session.check();
  const data = snapshot.exists() ? config.parse(snapshot.data()) : initialAppearance();
  if (validateAppearance(data)) throw new Error('Configuración inválida.');
  const images: Images = {};
  await Promise.all(
    data.assets.map(async ({ id }) => {
      const image = await getDocFromServer(asset(id));
      session.check();
      const bytes = image.data()?.bytes;
      if (bytes) images[id] = 'data:image/webp;base64,' + bytes.toBase64();
    })
  );
  return { data, images };
}

export async function saveAppearance(draft: Appearance, images: Images) {
  const error = validateAppearance(draft);
  if (error) throw new Error(error);
  const data = config.parse({ ...draft, revision: draft.revision + 1 });
  const session = guardAuthoringSession();
  const { db, settings, asset, runTransaction, Bytes, serverTimestamp } = await store();
  session.check();
  await runTransaction(db, async transaction => {
    session.check();
    const current = await transaction.get(settings);
    session.check();
    const previous = current.exists() ? config.parse(current.data()) : null;
    if ((previous?.revision ?? 0) !== draft.revision) {
      throw new Error(
        'Otra sesión cambió la configuración. Recarga la sección antes de volver a guardar.'
      );
    }
    const oldIds = new Set(previous?.assets.map(item => item.id));
    const newIds = new Set(data.assets.map(item => item.id));
    for (const id of oldIds) {
      if (!newIds.has(id)) transaction.delete(asset(id));
    }
    for (const id of newIds) {
      if (!images[id]) throw new Error('Falta una imagen. Vuelve a cargarla.');
      if (oldIds.has(id)) continue;
      if (images[id].length > maxEncodedImageLength) {
        throw new Error('La imagen supera el tamaño permitido. Vuelve a cargarla.');
      }
      const bytes = Bytes.fromBase64String(images[id].slice('data:image/webp;base64,'.length));
      transaction.set(asset(id), { bytes });
    }
    transaction.set(settings, { ...data, updatedAt: serverTimestamp() });
  });
  session.check();
  return data;
}
