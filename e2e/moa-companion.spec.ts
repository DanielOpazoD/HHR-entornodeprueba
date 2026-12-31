import moaCatalogFixture from '../src/tests/fixtures/moa/catalog.json' with { type: 'json' };
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import {
  PREVIEW_BOOTSTRAP_DATE,
  assertPreviewBootCompleted,
  createPreviewRuntimeFailureCollector,
  expectSeededPatientVisible,
  seedPersistedSessionAndRecord,
} from './fixtures/previewBootstrap';

test.describe('Moa decorative companion (nightly)', () => {
  test.describe.configure({ timeout: 60_000 });
  test.beforeEach(async ({ page }) => {
    await page.route('**/moa-library/**', route => route.fulfill({ status: 503, body: 'offline' }));
  });

  for (const width of [375, 675, 768, 1024, 1440]) {
    test(`persists the census companion visibility at ${width}px`, async ({ page }) => {
      const runtimeCollector = createPreviewRuntimeFailureCollector(page);
      await page.setViewportSize({ width, height: 900 });
      await seedPersistedSessionAndRecord(page);
      await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
      await expectSeededPatientVisible(page);
      const toggle = page.locator('[data-moa-toggle]');
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByRole('region', { name: 'Moa', exact: true })).toHaveCount(0);
      const table = page.getByTestId('census-table');
      const initialTable = await table.boundingBox();
      await toggle.click();
      const companion = page.getByRole('region', { name: 'Moa', exact: true });
      // Moa comes out with a random figure and keeps it until someone clicks it.
      await expect(companion.getByRole('button', { name: 'Jugar con Moa' })).toHaveAttribute(
        'data-gesture',
        /^[a-z]+$/
      );
      const figure = companion.locator('.moa-scene-frames');
      await expect(figure).toHaveAttribute('data-ready', 'true');
      await expect
        .poll(() => figure.evaluate((image: HTMLImageElement) => image.naturalWidth))
        .toBe(1728);
      const summary = await page.getByTestId('census-summary-switcher').boundingBox();
      const area = await companion.boundingBox();
      if (width >= 640) {
        expect((await table.boundingBox())!.y).toBeCloseTo(initialTable!.y, 0);
        expect(summary!.width).toBeGreaterThanOrEqual(260);
        expect(area!.height).toBeLessThanOrEqual(summary!.height);
        expect(area!.x).toBeGreaterThanOrEqual(summary!.x + summary!.width + 6);
        expect(Math.abs(area!.y - summary!.y)).toBeLessThanOrEqual(1);
      } else {
        expect(area!.y).toBeGreaterThanOrEqual(summary!.y + summary!.height);
      }
      expect(area!.x + area!.width).toBeLessThanOrEqual(width);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await test.info().attach(`moa-companion-${width}px`, {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await toggle.click();
      await expect(companion).toBeHidden();
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await page.reload();
      await expectSeededPatientVisible(page);
      await expect(companion).toBeHidden();
      await toggle.click();
      await expect(companion).toBeVisible();
      await companion.getByRole('button', { name: 'Ocultar Moa', exact: true }).click();
      await expect(toggle).toBeFocused();
      await toggle.click();
      await page.reload();
      await expectSeededPatientVisible(page);
      await expect(companion).toBeVisible();
      await assertPreviewBootCompleted(page, runtimeCollector.failures);
      runtimeCollector.detach();
      await page.emulateMedia({ media: 'print' });
      await expect(companion).toBeHidden();
      await expect(toggle).toBeHidden();
    });
  }

  test('plays surprise scenes without selectors, rests on each figure and respects reduced motion', async ({
    page,
  }) => {
    // This regression exercises the original offline fallback, not the independent live release.
    await page.route('**/moa-library/**', route => route.fulfill({ status: 503, body: '' }));
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    // Pin the draw so the figure Moa comes out with is known: the last scene.
    await page.evaluate(() => {
      Math.random = () => 0.999;
    });
    await page.locator('[data-moa-toggle]').click();
    const companion = page.getByRole('region', { name: 'Moa', exact: true });
    const character = companion.getByRole('button', { name: 'Jugar con Moa' });
    const figure = companion.locator('.moa-scene-frames');
    await expect(companion.getByRole('button', { name: /Pausar|Reanudar/ })).toHaveCount(0);
    // The figure plays once, rests on its own pose and stays until Moa is clicked.
    await expect(character).toHaveAttribute('data-gesture', 'happy');
    await expect(character).toHaveAttribute('data-resting', 'true', { timeout: 8000 });
    await expect(figure).toHaveCSS('animation-name', 'none');
    await character.hover();
    await character.focus();
    await expect(character).toHaveAttribute('data-gesture', 'happy');
    const scenes = [
      'drink',
      'juggle',
      'care',
      'sleep',
      'yawn',
      'pushups',
      'roll',
      'jump',
      'run',
      'wink',
      'love',
      'angry',
      'mother',
      'surf',
      'wave',
      'curious',
      'stroll',
      'happy',
    ];
    await character.evaluate(button => {
      button.addEventListener(
        'pointerdown',
        event => {
          button.dataset.pointerTarget = event.target === button ? 'button' : 'child';
        },
        { once: true }
      );
    });
    // Hide, play and resize: no chooser.
    await expect(companion.getByRole('button')).toHaveCount(3);
    await expect(companion.getByRole('button', { name: 'Elegir animación de Moa' })).toHaveCount(0);
    await expect(companion.getByRole('listbox')).toHaveCount(0);
    let lastChoice = 'happy';
    for (const scene of scenes) {
      const available = scenes.filter(id => id !== lastChoice);
      await page.evaluate(
        value => {
          Math.random = () => value;
        },
        (available.indexOf(scene) + 0.5) / available.length
      );
      lastChoice = scene;
      await character.click();
      await expect(character).toHaveAttribute('data-pointer-target', 'button');
      await expect(character).toHaveAttribute('data-gesture', scene);
      await expect(companion.locator(`[data-moa-scene="${scene}"]`)).toBeVisible();
      await expect(companion.locator('.moa-scene-frames')).toHaveAttribute('data-ready', 'true');
      await expect
        .poll(() =>
          companion
            .locator('.moa-scene-frames')
            .evaluate((image: HTMLImageElement) => image.naturalWidth)
        )
        .toBe(1728);
      // Let the browser install the new CSS animation before seeking its frame.
      await page.evaluate(
        () =>
          new Promise<void>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          })
      );
      // Freeze actual browser animations at a representative frame; no wall-clock sleep.
      await character.evaluate((element, name) => {
        for (const animation of element.getAnimations({ subtree: true })) {
          animation.pause();
          animation.currentTime = name === 'sleep' ? 4000 : 1500;
        }
      }, scene);
      await test.info().attach(`moa-${scene}`, {
        body: await companion.screenshot(),
        contentType: 'image/png',
      });
    }
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(companion.locator('.moa-scene-frames')).toHaveCSS(
      'animation-play-state',
      'paused'
    );
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await character.click();
    const activeFrames = companion.locator('.moa-scene-frames');
    await expect(activeFrames).toHaveCSS('animation-name', 'moa-still');
    const stillTransform = await activeFrames.evaluate(image => getComputedStyle(image).transform);
    await activeFrames.evaluate(image => {
      const clock = image.getAnimations()[0];
      clock.currentTime = 700;
    });
    await expect(activeFrames).toHaveCSS('transform', stillTransform);
    await expect(character).toHaveAttribute('data-resting', 'true', { timeout: 8000 });
    await expect(activeFrames).toHaveCSS('animation-name', 'none');
    await expect(activeFrames).toHaveCSS('transform', stillTransform);
    await character.focus();
    await page.keyboard.press('Escape');
    await expect(companion).toBeHidden();
    await expect(page.locator('[data-moa-toggle]')).toBeFocused();
  });

  test('moves and resizes by dragging, keeps the figure and remembers the placement', async ({
    page,
  }) => {
    await page.route('**/moa-library/**', route => route.fulfill({ status: 503, body: '' }));
    await page.setViewportSize({ width: 1440, height: 900 });
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await page.locator('[data-moa-toggle]').click();
    const companion = page.getByRole('region', { name: 'Moa', exact: true });
    const character = companion.getByRole('button', { name: 'Jugar con Moa' });
    await expect(character).toHaveAttribute('data-resting', 'true', { timeout: 8000 });
    const figure = (await character.getAttribute('data-gesture'))!;
    const docked = (await companion.boundingBox())!;

    // Drag Moa over the census table: it floats above it and the drag is not a click.
    await page.mouse.move(docked.x + docked.width / 2, docked.y + docked.height / 2);
    await page.mouse.down();
    await page.mouse.move(docked.x - 200, docked.y + 200, { steps: 8 });
    await page.mouse.move(docked.x - 440, docked.y + 360, { steps: 8 });
    await page.mouse.up();
    await expect(companion).toHaveAttribute('data-floating', 'true');
    await expect(character).toHaveAttribute('data-gesture', figure);
    const moved = (await companion.boundingBox())!;
    expect(moved.x).toBeLessThan(docked.x - 400);
    expect(moved.y).toBeGreaterThan(docked.y + 300);
    expect(Math.round(moved.width)).toBe(Math.round(docked.width));

    // Resize from the corner; the top-left corner stays where it was.
    await character.hover();
    const handle = (await companion
      .getByRole('button', { name: 'Cambiar tamaño de Moa' })
      .boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(handle.x + 90, handle.y + 50, { steps: 6 });
    await page.mouse.move(handle.x + 170, handle.y + 90, { steps: 6 });
    await page.mouse.up();
    const resized = (await companion.boundingBox())!;
    expect(resized.width).toBeGreaterThan(moved.width + 120);
    expect(resized.height / resized.width).toBeCloseTo(7 / 12, 1);
    expect(resized.x).toBe(moved.x);
    expect(resized.y).toBe(moved.y);
    await expect(character).toHaveAttribute('data-gesture', figure);

    // It stays on screen while the page scrolls and survives a reload with the same figure.
    await page.mouse.wheel(0, 600);
    expect(await companion.boundingBox()).toEqual(resized);
    await test.info().attach('moa-moved-resized', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.reload();
    await expectSeededPatientVisible(page);
    await expect(character).toHaveAttribute('data-gesture', figure);
    expect(await companion.boundingBox()).toEqual(resized);

    // A plain click still changes the figure, and one button sends Moa home.
    await character.click();
    await expect(character).not.toHaveAttribute('data-gesture', figure);
    await companion.getByRole('button', { name: 'Devolver Moa a su lugar' }).click();
    await expect(companion).not.toHaveAttribute('data-floating', 'true');
    expect((await companion.boundingBox())!.x).toBeCloseTo(docked.x, 0);
  });

  test('keeps Moa in the document on a short viewport and excludes it from print', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 340 });
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    await page.locator('[data-moa-toggle]').click();
    const companion = page.getByRole('region', { name: 'Moa', exact: true });
    await companion.scrollIntoViewIfNeeded();
    await expect(companion).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('region', { name: 'Moa · Ayuda de HHR' })).toHaveCount(0);
    await companion.getByRole('button', { name: 'Jugar con Moa' }).focus();
    await page.keyboard.press('Escape');
    await expect(companion).toBeHidden();
    await expect(page.locator('[data-moa-toggle]')).toBeFocused();
    await page.locator('[data-moa-toggle]').click();
    await expect(companion).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(companion).toBeHidden();
  });
});

