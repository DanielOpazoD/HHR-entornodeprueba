#!/usr/bin/env node

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const CONVENTIONAL_HEADER =
  /^(feat|fix|chore|refactor|docs|test|perf|ci|build|style|revert)(\([a-z0-9._/-]+\))?!?: \S.*$/;

const ALLOWED_SPECIAL_PREFIXES = ['Merge ', 'Revert "', 'fixup! ', 'squash! '];

export const validateCommitMessage = rawMessage => {
  const firstLine = String(rawMessage || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line.length > 0 && !line.startsWith('#'));

  if (!firstLine) {
    return {
      ok: false,
      reason: 'Empty commit message. Use Conventional Commits: "<type>(<scope>): <summary>".',
    };
  }

  if (ALLOWED_SPECIAL_PREFIXES.some(prefix => firstLine.startsWith(prefix))) {
    return { ok: true };
  }

  if (!CONVENTIONAL_HEADER.test(firstLine)) {
    return {
      ok: false,
      reason:
        `Invalid commit header "${firstLine}". ` +
        'Use Conventional Commits: "<type>(<scope>): <summary>" ' +
        '(types: feat, fix, chore, refactor, docs, test, perf, ci, build, style, revert).',
    };
  }

  return { ok: true };
};

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const messageFile = process.argv[2];
  if (!messageFile) {
    console.error('Usage: node scripts/check-commit-message.mjs <commit-msg-file>');
    process.exit(1);
  }
  const result = validateCommitMessage(fs.readFileSync(messageFile, 'utf8'));
  if (!result.ok) {
    console.error(`[commit-msg] ${result.reason}`);
    process.exit(1);
  }
}
