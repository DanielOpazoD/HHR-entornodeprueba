#!/usr/bin/env node

// Text rules over src/ (plus functions/lib/ & rules/ where needed) that complement ESLint,
// alongside the AST empty-on-failure-reads dataflow guard.
// Standard syntax/import/console/dialog/marker rules live in eslint.config.js.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEmptyOnFailureReads } from './lib/emptyOnFailureReads.mjs';

const SOURCE_FILE = /\.(?:[jt]sx?)$/;

const under =
  (...prefixes) =>
  file =>
    prefixes.some(prefix => file.startsWith(prefix));
const isTestNamed = file => /\.(?:test|spec|stories)\./.test(file);
const isProduction = file => !file.includes('/tests/') && !isTestNamed(file);
const mockOrImportOf = specifier => {
  const quoted = `['"]${specifier.replace(/[/.]/g, '\\$&')}['"]`;
  return new RegExp(`(?:from\\s+${quoted}|mock\\(${quoted})`, 'g');
};

// A component named for one nursing role, e.g. NurseSelector or TensManagerModal.
const ROLE_NAME = '(?:Nurse|Tens)[A-Z]\\w*';
const EXPORT = '(?:export[ \\t]+(?:default[ \\t]+)?)?';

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
        'src/services/repositories/dailyRecordAggregate.ts',
        'src/services/staff/dailyRecordStaffing.ts',
        'src/tests/',
        'src/types/domain/dailyRecord.ts'
      )(file),
    patterns: [/\.[ \t]*nurses\b(?![A-Z])/g, /\.[ \t]*nurseName\b/g],
    fix: 'Lee el personal con src/services/staff/dailyRecordStaffing.ts; los campos heredados nurses y nurseName solo se leen al migrar.',
  },
  {
    id: 'hook-tests-mock-ports',
    files: file =>
      [
        'src/tests/hooks/useAudit.test.ts',
        'src/tests/hooks/useBackupFilesQuery.test.tsx',
        'src/tests/hooks/useCensusEmail.test.ts',
        'src/tests/hooks/useHandoffManagement.test.ts',
        'src/tests/hooks/useExportManager.test.ts',
        'src/tests/features/clinical-documents/ClinicalDocumentsWorkspace.test.tsx',
      ].includes(file),
    patterns: [mockOrImportOf('@/services/integrations/censusEmailService')],
    fix: 'Estas pruebas de hooks simulan el hook o puerto del que dependen (por ejemplo useCensusEmailDeliveryActions), no el servicio de correo.',
  },
  {
    id: 'staff-role-copies',
    files: file => isProduction(file) && /\.[jt]sx$/.test(file),
    patterns: [
      new RegExp(`^[ \\t]*${EXPORT}function[ \\t]+${ROLE_NAME}`, 'gm'),
      new RegExp(
        `^[ \\t]*${EXPORT}class[ \\t]+${ROLE_NAME}[ \\t]+extends[ \\t]+(?:React\\.)?(?:Pure)?Component\\b`,
        'gm'
      ),
      new RegExp(
        `^[ \\t]*${EXPORT}const[ \\t]+${ROLE_NAME}[ \\t]*(?::[^=\\n]+)?=[ \\t]*(?:(?:React\\.)?(?:memo|forwardRef)\\([ \\t]*)?(?:async[ \\t]+)?(?:function\\b|\\(|[A-Za-z_$][\\w$]*[ \\t]*=>)`,
        'gm'
      ),
    ],
    fix: 'No copies un componente por rol: pasa role="nurse" | "tens" a StaffSelector o StaffManagerModal y pon lo que difiere en su tabla por rol.',
  },
  {
    id: 'staff-name-fold-by-hand',
    files: file =>
      isProduction(file) &&
      under(
        'src/services/staff/',
        'src/features/census/components/staff-catalog/',
        'src/features/census/components/Staff',
        'src/features/rayen-import/domain/inferNursingShifts',
        'src/features/rayen-import/domain/staffIdentityReconciliation',
        'src/features/rayen-import/domain/applyNursingShiftProposal',
        'src/features/rayen-import/domain/staffingSlotPolicy',
        'src/features/rayen-import/domain/clinicalFillStaffing',
        'src/hooks/useStaff',
        'src/hooks/useEloisaStaff',
        'src/context/StaffContext',
        'src/context/StaffProvider'
      )(file) &&
      ![
        'src/services/staff/nurseIdentity.ts',
        'src/services/staff/eloisaStaffIdentity.ts',
        'src/services/staff/treatingPhysicianCatalog.ts',
      ].includes(file),
    patterns: [/\.normalize\(\s*['"]NF[KD]{1,2}['"]\s*\)/g],
    fix: 'No pliegues nombres del personal a mano: compara con @/services/staff/eloisaStaffIdentity (staffPerson, listedStaffPerson, staffRowKey, sameStaffMember).',
  },
  {
    id: 'code-markers',
    files: file => isProduction(file),
    patterns: [/(?:\/\/|\/\*|\*)\s*(?:TODO|FIXME|HACK|XXX)\s*(?:[:(]|$)/gm],
    fix: 'No dejes marcadores TODO/FIXME/HACK/XXX en código de producción; resuélvelo ahora o abre un issue/PR.',
  },
  {
    id: 'runtime-asset-import-boundary',
    files: file => isProduction(file) && file !== 'src/services/images/heicConverterLoader.ts',
    patterns: [/(?:from\s+['"]heic2any|import\(\s*['"]heic2any)/g],
    fix: 'Importa heic2any únicamente a través de src/services/images/heicConverterLoader.ts.',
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
    files: file =>
      isProduction(file) &&
      file.startsWith('src/services/') &&
      file !== 'src/services/storage/sync/publicSyncQueue.ts' &&
      file !== 'src/services/storage/sync/index.ts',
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
    id: 'retired-legacy-markers',
    files: file =>
      isProduction(file) &&
      under('src/services/', 'src/shared/', 'src/hooks/', 'src/features/', 'src/types/')(file),
    patterns: [/\bviewer_census\b/g],
    fix: 'viewer_census fue retirado; usa los roles canónicos de src/types/authRoleTypes.ts.',
  },
  {
    id: 'retired-legacy-markers',
    files: file =>
      isProduction(file) &&
      under('src/application/', 'src/domain/', 'src/features/', 'src/services/')(file) &&
      file !== 'src/features/clinical-documents/index.ts',
    patterns: [/\b(?:normalizeLegacyAuditActors|LEGACY_AUDIT_ACTOR_DEFAULTS)\b/g],
    fix: 'No reintroduzcas marcadores heredados de hidratación de auditoría de documentos clínicos.',
  },
  {
    id: 'retired-legacy-markers',
    files: file =>
      isProduction(file) &&
      under(
        'src/domain/clinical-episode/clinicalEpisode.ts',
        'src/features/census/components/global-search/',
        'src/features/census/controllers/clinicalDocumentPresenceController.ts',
        'src/features/clinical-documents/'
      )(file) &&
      file !== 'src/features/clinical-documents/domain/clinicalDocumentEpisodeTypes.ts',
    patterns: [
      /\b(?:buildClinicalDocumentEpisodeKeyCandidates|buildClinicalEpisodeKeyCandidates|resolveClinicalEpisodeIdentifier|isLegacyEpisodeKey|alternateEpisodeKeys)\b/g,
    ],
    fix: 'No reintroduzcas claves múltiples heredadas de episodio clínico.',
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
const VIEWER_CENSUS_EXTRA_RULE = {
  id: 'retired-legacy-markers',
  fix: 'viewer_census fue retirado de rules/, functions/, netlify/ y scripts/.',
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

const walk = (root, directory, pattern = SOURCE_FILE) =>
  fs.existsSync(directory)
    ? fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist') return [];
          return walk(root, absolute, pattern);
        }
        return entry.isFile() && pattern.test(entry.name) && !entry.name.endsWith('.d.ts')
          ? [path.relative(root, absolute).split(path.sep).join('/')]
          : [];
      })
    : [];

const collectExtraFiles = (root, relativePaths, pattern) =>
  relativePaths.flatMap(rel => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return [];
    const stat = fs.statSync(abs);
    if (stat.isFile()) return [rel];
    return stat.isDirectory() ? walk(root, abs, pattern) : [];
  });

export const checkSourcePatterns = (root = process.cwd()) => {
  const files = walk(root, path.join(root, 'src')).sort();
  const violations = [];
  for (const file of files) {
    const rules = RULES.filter(rule => rule.files(file));
    const checkFormatters = isProduction(file);
    if (rules.length === 0 && !checkFormatters) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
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
  for (const file of walk(root, path.join(root, 'functions', 'lib'), /\.(?:[cm]?js|ts)$/)) {
    if (isTestNamed(file)) continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    checkTimeFormatterCalls(file, source, violations);
    const amPm = /\b\d{1,2}:\d{2}\s*(?:AM|PM|a\.\s*m\.|p\.\s*m\.)\b|\b[ap]\.\s*m\./gi;
    for (const match of source.matchAll(amPm)) {
      const line = source.slice(0, match.index).split('\n').length;
      violations.push({ rule: TIME_24H_RULE, at: `${file}:${line}`, text: match[0].trim() });
    }
  }

  // Check non-src config/backend surfaces for retired viewer_census role alias.
  const viewerCensusFiles = collectExtraFiles(
    root,
    ['rules', 'firestore.rules', 'storage.rules', 'functions', 'netlify', 'scripts'],
    /\.(?:[jt]sx?|[cm]js|json|rules|md|ya?ml|html)$/
  );
  for (const file of viewerCensusFiles) {
    if (file === 'scripts/check-source-patterns.mjs') continue;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (source.includes('viewer_census')) {
      const line = source.slice(0, source.indexOf('viewer_census')).split('\n').length;
      violations.push({
        rule: VIEWER_CENSUS_EXTRA_RULE,
        at: `${file}:${line}`,
        text: 'viewer_census',
      });
    }
  }

  const emptyReads = checkEmptyOnFailureReads(root);

  if (violations.length === 0 && emptyReads.status === 0) {
    return {
      status: 0,
      stdout: `Source pattern checks passed (${RULES.length + 2} rules + empty-on-failure-reads, ${files.length} files).\n`,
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
    (emptyReads.status !== 0 ? emptyReads.stderr : '');

  return { status: 1, stdout: '', stderr, violations, fileCount: files.length };
};

if (Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkSourcePatterns(process.cwd());
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status);
}