for (const width of [1440, 375]) {
  test(`plays a surprise from the independent Moa catalog without a selector or clinical reload at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width, height: 900 });
    const catalog = structuredClone(moaCatalogFixture);
    const hd = catalog.scenes.find(scene => scene.id === 'E08')!;
    const colors = Array.from({ length: hd.frames }, (_, i) => [
      30 + i * 7,
      130 - i * 3,
      150 + i * 4,
    ]);
    const rectangles = colors
      .map(
        (color, i) =>
          `<rect x="${i * 576}" width="576" height="336" fill="rgb(${color.join(',')})"/>`
      )
      .join('');
    const png = await sharp(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${hd.frames * 576}" height="336">${rectangles}</svg>`
      )
    )
      .png()
      .toBuffer();
    hd.sha256 = createHash('sha256').update(png).digest('hex');
    hd.bytes = png.length;
    const requests: string[] = [];
    await page.route('**/moa-library/**', async route => {
      requests.push(route.request().url());
      expect(route.request().headers()['authorization']).toBeUndefined();
      expect(route.request().headers()['cookie']).toBeUndefined();
      expect(route.request().headers()['referer']).toBeUndefined();
      if (route.request().url().endsWith('/catalog.json'))
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify(catalog),
          headers: { 'access-control-allow-origin': '*' },
        });
      else
        await route.fulfill({
          contentType: 'image/png',
          body: png,
          headers: { 'access-control-allow-origin': '*' },
        });
    });
    await seedPersistedSessionAndRecord(page);
    await page.goto(`/?date=${PREVIEW_BOOTSTRAP_DATE}`);
    await expectSeededPatientVisible(page);
    expect(requests).toHaveLength(0);
    await page.locator('[data-moa-toggle]').click();
    const companion = page.getByRole('region', { name: 'Moa', exact: true });
    await expect(companion.getByRole('button')).toHaveCount(3);
    await expect(companion.getByRole('button', { name: 'Elegir animación de Moa' })).toHaveCount(0);
    await expect(companion.getByRole('listbox')).toHaveCount(0);
    await expect(companion.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem('hhr_moa_catalog_v1') || 'null')?.scenes.length
        )
      )
      .toBe(222);
    expect(requests).toHaveLength(1);
    expect(requests.filter(url => url.endsWith('.png'))).toHaveLength(0);
    const close = companion.getByRole('button', { name: 'Ocultar Moa' });
    await expect(close.locator('svg')).toHaveAttribute('width', '8');
    const closeBox = await close.boundingBox();
    expect(closeBox!.width).toBeGreaterThanOrEqual(24);
    expect(closeBox!.height).toBeGreaterThanOrEqual(24);
    const character = companion.getByRole('button', { name: 'Jugar con Moa' });
    await page.evaluate(
      value => {
        Math.random = () => value;
      },
      (catalog.scenes.indexOf(hd) + 0.5) / catalog.scenes.length
    );
    await character.click();
    await expect(character).toHaveAttribute('data-gesture', hd.id);
    const frames = companion.locator('.moa-catalog-frames');
    await expect(frames).toHaveAttribute('data-ready', 'true');
    await expect(frames).toHaveCSS('image-rendering', 'auto');
    await expect(frames).toHaveCSS('transition-duration', '0s');
    await expect
      .poll(() => frames.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(13824);
    expect(requests.filter(url => url.endsWith('.png'))).toHaveLength(1);
    const sequence = companion.locator('.moa-sequence');
    const visiblePixel = async () =>
      Array.from(
        await sharp(await sequence.screenshot())
          .extract({ left: 72, top: 42, width: 1, height: 1 })
          .removeAlpha()
          .raw()
          .toBuffer()
      );
    // Select the transform clock, never a transient opacity transition from the surrounding app.
    await frames.evaluate(img => {
      const a = img
        .getAnimations()
        .find(
          animation =>
            animation.effect instanceof KeyframeEffect &&
            animation.effect.getKeyframes().some(frame => frame.transform !== undefined)
        )!;
      a.pause();
      a.currentTime = 0;
    });
    await expect.poll(visiblePixel).toEqual(colors[0]);
    await frames.evaluate(
      (img, time) => {
        img.getAnimations()[0].currentTime = time;
      },
      hd.durations[0] + hd.durations[1] / 2
    );
    await expect.poll(visiblePixel).toEqual(colors[1]);
    await frames.evaluate(img => img.getAnimations()[0].play());
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect
      .poll(() => frames.evaluate(img => img.getAnimations()[0]?.playState))
      .toBe('paused');
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect
      .poll(() =>
        frames.evaluate(img => {
          const effect = img.getAnimations()[0]?.effect as KeyframeEffect | null;
          return new Set(effect?.getKeyframes().map(frame => frame.transform)).size;
        })
      )
      .toBe(1);
    const still = await frames.evaluate(img => getComputedStyle(img).transform);
    await frames.evaluate(img => {
      img.getAnimations()[0].currentTime = 1000;
    });
    await expect(frames).toHaveCSS('transform', still);
    await frames.evaluate(img => img.getAnimations()[0].finish());
    // The finished figure stays on its resting pose instead of going back to a neutral portrait.
    await expect(character).toHaveAttribute('data-resting', 'true');
    await expect(character).toHaveAttribute('data-gesture', hd.id);
    await expect(frames).toHaveCSS('transform', still);
    await test.info().attach(`moa-surprise-${width}px`, {
      body: await companion.screenshot(),
      contentType: 'image/png',
    });
    await character.focus();
    await page.keyboard.press('Escape');
    await expect(companion).toHaveCount(0);
    await expectSeededPatientVisible(page);
  });
}
