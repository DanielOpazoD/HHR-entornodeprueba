import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const indexCss = read('src/index.css');
const controlsCss = read('src/styles/controls.css');

describe('primary action colour', () => {
  it('is one teal token that no module theme overrides', () => {
    expect(indexCss).toMatch(/--color-primary:\s*var\(--color-teal-700\);/);
    expect(indexCss).toMatch(/--color-primary-hover:\s*var\(--color-teal-800\);/);

    const moduleBlocks = indexCss.match(/\[data-module='[^']+'\]\s*\{[^}]*\}/g) ?? [];
    expect(moduleBlocks.length).toBeGreaterThan(0);
    for (const block of moduleBlocks) expect(block).not.toMatch(/--(?:color-)?primary/);
  });

  it('paints the button and selected-state contracts from primary tokens, not module accent', () => {
    const rule = (selector: string) =>
      controlsCss.match(new RegExp(`${selector}[^{]*\\{[^}]*\\}`))?.[0] ?? '';

    expect(rule('\\.hhr-button--primary,')).toContain('background: var(--color-primary,');
    expect(rule('\\.hhr-button--primary:not\\(:disabled\\):hover,')).toContain(
      'background: var(--color-primary-hover,'
    );
    expect(rule('\\.hhr-button--primary')).not.toContain('--accent');
    expect(indexCss).toMatch(/--color-primary-text:\s*var\(--color-teal-800\);/);
    expect(rule('\\.hhr-button--outline')).toContain('color: var(--color-primary-text,');
    expect(rule('\\.hhr-selected')).toContain('background-color: var(--color-teal-50,');
    expect(rule('\\.hhr-selected')).toContain('color: var(--color-primary-text,');
    expect(controlsCss).not.toMatch(/--accent-/);
    expect(indexCss).not.toMatch(/--accent-800/);
  });
});
