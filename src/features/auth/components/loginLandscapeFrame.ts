import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';

type Paint = CanvasRenderingContext2D;
const { sin, round, max } = Math;

const glowSpriteCache = new Map<string, HTMLCanvasElement>();

function getGlowSprite(r: number, color: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const key = `${r}:${color}`;
  const cached = glowSpriteCache.get(key);
  if (cached) return cached;
  const size = Math.max(2, Math.ceil(r * 2));
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const spriteCtx = sprite.getContext('2d');
  if (!spriteCtx) return null;
  const light = spriteCtx.createRadialGradient(r, r, 0, r, r, r);
  light.addColorStop(0, color);
  light.addColorStop(1, color + '00');
  spriteCtx.fillStyle = light;
  spriteCtx.fillRect(0, 0, size, size);
  glowSpriteCache.set(key, sprite);
  return sprite;
}

function glow(ctx: Paint, x: number, y: number, r: number, color: string, strength: number) {
  if (strength <= 0.001) return;
  const sprite = getGlowSprite(r, color);
  ctx.globalAlpha = strength;
  if (sprite) {
    ctx.drawImage(sprite, x - r, y - r);
    return;
  }
  const light = ctx.createRadialGradient(x, y, 0, x, y, r);
  light.addColorStop(0, color);
  light.addColorStop(1, color + '00');
  ctx.fillStyle = light;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

// The two paintings have different shorelines. Each span stays between the palms and the rocks.
const daySea = [
  [8, 446, 230, 50],
  [85, 502, 65, 70],
  [12, 564, 108, 29],
  [258, 526, 27, 33],
  [363, 459, 36, 25],
  [403, 466, 75, 6],
  [336, 488, 42, 13],
] as const;
const nightSea = [
  [8, 456, 210, 45],
  [104, 502, 48, 68],
  [12, 577, 116, 27],
  [354, 474, 44, 25],
  [381, 468, 104, 6],
  [329, 494, 31, 10],
] as const;
function water(ctx: Paint, night: boolean, t: number) {
  ctx.fillStyle = night ? '#b2e3ff' : '#fffcd3';
  for (const [x, y, w, h] of night ? nightSea : daySea) {
    for (let i = 0; i < (w * h) / 125; i++) {
      const phase = i * 71.3 + y;
      const alpha = sin(t * 2.4 + phase);
      if (alpha < 0) continue;
      const left = x + ((i * 47) % w) + round(3 * sin(t + phase));
      const top = y + ((i * 19) % h);
      ctx.globalAlpha = alpha * alpha * (night ? 0.56 : 0.78);
      ctx.fillRect(left, top, 2 + (i % 6), 2);
      if (i % 7 === 0) ctx.fillRect(left + 1, top - 2, 2, 6);
    }
  }
  const [x, y] = night ? [366, 460] : [376, 454];
  ctx.fillStyle = night ? '#86cafa' : '#efffff';
  for (let i = 0; i < 33; i++) {
    ctx.globalAlpha = 0.65 * max(0, sin(t * 2 - i * 0.32));
    ctx.fillRect(x + i * 4, y + round(i * 0.34 + 1.6 * sin(i - t * 2)), 6, 2);
  }
}

const stars = [
  [283, 19],
  [367, 40],
  [424, 28],
  [480, 151],
  [577, 228],
  [630, 284],
  [674, 42],
  [722, 66],
  [779, 300],
  [845, 139],
  [912, 18],
  [946, 82],
  [1017, 157],
  [1098, 39],
  [1177, 80],
  [1294, 69],
  [1416, 17],
] as const;
function nightLights(ctx: Paint, t: number) {
  stars.forEach(([x, y], i) => {
    const alpha = max(0, sin(t * (0.7 + (i % 5) * 0.19) + i * 2.4)) ** 4;
    if (!alpha) return;
    glow(ctx, x, y, 7, '#8dccff', alpha * 0.38);
    ctx.globalAlpha = alpha * 0.8;
    ctx.fillStyle = '#e3f5ff';
    ctx.fillRect(x - 3, y, 7, 1);
    ctx.fillRect(x, y - 3, 1, 7);
  });
  for (const x of [757, 864, 969, 1077, 1167]) {
    glow(ctx, x, 727, 26, '#ffc05c', 0.35 + 0.1 * sin(t * 1.3 + x * 0.05));
  }
  for (const x of [568, 648, 1297]) {
    const lit = sin(t * 0.18 + x);
    ctx.fillStyle = lit > 0 ? '#ffbb57' : '#09172c';
    ctx.globalAlpha = Math.min(1, Math.abs(lit) * 4) * (lit > 0 ? 0.23 : 0.62);
    ctx.fillRect(x, 571, x === 648 ? 12 : 10, 29);
    glow(ctx, x + 5, 585, 36, '#ffb24d', max(0, lit) * 0.32);
  }
}

const shrubs = [
  [668, 612],
  [546, 600],
  [1280, 646],
  [1369, 684],
] as const;

// Move only the painted cloud and fronds, leaving the trunk and skyline anchored.
function breeze(ctx: Paint, photo: HTMLImageElement, night: boolean, t: number) {
  ctx.globalAlpha = 1;
  const drift = round(14 * sin(t * 0.085));
  if (night) {
    // Keep the neighboring stars in place as the cloud drifts.
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(469, 189);
    ctx.lineTo(565, 94);
    ctx.lineTo(750, 94);
    ctx.lineTo(945, 199);
    ctx.lineTo(945, 222);
    ctx.lineTo(469, 222);
    ctx.clip();
    ctx.drawImage(photo, 450, 90, 520, 136, 450 + drift, 90, 520, 136);
    ctx.restore();
    const x = round(283 + 120 * sin(t * 0.058 - 1));
    // A thin cloud occasionally crosses the lower rim of the moon.
    ctx.fillStyle = '#132f5e';
    ctx.globalAlpha = 0.43;
    ctx.fillRect(x - 39, 135, 74, 3);
    ctx.fillRect(x - 26, 132, 53, 3);
    ctx.fillRect(x - 17, 129, 25, 3);
    ctx.fillRect(x - 12, 126, 14, 3);
    ctx.fillRect(x + 15, 130, 9, 2);
    ctx.fillRect(x + 39, 135, 8, 2);
    ctx.fillRect(x - 54, 136, 12, 2);
    ctx.globalAlpha = 1;
  } else {
    ctx.drawImage(photo, 387, 129, 297, 79, 387 + drift, 129, 297, 79);
  }
  const [cx, cy] = night ? [1345, 235] : [1295, 251];
  const wind = sin(t * 1.4) + 0.55 * sin(t * 2.3) + 0.34 * sin(t * 3.3);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.rect(-104, -100, 207, 128);
  ctx.rect(-104, 26, 89, 64);
  ctx.rect(20, 26, 66, 59);
  ctx.clip();
  ctx.rotate(wind * (night ? 0.012 : 0.017));
  ctx.drawImage(photo, cx - 109, cy - 104, 218, 198, -109, -104, 218, 198);
  ctx.restore();
  for (const [x, y] of shrubs) {
    const offset = round(0.95 * sin(t * 1.6 + x) + wind * 0.38);
    if (offset) ctx.drawImage(photo, x, y, 34, 24, x + offset, y, 34, 24);
  }
}

function visitors(ctx: Paint, night: boolean, t: number) {
  // The first pass starts at four seconds, then repeats once a minute.
  const age = (t + 60 - 4) % 60;
  if (night) {
    if (age >= 1.6) return;
    const x = round(1040 - age * 205);
    const y = round(33 + age * 97);
    const light = sin((age * Math.PI) / 1.6);
    ctx.fillStyle = '#dcf6ff';
    for (let i = 0; i < 44; i++) {
      ctx.globalAlpha = light * (1 - i / 44) ** 2;
      ctx.fillRect(x + 2 * i, y - round(i * 0.95), 2, 2);
    }
    glow(ctx, x, y, 10, '#9bd8ff', light);
    return;
  }
  if (age > 17) return;
  ctx.fillStyle = '#15354b';
  ctx.globalAlpha = 0.85 * Math.min(1, age, 17 - age);
  for (let i = 0; i < 3; i++) {
    const x = round(424 + age * 52 - i * 38);
    const y = round(274 - age * 10 + 7 * sin(age * 0.82 + i) + (i === 1 ? -10 : i * 6));
    const flap = sin(age * (5.5 + i * 0.33) + i * 2);
    ctx.fillRect(x - 2, y, 6, 3);
    for (let k = 1; k <= 6; k++) {
      const lift = round(3 * sin((k * Math.PI) / 7) + k * (0.37 + 0.6 * flap));
      ctx.fillRect(x - k * 2, y - lift, 2, k < 4 ? 3 : 2);
      ctx.fillRect(x + k * 2, y - lift, 2, k < 4 ? 3 : 2);
    }
  }
}

export function drawLandscape(
  ctx: Paint,
  photo: HTMLImageElement,
  mode: LoginBackgroundMode,
  t: number,
  pulse: number
) {
  const night = mode === 'night';
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  breeze(ctx, photo, night, t);
  water(ctx, night, t);
  if (night) nightLights(ctx, t);
  else glow(ctx, 855, 540, 265, '#ffde87', 0.055 * (1 + sin(t * 0.48)));
  visitors(ctx, night, t);
  if (pulse < 1) glow(ctx, night ? 790 : 783, 533, 37, '#ffdc77', 0.72 * sin(pulse * Math.PI) ** 4);
}
