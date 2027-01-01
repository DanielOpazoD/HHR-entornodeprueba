import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const indexCss = fs.readFileSync('src/index.css', 'utf8');
const controlsCss = fs.readFileSync('src/styles/controls.css', 'utf8');

describe('primary action colour', () => {
  it('is one teal token that no module theme overrides', () => {
    expect(indexCss).toMatch(/--color-primary:\s*var\(--color-teal-700\);/);
    expect(indexCss).toMatch(/--color-primary-hover:\s*var\(--color-teal-800\);/);

    const moduleBlocks = indexCss.match(/\[data-module='[^']+'\]\s*\{[^}]*\}/g) ?? [];
    expect(moduleBlocks.length).toBeGreaterThan(0);
    for (const block of moduleBlocks) expect(block).not.toMatch(/--(?:color-)?primary/);
  });

  it('paints the button contract, whatever the module accent', () => {
    const rule = (selector: string) =>
      controlsCss.match(new RegExp(`${selector}[^{]*\\{[^}]*\\}`))?.[0] ?? '';

    expect(rule('\\.hhr-button--primary,')).toContain('background: var(--color-primary,');
    expect(rule('\\.hhr-button--primary:not\\(:disabled\\):hover,')).toContain(
      'background: var(--color-primary-hover,'
    );
    expect(rule('\\.hhr-button--primary')).not.toContain('--accent');
  });

  it('paints outline buttons with the same colour as text, not the module accent', () => {
    expect(indexCss).toMatch(/--color-primary-text:\s*var\(--color-teal-800\);/);
    const outline = controlsCss.match(/\.hhr-button--outline\s*\{[^}]*\}/)?.[0] ?? '';
    expect(outline).toContain('color: var(--color-primary-text,');
    expect(controlsCss).not.toMatch(/--accent-/);
    // The accent keeps only the tones the module identity uses.
    expect(indexCss).not.toMatch(/--accent-800/);
  });

  it('gives the hand-made dark action buttons the primary contract', () => {
    const restore = fs.readFileSync(
      'src/features/admin/components/DailyRecordRestorePanel.tsx',
      'utf8'
    );
    const sync = fs.readFileSync('src/components/layout/SyncStatusIndicator.tsx', 'utf8');
    expect(restore).toMatch(/buttonClassName\('primary'\)\}[^>]*>\s*Consultar comparación/);
    expect(sync).toMatch(/buttonClassName\('primary', 'xs'\)[\s\S]{0,120}Recargar/);
    for (const source of [restore, sync]) expect(source).not.toMatch(/bg-slate-[78]00[^/]/);
  });
});
