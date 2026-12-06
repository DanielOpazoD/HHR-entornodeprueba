import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

/**
 * Rewrites `import { IconA, IconB as B } from 'lucide-react'` in build output
 * to direct per-icon ESM imports (`lucide-react/dist/esm/icons/<icon>.js`).
 *
 * Why: lucide-react's package barrel (`dist/esm/lucide-react.js`) re-exports
 * every icon from one module. When a startup chunk imports even a few icons
 * through the barrel, Rollup's chunk graph sees the barrel statically reaching
 * every used icon in the application and merges all icons into the startup
 * chunk (and into the offline precache). Rewriting to direct icon files lets
 * Rollup colocate each icon with its actual consumers without touching any
 * source imports.
 */
const buildLucideExportMap = (rootDir: string): ReadonlyMap<string, string> => {
  const barrelPath = path.join(
    rootDir,
    'node_modules',
    'lucide-react',
    'dist',
    'esm',
    'lucide-react.js'
  );
  if (!fs.existsSync(barrelPath)) {
    return new Map();
  }
  const source = fs.readFileSync(barrelPath, 'utf8');
  const exportMap = new Map<string, string>();
  const reexportRegex = /export\s*\{([^}]+)\}\s*from\s*'\.\/(icons\/[^']+\.js)'\s*;/g;
  for (const match of source.matchAll(reexportRegex)) {
    const bindings = match[1];
    const targetFile = `lucide-react/dist/esm/${match[2]}`;
    for (const part of bindings.split(',')) {
      const asMatch = /^\s*default\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(part);
      if (asMatch) {
        exportMap.set(asMatch[1], targetFile);
      }
    }
  }
  return exportMap;
};

const NAMED_LUCIDE_IMPORT_RE = /import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]\s*;?/g;

export const rewriteLucideNamedImports = (
  code: string,
  exportMap: ReadonlyMap<string, string>
): string | null => {
  if (!code.includes('lucide-react') || exportMap.size === 0) {
    return null;
  }
  let changed = false;
  const rewritten = code.replace(NAMED_LUCIDE_IMPORT_RE, (fullMatch, specifierList: string) => {
    const specifiers = specifierList
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
    if (specifiers.length === 0) {
      return fullMatch;
    }
    const directLines: string[] = [];
    const remaining: string[] = [];
    for (const spec of specifiers) {
      const parsed = /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/.exec(spec);
      if (!parsed) {
        return fullMatch;
      }
      const importedName = parsed[1];
      const localName = parsed[2] ?? importedName;
      const targetModule = exportMap.get(importedName);
      if (targetModule) {
        directLines.push(`import ${localName} from '${targetModule}';`);
      } else {
        remaining.push(spec);
      }
    }
    if (directLines.length === 0) {
      return fullMatch;
    }
    changed = true;
    if (remaining.length > 0) {
      directLines.push(`import { ${remaining.join(', ')} } from 'lucide-react';`);
    }
    return directLines.join('\n');
  });
  return changed ? rewritten : null;
};

export function lucideDirectImportPlugin(rootDir: string): Plugin {
  const exportMap = buildLucideExportMap(rootDir);
  return {
    name: 'lucide-direct-import',
    apply: 'build',
    transform(code, id) {
      if (id.includes('/node_modules/') || !/\.(?:[cm]?[jt]sx?)$/.test(id.split('?')[0])) {
        return null;
      }
      const rewritten = rewriteLucideNamedImports(code, exportMap);
      if (!rewritten) {
        return null;
      }
      return { code: rewritten, map: null };
    },
  };
}
