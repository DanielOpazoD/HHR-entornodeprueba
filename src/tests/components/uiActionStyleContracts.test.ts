import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const indexCss = read('src/index.css');
const controlsCss = read('src/styles/controls.css');

const componentFiles = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'tests' ? [] : componentFiles(file);
    return file.endsWith('.tsx') ? [file] : [];
  });

/** A solid red fill at rest: `hover:` tints and translucent overlays on a photo are not buttons. */
const SOLID_RED = /(?<![\w:-])bg-(?:red|rose)-[5-9]00(?![\w/])/;

/** A pill that turns red to show a failed sync. Pressing it opens the detail; it destroys nothing. */
const STATUS_PILLS = ['src/components/layout/SyncStatusIndicator.tsx'];

/** Class text of every `<button>` and `<a>` written in the file. */
const buttonClasses = (file: string): string[] => {
  const source = read(file);
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ['button', 'a'].includes(node.tagName.getText(tree))
    ) {
      for (const property of node.attributes.properties) {
        if (ts.isJsxAttribute(property) && property.name.getText(tree) === 'className') {
          found.push(property.getText(tree));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
};

// Tabs, filters and toggles that used to mark the chosen option with hand-made dark slate.
const SELECTED_STATE_FILES = [
  'src/components/layout/MyAccountModal.tsx',
  'src/features/laboratory/components/LabTrendToolbar.tsx',
  'src/features/laboratory/components/LabViewerComparisonTable.tsx',
  'src/features/reminders/components/admin/ReminderFormModal.tsx',
];

describe('destructive action button', () => {
  it('uses the shared danger button, never a hand-made red', () => {
    const files = componentFiles('src');
    expect(files.length).toBeGreaterThan(100);

    const handMade = files.filter(file => buttonClasses(file).some(text => SOLID_RED.test(text)));
    expect(handMade).toEqual(STATUS_PILLS);
  });

  it('also paints the confirmation dialog, whose tone comes from a table', () => {
    const dialog = read('src/context/ui/ConfirmDialogRenderer.tsx');
    expect(dialog).toContain(`button: '${buttonClassName('danger', 'sm')}'`);
    expect(dialog).not.toMatch(SOLID_RED);
  });
});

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
    const restore = read('src/features/admin/components/DailyRecordRestorePanel.tsx');
    const sync = read('src/components/layout/SyncStatusIndicator.tsx');
    expect(restore).toMatch(/buttonClassName\('primary'\)\}[^>]*>\s*Consultar comparación/);
    expect(sync).toMatch(/buttonClassName\('primary', 'xs'\)[\s\S]{0,120}Recargar/);
    for (const source of [restore, sync]) expect(source).not.toMatch(/bg-slate-[78]00[^/]/);
  });
});

describe('selected state', () => {
  it('is one look: light teal with the action text colour, never a solid fill', () => {
    const rule = controlsCss.match(/\.hhr-selected\s*\{[^}]*\}/)?.[0] ?? '';

    expect(rule).toContain('background-color: var(--color-teal-50,');
    expect(rule).toContain('color: var(--color-primary-text,');
    expect(rule).not.toContain('--accent');
    expect(rule).not.toContain('--color-primary,');
  });

  it.each(SELECTED_STATE_FILES)('%s marks the chosen option with it', file => {
    const source = read(file);

    expect(source).toContain('hhr-selected');
    // The chosen option of a conditional class: `? 'bg-slate-800 text-white'`.
    expect(source).not.toMatch(/\?\s*'[^']*bg-(?:slate-[89]|sky-6)00[^']*text-white/);
  });

  it('leaves the date strip alone: it tells today, past and future days apart by colour', () => {
    const dateStrip = read('src/components/layout/date-strip/DateStripDayButtons.tsx');

    expect(dateStrip).not.toContain('hhr-selected');
    expect(dateStrip).toContain("'bg-slate-800 text-white font-semibold border-slate-800'");
  });

  it('gives the day-restore form the app field instead of unstyled native inputs', () => {
    const form = read('src/features/admin/components/DailyRecordRestorePanel.tsx');

    const inputs = form.match(/<input\s+className="[^"]*"/g) ?? [];
    expect(inputs).toHaveLength(4);
    for (const input of inputs) expect(input).toContain('hhr-field');
  });
});
