import { execFileSync } from 'node:child_process';

export const OWNER_PROTECTED_FILES_CONFIG = 'scripts/config/owner-protected-files.json';

/** Formularios/ and Hospital Salvador/: never deleted, so every file there is in the inventory. */
const isNeverDeletePath = file =>
  file.startsWith('Formularios/') || file.startsWith('Hospital Salvador/');

/** Tracked path → blob id, from the git index (`git ls-files -s -z`). */
export const readTrackedBlobs = (cwd = process.cwd()) =>
  new Map(
    execFileSync('git', ['ls-files', '-s', '-z'], { cwd, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
      .map(entry => {
        const [meta, file] = entry.split('\t');
        return [file, meta.split(' ')[1]];
      })
  );

/**
 * AGENTS.md: Formularios/ and Hospital Salvador/ are never deleted.
 */
export const findOwnerProtectedFileChanges = (config, trackedBlobs) => {
  const failures = [];
  const neverDelete = new Set(config.neverDelete ?? []);
  for (const file of neverDelete) {
    if (!trackedBlobs.has(file)) {
      failures.push(
        `${file} ya no está en el repositorio. AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: restáuralo con git checkout origin/main -- "${file}".`
      );
    }
  }
  // A new form joins the inventory in the same change, so a later deletion is caught too.
  for (const file of trackedBlobs.keys()) {
    if (isNeverDeletePath(file) && !neverDelete.has(file)) {
      failures.push(
        `${file} es nuevo y AGENTS.md prohíbe borrar Formularios/ y Hospital Salvador/: agrega "${file}" a neverDelete en ${OWNER_PROTECTED_FILES_CONFIG}.`
      );
    }
  }
  return failures;
};
