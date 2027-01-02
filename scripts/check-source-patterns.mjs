#!/usr/bin/env node

// Text rules over src/ (plus functions/lib/ & rules/ where needed) that complement ESLint,
// alongside the AST empty-on-failure-reads dataflow guard and the own-module mock ceiling.
// Standard syntax/import/console/dialog/marker rules live in eslint.config.js.

import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { checkEmptyOnFailureReads } from './lib/emptyOnFailureReads.mjs';
import {
  LOWER_FLAG,
  checkOwnModuleMockCeiling,
  lowerOwnModuleMockCeiling,
} from './lib/ownModuleMockCeiling.mjs';
import { createSourceCache, walkFiles } from './lib/sourceModules.mjs';

const SOURCE_FILE = /\.(?:[jt]sx?)$/;

const under =
  (...prefixes) =>
  file =>
    prefixes.some(prefix => file.startsWith(prefix));
const isTestNamed = file => /\.(?:test|spec|stories)\./.test(file);
const isProduction = file => !file.includes('/tests/') && !isTestNamed(file);

const ALLOWED_ORIGINAL_DATA_LAYERS = [
  /^src\/(types|schemas)\/.+\.ts$/,
  /^src\/(domain|application)\/.+\.ts$/,
  /^src\/services\/.+\.ts$/,
  /^src\/features\/rayen-import\/domain\/.+\.ts$/,
  /^src\/features\/admin\/(services|admission-audit)\/.+\.ts$/,
  /^src\/features\/census\/(controllers|services|email\/controllers)\/.+\.ts$/,
];
const ALLOWED_ORIGINAL_DATA_FILES = new Set([
  'src/utils/integrityGuard.ts',
  'src/features/census/hooks/usePatientMovementExecutors.ts',
]);
const isAllowedOriginalDataPath = file =>
  !file.endsWith('.tsx') &&
  (ALLOWED_ORIGINAL_DATA_FILES.has(file) || ALLOWED_ORIGINAL_DATA_LAYERS.some(re => re.test(file)));

const ALLOWED_AM_PM_FILES = new Set([
  'src/features/clinical-library/domain/forms/denuncia-accidente-trabajo-diat.json',
  'src/features/clinical-library/services/clinicalFormPdf.ts',
  'src/components/ui/Time24Input.tsx',
]);

