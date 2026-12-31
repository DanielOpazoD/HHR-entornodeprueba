import type { LoginBackgroundMode } from '@/hooks/controllers/loginBackgroundModeController';

type Paint = CanvasRenderingContext2D;

/** A quarter of the 1672×941 painting: one spark covers one of its painted pixels. */
export const FIREWORKS_WIDTH = 418;
export const FIREWORKS_HEIGHT = 235;
export const MAX_FIREWORK_SPARKS = 520;

const TAU = Math.PI * 2;
/** Rockets rise from behind the hills; the sky above them is clear in both paintings. */
const SKYLINE_Y = 86;
/** Rows a rocket must be able to climb above the skyline before it bursts. */
const MIN_CLIMB = 14;
const PALM_LEFT = 296;
const PALM_RIGHT = 350;
const FLASH_SECONDS = 0.32;
const FLASH_RADIUS = 30;

interface Rocket {
  x: number;
  y: number;
  vx: number;
  vy: number;
  burstY: number;
  palette: number;
}
interface Spark {
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  drag: number;
  gravity: number;
  color: string;
}
interface Flash {
  x: number;
  y: number;
  age: number;
  color: string;
}
interface Puff {
  x: number;
  y: number;
  age: number;
  life: number;
  size: number;
}
/** The part of the painting the screen actually shows, in canvas pixels. */
export interface FireworksView {
  left: number;
  right: number;
  top: number;
}
export interface FireworksState {
  view: FireworksView;
  seed: number;
  clock: number;
  nextLaunch: number;
  rockets: Rocket[];
  sparks: Spark[];
  flashes: Flash[];
  puffs: Puff[];
}

// [core, rim]. Night colours add light to a dark sky; day colours stay saturated on bright blue.
const nightPalettes = [
  ['#fff4c2', '#ffb347'],
  ['#ffd1e8', '#ff4f9a'],
  ['#d6f4ff', '#4fc3ff'],
  ['#e4ffd1', '#62e86b'],
  ['#f1e0ff', '#b073ff'],
  ['#ffe0d1', '#ff5a3c'],
] as const;
const dayPalettes = [
  ['#fff3b0', '#ffc400'],
  ['#ffc2dc', '#ff1f74'],
  ['#ffe1b8', '#ff4d0f'],
  ['#e6d0ff', '#8a2eff'],
  ['#ffd0d0', '#e3101f'],
  ['#d9ffe6', '#00b85c'],
] as const;

export const createFireworks = (seed = 20270101): FireworksState => ({
  view: { left: 0, right: FIREWORKS_WIDTH, top: 0 },
  seed,
  clock: 0,
  nextLaunch: 0.25,
  rockets: [],
  sparks: [],
  flashes: [],
  puffs: [],
});

