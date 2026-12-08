import fs, { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// One module owns cross-feature imports (matrix + ports) and external public-surface imports.
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC = path.join(ROOT, 'src');
const FEATURE_MATRIX = JSON.parse(
  readFileSync(new URL('../../feature-dependency-matrix.json', import.meta.url), 'utf8')
);
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'];

const featurePublicPaths = feature => [
  ...FEATURE_MATRIX.publicImportPatterns.map(pattern => pattern.replace('{feature}', feature)),
  ...(FEATURE_MATRIX.publicModulesByFeature[feature] ?? []),
];
const featureOf = importer => importer.match(/^src\/features\/([^/]+)\//)?.[1];

const resolveLocalFile = (importer, raw) => {
  if (!raw.startsWith('@/') && !raw.startsWith('.')) return null;
  const base = raw.startsWith('@/')
    ? path.join(SRC, raw.slice(2))
    : path.resolve(ROOT, path.dirname(importer), raw);
  const candidates = path.extname(base)
    ? [base]
    : [
        ...RESOLVE_EXTENSIONS.map(extension => `${base}${extension}`),
        ...RESOLVE_EXTENSIONS.map(extension => path.join(base, `index${extension}`)),
      ];
  return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
};

export const featureBoundaryRule = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { checkDynamicImports: { type: 'boolean' }, checkPorts: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      port: 'Accede a «{{target}}» por su puerto de aplicación.',
      dependency:
        '«{{from}}» no depende de «{{to}}» en scripts/feature-dependency-matrix.json. Agrega la dependencia allí o resuelve la necesidad en otra capa.',
      public: '{{target}}: Importa «{{to}}» por su superficie pública: {{paths}}.',
    },
  },
  create(context) {
    const importer = path.relative(ROOT, context.filename).split(path.sep).join('/');
    const from = featureOf(importer);
    const check = source => {
      if (!source || typeof source.value !== 'string') return;
      const raw = source.value;
      const target = raw.startsWith('.')
        ? path.posix
            .normalize(path.posix.join(path.posix.dirname(importer), raw))
            .replace(/^src\/features\//, '@/features/')
        : raw;
      const service = (
        raw.startsWith('.')
          ? path.posix.normalize(path.posix.join(path.posix.dirname(importer), raw))
          : raw.replace(/^@\//, 'src/')
      ).replace(/\.[cm]?[jt]sx?$/, '');
      if (
        context.options[0]?.checkPorts &&
        [
          'src/services/repositories/ClinicalDocumentRepository',
          'src/services/integrations/censusEmailService',
        ].includes(service)
      )
        context.report({ node: source, messageId: 'port', data: { target: raw } });
      if (!from || !target.startsWith('@/features/')) return;
      const to = target.slice('@/features/'.length).split('/')[0];
      if (to === from) return;
      const allowed = FEATURE_MATRIX.features[from]?.includes(to);
      if (allowed && featurePublicPaths(to).includes(target)) return;
      context.report({
        node: source,
        messageId: allowed ? 'public' : 'dependency',
        data: { from, to, target: raw, paths: featurePublicPaths(to).join(', ') },
      });
    };
    return {
      ImportDeclaration: node => check(node.source),
      ExportNamedDeclaration: node => check(node.source),
      ExportAllDeclaration: node => check(node.source),
      ImportExpression: node => {
        if (context.options[0]?.checkDynamicImports !== false) check(node.source);
      },
      TSImportEqualsDeclaration: node => check(node.moduleReference.expression),
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
          check(node.arguments[0]);
        }
      },
    };
  },
};

export const publicImportBoundaryRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      public:
        'Importa «{{target}}» por la superficie pública de «{{feature}}»: {{paths}}. Fuera de las features, si una capa general puede depender de una feature lo decide npm run check:folder-dependencies.',
    },
  },
  create(context) {
    const importer = path.relative(ROOT, context.filename).split(path.sep).join('/');
    if (['.test.', '.spec.', '.stories.'].some(marker => importer.includes(marker))) return {};
    if (importer.includes('/tests/')) return {};
    const check = node => {
      if (typeof node?.value !== 'string') return;
      const target = node.value;
      const resolved = resolveLocalFile(importer, target);
      if (!resolved) return;
      const relative = path.relative(SRC, resolved).split(path.sep).join('/');
      const feature = relative.match(/^features\/([^/]+)\//)?.[1];
      if (!feature || importer.startsWith(`src/features/${feature}/`)) return;
      const publicPaths = featurePublicPaths(feature);
      if (publicPaths.includes(target)) return;
      context.report({
        node,
        messageId: 'public',
        data: { target, feature, paths: publicPaths.join(', ') },
      });
    };
    return {
      ImportDeclaration: node => check(node.source),
      ExportNamedDeclaration: node => check(node.source),
      ExportAllDeclaration: node => check(node.source),
      ImportExpression: node => check(node.source),
    };
  },
};