const RULES = [
  {
    id: 'legacy-staff',
    files: file =>
      !under(
        'src/domain/staff/dailyRecordStaffingCompatibility.ts',
        'src/schemas/',
        'src/services/repositories/dataMigration.ts',
        'src/services/staff/dailyRecordStaffing.ts',
        'src/tests/',
        'src/types/domain/dailyRecord.ts'
      )(file),
    patterns: [/\.[ \t]*nurses\b(?![A-Z])/g, /\.[ \t]*nurseName\b/g],
    fix: 'Lee el personal con src/services/staff/dailyRecordStaffing.ts; los campos heredados nurses y nurseName solo se leen al migrar.',
  },
  {
    id: 'code-markers',
    files: file => isProduction(file),
    patterns: [/(?:\/\/|\/\*|\*)\s*(?:TODO|FIXME|HACK|XXX)\s*(?:[:(]|$)/gm],
    fix: 'No dejes marcadores TODO/FIXME/HACK/XXX en código de producción; resuélvelo ahora o abre un issue/PR.',
  },
  {
    id: 'runtime-asset-import-boundary',
    files: file =>
      isProduction(file) && file !== 'src/services/images/highEfficiencyImageConverter.ts',
    patterns: [/(?:from\s+['"]heic2any|import\(\s*['"]heic2any)/g],
    fix: 'Importa heic2any únicamente a través de src/services/images/highEfficiencyImageConverter.ts.',
  },
  {
    id: 'runtime-asset-import-boundary',
    files: file => isProduction(file) && file !== 'src/services/pdf/pdfLibRuntime.ts',
    patterns: [/import\s+(?!type\b)[\s\S]*?\s+from\s+['"]pdf-lib['"]|import\(\s*['"]pdf-lib['"]/g],
    fix: 'Importa pdf-lib (valor/dinámico) únicamente a través de src/services/pdf/pdfLibRuntime.ts.',
  },
  {
    id: 'runtime-asset-import-boundary',
    files: file => isProduction(file) && file !== 'src/services/pdf/pdfJsTextRuntime.ts',
    patterns: [/pdfjs-dist\/legacy\/build\/pdf/g],
    fix: 'Importa pdfjs-dist/legacy/build/pdf únicamente a través de src/services/pdf/pdfJsTextRuntime.ts.',
  },
  {
    id: 'runtime-asset-import-boundary',
    files: file => file === 'src/services/user-profile/userAvatarProfileService.ts',
    patterns: [/(?:from\s+['"]firebase\/storage['"]|import\(\s*['"]firebase\/storage['"])/g],
    fix: 'Mantén firebase/storage detrás de src/services/user-profile/userAvatarStorageRuntime.ts.',
  },
  {
    id: 'critical-sync-outbox-contract',
    files: file => isProduction(file) && file.startsWith('src/services/'),
    patterns: [/\bqueueSyncTask\b/g],
    fix: 'Usa los contratos explícitos del outbox en lugar de la API heredada queueSyncTask.',
  },
  {
    id: 'critical-sync-outbox-contract',
    files: file => isProduction(file) && file.startsWith('src/services/repositories/'),
    patterns: [
      /import\s*\{[^}]*\b(?:saveRecord|saveRecords|deleteRecord)\b(?!Strict)[^}]*\}\s*from\s*['"]@\/services\/storage\/indexeddb\/indexedDbRecordService['"]/g,
    ],
    fix: 'Los repositorios deben usar las variantes Strict (saveRecordStrict/saveRecordsStrict/deleteRecordStrict) en lugar de wrappers void.',
  },
  {
    id: 'original-data-layer-boundary',
    files: file => isProduction(file) && !isAllowedOriginalDataPath(file),
    patterns: [/\boriginalData\b/g],
    fix: 'originalData es un snapshot pre-movimiento: solo se permite en capas domain/application/services/audit/undo (nunca en .tsx ni UI).',
  },
  {
    id: 'time-24h-policy',
    files: file => isProduction(file) && /\.(?:ts|tsx)$/.test(file),
    patterns: [/<input\b[^>]*\btype\s*=\s*["']time["']/gs],
    fix: 'No uses <input type="time"> nativo en UI de producción; usa Time24Input (formato 24h).',
  },
  {
    id: 'time-24h-policy',
    files: file => isProduction(file) && !ALLOWED_AM_PM_FILES.has(file),
    patterns: [/\b\d{1,2}:\d{2}\s*(?:AM|PM|a\.\s*m\.|p\.\s*m\.)\b|\b[ap]\.\s*m\./gi],
    fix: 'Usa nomenclatura horaria de 24 horas (HH:mm) sin literales AM/PM ni a. m./p. m.',
  },
];

const TIME_FORMATTER_CALL = /(?:toLocaleTimeString|toLocaleString|Intl\.DateTimeFormat)\s*\(/g;
const TIME_24H_RULE = {
  id: 'time-24h-policy',
  fix: 'Exige hourCycle: "h23" o hour12: false explícito en formateadores de hora (src/ y functions/lib/).',
};

const extractCallSnippet = (source, startIndex) => {
  let depth = 0;
  let seenOpen = false;
  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '(') {
      depth += 1;
      seenOpen = true;
    } else if (ch === ')') {
      depth -= 1;
      if (seenOpen && depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  return source.slice(startIndex, Math.min(source.length, startIndex + 400));
};

const checkTimeFormatterCalls = (file, source, violations) => {
  for (const match of source.matchAll(TIME_FORMATTER_CALL)) {
    const index = match.index ?? 0;
    const callName = match[0];
    const snippet = extractCallSnippet(source, index);
    const isDateTimeCall =
      callName.startsWith('toLocaleTimeString') ||
      /\b(?:timeStyle|hour)\s*:/.test(snippet) ||
      (callName.startsWith('toLocaleString') &&
        /\btimeZone\s*:/.test(snippet) &&
        !/\b(?:day|month|year|weekday|dateStyle)\s*:/.test(snippet));
    if (!isDateTimeCall) continue;
    if (/hourCycle\s*:\s*['"]h23['"]/.test(snippet) || /hour12\s*:\s*false/.test(snippet)) continue;
    if (file === 'src/utils/dateDisplayUtils.ts' && snippet.includes('resolvedOptions')) continue;
    const line = source.slice(0, index).split('\n').length;
    violations.push({
      rule: TIME_24H_RULE,
      at: `${file}:${line}`,
      text: snippet.replace(/\s+/g, ' ').slice(0, 140),
    });
  }
};

const walkSourceFiles = (root, relativeDir, pattern = SOURCE_FILE) =>
  walkFiles(root, relativeDir, {
    skipNodeModules: true,
    accept: file =>
      !file.includes('/dist/') && pattern.test(path.basename(file)) && !file.endsWith('.d.ts'),
  });

export const checkSourcePatterns = (root = process.cwd()) => {
  const cache = createSourceCache(root);
  const allSrcFiles = walkFiles(root, 'src', {
    skipNodeModules: true,
    accept: file => /\.[cm]?[jt]sx?$/.test(file),
  }).sort();
  const files = allSrcFiles.filter(
    file =>
      !file.includes('/dist/') && SOURCE_FILE.test(path.basename(file)) && !file.endsWith('.d.ts')
  );
  const violations = [];
  for (const file of files) {
    const rules = RULES.filter(rule => rule.files(file));
    const checkFormatters = isProduction(file);
    if (rules.length === 0 && !checkFormatters) continue;
    const source = cache.readText(file);
    for (const rule of rules) {
      for (const pattern of rule.patterns) {
        for (const match of source.matchAll(pattern)) {
          const line = source.slice(0, match.index).split('\n').length;
          violations.push({ rule, at: `${file}:${line}`, text: match[0].trim() });
        }
      }
    }
    if (checkFormatters) checkTimeFormatterCalls(file, source, violations);
  }

  // Check functions/lib/ for 24-hour clock formatters and AM/PM literals.
  for (const file of walkSourceFiles(root, 'functions/lib', /\.(?:[cm]?js|ts)$/)) {
    if (isTestNamed(file)) continue;
    const source = cache.readText(file);
    checkTimeFormatterCalls(file, source, violations);
    const amPm = /\b\d{1,2}:\d{2}\s*(?:AM|PM|a\.\s*m\.|p\.\s*m\.)\b|\b[ap]\.\s*m\./gi;
    for (const match of source.matchAll(amPm)) {
      const line = source.slice(0, match.index).split('\n').length;
      violations.push({ rule: TIME_24H_RULE, at: `${file}:${line}`, text: match[0].trim() });
    }
  }

  const emptyReads = checkEmptyOnFailureReads(root, { cache, files });
  const mockCeiling = checkOwnModuleMockCeiling(root, { cache, files: allSrcFiles });

  if (violations.length === 0 && emptyReads.status === 0 && mockCeiling.status === 0) {
    return {
      status: 0,
      stdout: `Source pattern checks passed (${RULES.length + 1} rules + empty-on-failure-reads, ${files.length} files).\n${mockCeiling.stdout}`,
      stderr: '',
      violations,
      fileCount: files.length,
    };
  }

  const stderrLines = [];
  if (violations.length > 0) {
    stderrLines.push('', 'Source pattern violations:');
    const seenRules = [...new Set(violations.map(v => v.rule))];
    for (const rule of seenRules) {
      const found = violations.filter(violation => violation.rule === rule);
      stderrLines.push('', `[${rule.id}] ${rule.fix}`);
      for (const violation of found) stderrLines.push(`- ${violation.at} → ${violation.text}`);
    }
  }
  const stderr =
    (stderrLines.length > 0 ? `${stderrLines.join('\n')}\n` : '') +
    (emptyReads.status !== 0 ? emptyReads.stderr : '') +
    mockCeiling.stderr;

  return { status: 1, stdout: '', stderr, violations, fileCount: files.length };
};

if (isDirectCliEntry(import.meta.url)) {
  if (process.argv.includes(LOWER_FLAG)) {
    const { before, after } = lowerOwnModuleMockCeiling(process.cwd());
    console.log(`[own-module-mocks] Techo ${before} → ${after}.`);
  }
  const result = checkSourcePatterns(process.cwd());
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status);
}
