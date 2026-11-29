import fs from 'node:fs';
import path from 'node:path';

const THRESHOLDS_PATH = path.join('scripts', 'config', 'critical-coverage-thresholds.json');

const readThresholds = root => {
  const raw = fs.readFileSync(path.join(root, THRESHOLDS_PATH), 'utf8');
  const parsed = JSON.parse(raw);
  return parsed.zones && typeof parsed.zones === 'object' ? parsed.zones : {};
};

const normalizeSourceEntries = (zoneKey, config) => {
  const configuredSources = Array.isArray(config.sources) ? config.sources : [zoneKey];
  return [
    ...new Set(configuredSources.filter(source => typeof source === 'string' && source.trim())),
  ];
};

export const normalizeTestEntries = value => {
  const configuredTests = Array.isArray(value) ? value : [value];
  return [...new Set(configuredTests.filter(test => typeof test === 'string' && test.trim()))];
};

export const loadCriticalCoverageConfig = root => {
  const zones = readThresholds(root);

  return Object.entries(zones).map(([zoneKey, config]) => ({
    root: zoneKey,
    label: config.label || zoneKey,
    tests: config.tests,
    coverageTests: normalizeTestEntries(config.coverageTests ?? config.tests),
    sources: normalizeSourceEntries(zoneKey, config),
    coverageBaseline: {
      lines: Number(config.coverageBaseline?.lines || 0),
      functions: Number(config.coverageBaseline?.functions || 0),
      branches: Number(config.coverageBaseline?.branches || 0),
    },
  }));
};

export const getCriticalCoverageTestTargets = root => {
  const zones = loadCriticalCoverageConfig(root);
  return [...new Set(zones.flatMap(zone => zone.coverageTests))].sort((left, right) =>
    left.localeCompare(right)
  );
};