/** Small deterministic generator: the same seed always paints the same show. */
function random(state: FireworksState): number {
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let t = Math.imul(state.seed ^ (state.seed >>> 15), 1 | state.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function launch(state: FireworksState) {
  // The panel crops the painting: aim only at sky that is on screen.
  const left = Math.max(state.view.left, 0) + 14;
  const right = Math.min(state.view.right, FIREWORKS_WIDTH) - 14;
  let x = left + random(state) * Math.max(right - left, 1);
  // Keep bursts off the tall palm on the right of both paintings.
  if (x > PALM_LEFT && x < PALM_RIGHT) {
    x = PALM_LEFT - left > right - PALM_RIGHT ? PALM_LEFT - (x - PALM_LEFT) : PALM_RIGHT + 6;
  }
  const highest = Math.max(15, state.view.top + 12);
  const lowest = Math.min(Math.max(52, highest + 10), SKYLINE_Y - MIN_CLIMB);
  // A short, wide panel can crop away the sky: with no room to climb, nothing is launched.
  if (lowest < highest) return;
  const burstY = highest + random(state) * (lowest - highest);
  const flight = 0.7 + random(state) * 0.3;
  state.rockets.push({
    x,
    y: SKYLINE_Y,
    vx: (random(state) - 0.5) * 8,
    vy: -(SKYLINE_Y - burstY) / flight,
    burstY,
    palette: Math.floor(random(state) * nightPalettes.length),
  });
}

function burst(state: FireworksState, rocket: Rocket, night: boolean) {
  const palettes = night ? nightPalettes : dayPalettes;
  const [core, rim] = palettes[rocket.palette % palettes.length] ?? palettes[0];
  const style = random(state);
  const ring = style >= 0.5 && style < 0.72;
  const willow = style >= 0.72;
  const count = ring ? 40 : willow ? 56 : 72;
  const speed = (willow ? 40 : 48) + random(state) * 22;
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU + random(state) * 0.3;
    // Square root spreads sparks evenly over the disc instead of crowding the centre.
    const reach = ring ? 0.94 + random(state) * 0.06 : 0.3 + 0.7 * Math.sqrt(random(state));
    state.sparks.push({
      x: rocket.x,
      y: rocket.y,
      px: rocket.x,
      py: rocket.y,
      vx: Math.cos(angle) * speed * reach + rocket.vx,
      vy: Math.sin(angle) * speed * reach,
      age: 0,
      life: (willow ? 1.9 : 1.25) + random(state) * 0.5,
      drag: willow ? 1.25 : 1.75,
      gravity: willow ? 30 : 17,
      color: willow ? palettes[0][reach > 0.6 ? 1 : 0] : reach > 0.72 ? rim : core,
    });
  }
  state.flashes.push({ x: rocket.x, y: rocket.y, age: 0, color: night ? rim : '#ffffff' });
  if (state.sparks.length > MAX_FIREWORK_SPARKS) {
    state.sparks.splice(0, state.sparks.length - MAX_FIREWORK_SPARKS);
  }
  if (night) return;
  // By day a burst leaves a little smoke that drifts with the same breeze as the palms.
  for (let i = 0; i < 6; i++) {
    state.puffs.push({
      x: rocket.x + (random(state) - 0.5) * 16,
      y: rocket.y + (random(state) - 0.5) * 12,
      age: 0,
      life: 2 + random(state) * 1.4,
      size: 2 + Math.floor(random(state) * 2),
    });
  }
}

export function stepFireworks(state: FireworksState, seconds: number, mode: LoginBackgroundMode) {
  const night = mode === 'night';
  const dt = Math.min(Math.max(seconds, 0), 0.1);
  state.clock += dt;
  if (state.clock >= state.nextLaunch) {
    launch(state);
    if (random(state) < 0.35) launch(state);
    state.nextLaunch = state.clock + 0.45 + random(state) * 0.8;
  }
  state.rockets = state.rockets.filter(rocket => {
    rocket.x += rocket.vx * dt;
    rocket.y += rocket.vy * dt;
    if (rocket.y > rocket.burstY) return true;
    burst(state, rocket, night);
    return false;
  });
  state.sparks = state.sparks.filter(spark => {
    spark.age += dt;
    if (spark.age >= spark.life) return false;
    spark.px = spark.x;
    spark.py = spark.y;
    spark.vx -= spark.vx * spark.drag * dt;
    spark.vy += (spark.gravity - spark.vy * spark.drag) * dt;
    spark.x += spark.vx * dt;
    spark.y += spark.vy * dt;
    return true;
  });
  state.flashes = state.flashes.filter(flash => {
    flash.age += dt;
    return flash.age < FLASH_SECONDS;
  });
  state.puffs = state.puffs.filter(puff => {
    puff.age += dt;
    puff.x += 3 * dt;
    puff.y -= 1.5 * dt;
    return puff.age < puff.life;
  });
}

export function drawFireworks(ctx: Paint, state: FireworksState, mode: LoginBackgroundMode) {
  const night = mode === 'night';
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = '#ffffff';
  for (const puff of state.puffs) {
    ctx.globalAlpha = 0.34 * (1 - puff.age / puff.life);
    ctx.fillRect(Math.round(puff.x), Math.round(puff.y), puff.size, puff.size);
  }
  ctx.fillStyle = night ? '#fff1c4' : '#ffffff';
  for (const rocket of state.rockets) {
    const x = Math.round(rocket.x);
    const y = Math.round(rocket.y);
    // The rocket fades in as it clears the skyline.
    const rise = Math.min(1, (SKYLINE_Y - rocket.y) / 12);
    ctx.globalAlpha = 0.9 * rise;
    ctx.fillRect(x, y, 1, 2);
    ctx.globalAlpha = 0.35 * rise;
    ctx.fillRect(x, y + 2, 1, 3);
  }
  if (night) ctx.globalCompositeOperation = 'lighter';
  // Each burst lights the sky around it for an instant.
  for (const flash of state.flashes) {
    const light = ctx.createRadialGradient(flash.x, flash.y, 0, flash.x, flash.y, FLASH_RADIUS);
    light.addColorStop(0, flash.color);
    light.addColorStop(1, flash.color + '00');
    ctx.globalAlpha = (night ? 0.5 : 0.3) * (1 - flash.age / FLASH_SECONDS);
    ctx.fillStyle = light;
    ctx.fillRect(
      flash.x - FLASH_RADIUS,
      flash.y - FLASH_RADIUS,
      FLASH_RADIUS * 2,
      FLASH_RADIUS * 2
    );
  }
  state.sparks.forEach((spark, index) => {
    const progress = spark.age / spark.life;
    let alpha = 1 - progress ** 3;
    // Sparks flicker before they go out.
    if (progress > 0.62 && (Math.floor(spark.age * 16) + index) % 2 === 0) alpha *= 0.35;
    const x = Math.round(spark.x);
    const y = Math.round(spark.y);
    // Young sparks are fat and bright; they thin out as they fall.
    const size = progress < 0.55 ? 2 : 1;
    if (!night) {
      // A soft shadow keeps light sparks readable in front of white clouds.
      ctx.fillStyle = '#0b2a55';
      ctx.globalAlpha = alpha * 0.28;
      ctx.fillRect(x + 1, y + 1, size, size);
    }
    ctx.fillStyle = spark.color;
    ctx.globalAlpha = alpha * 0.45;
    ctx.fillRect(Math.round(spark.px), Math.round(spark.py), 1, 1);
    ctx.globalAlpha = alpha;
    ctx.fillRect(x, y, size, size);
  });
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}
