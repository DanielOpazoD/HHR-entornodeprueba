const { hospitalDateTimeParts } = require('../hospitalCalendarDay');
const {
  applySantiagoCors,
  createRateLimiter,
  createSantiagoHttpFunction,
  resolveRequestClientKey,
} = require('../http/santiagoHttpBoundary');

const settings = 'hospitals/hanga_roa/settings';
const imageId = /^[a-f0-9]{32}$/;
const builtIns = ['day', 'night', 'dawn', 'sunset'];

// Never forward a settings document, asset list, author, or future announcement.
const publicScene = (scene, mode, assets) => {
  const { image, text, color, font, style, position, size, x, y, fireworks } = scene || {};
  const uploaded =
    typeof image === 'string' && imageId.test(image) && assets.some(asset => asset?.id === image);
  const percent = value => (Number.isInteger(value) && value >= 0 && value <= 100 ? value : 50);
  return {
    image: uploaded || builtIns.includes(image) ? image : mode,
    text: typeof text === 'string' ? text.slice(0, 120) : '',
    color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff',
    font: ['sans', 'serif', 'mono'].includes(font) ? font : 'sans',
    style: ['normal', 'bold', 'italic', 'panel'].includes(style) ? style : 'normal',
    position: ['top', 'center', 'bottom'].includes(position) ? position : 'bottom',
    size: Number.isInteger(size) && size >= 20 && size <= 80 ? size : 44,
    x: percent(x),
    y: percent(y),
    fireworks: fireworks === true,
  };
};

const activeAppearance = (data, now = new Date()) => {
  if (data?.schemaVersion !== 1 || !data.permanent) return null;
  const { date, time } = hospitalDateTimeParts(now);
  const stamp = date + 'T' + time;
  const periods = Array.isArray(data.periods) ? data.periods : [];
  const active = periods.find(period => period?.start <= stamp && stamp < period?.end);
  const scenes = active?.scenes || data.permanent;
  const assets = Array.isArray(data.assets) ? data.assets : [];
  return {
    day: publicScene(scenes.day, 'day', assets),
    night: publicScene(scenes.night, 'night', assets),
  };
};

const createLoginAppearanceHandler =
  (getFirestore, limited = createRateLimiter(240)) =>
  async (req, res) => {
    if (applySantiagoCors(req, res, { methods: 'GET, OPTIONS', headers: 'Accept' }).handled) return;
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (req.method !== 'GET') return res.status(405).end();
    if (limited(resolveRequestClientKey(req))) return res.status(429).end();
    const db = getFirestore();
    const snapshot = await db.doc(settings + '/loginAppearance').get();
    const active = activeAppearance(snapshot.data());
    const id = req.query?.image;
    if (id === undefined) return res.json(active);
    if (
      typeof id !== 'string' ||
      !imageId.test(id) ||
      !active ||
      (active.day.image !== id && active.night.image !== id)
    ) {
      return res.status(404).end();
    }
    const asset = await db.doc(settings + '/loginImage_' + id).get();
    const bytes = asset.data()?.bytes;
    if (
      !Buffer.isBuffer(bytes) ||
      bytes.length > 700000 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP'
    ) {
      return res.status(404).end();
    }
    res.set({
      'Cache-Control': 'private, max-age=300',
      'Content-Security-Policy': "default-src 'none'",
    });
    return res.type('image/webp').send(bytes);
  };

const createLoginAppearanceFunction = getFirestore =>
  createSantiagoHttpFunction(createLoginAppearanceHandler(getFirestore), {
    options: { timeoutSeconds: 15, memory: '256MiB', maxInstances: 10 },
  });

module.exports = { activeAppearance, createLoginAppearanceHandler, createLoginAppearanceFunction };
