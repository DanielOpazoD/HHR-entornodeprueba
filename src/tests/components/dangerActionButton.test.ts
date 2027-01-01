import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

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
  const source = fs.readFileSync(file, 'utf8');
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

describe('destructive action button', () => {
  it('uses the shared danger button, never a hand-made red', () => {
    const files = componentFiles('src');
    expect(files.length).toBeGreaterThan(100);

    const handMade = files.filter(file => buttonClasses(file).some(text => SOLID_RED.test(text)));
    expect(handMade).toEqual(STATUS_PILLS);
  });

  it('also paints the confirmation dialog, whose tone comes from a table', () => {
    const dialog = fs.readFileSync('src/context/ui/ConfirmDialogRenderer.tsx', 'utf8');
    expect(dialog).toContain(`button: '${buttonClassName('danger', 'sm')}'`);
    expect(dialog).not.toMatch(SOLID_RED);
  });
});
