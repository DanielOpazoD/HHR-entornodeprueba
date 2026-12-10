#!/usr/bin/env bash
set -euo pipefail

profile="${1:-}"
if [ -z "$profile" ]; then
  echo "Usage: bash scripts/run-emulator-ci.sh <firestore-rules|storage-rules|all-rules|rules-and-sync|clinical-visual-release|e2e-clinical-stability|census-visual-nightly|cudyr-flow|nursing-accounts|census-remote-performance>" >&2
  exit 1
fi

source "$(dirname "$0")/lib/firebase-emulator-ci.sh"

ensure_java_available

case "$profile" in
  firestore-rules)
    run_firestore_emulator_exec "npm run test:rules"
    ;;
  storage-rules)
    run_storage_emulator_exec "npm run test:storage-rules -- --reporter=default --reporter=json --outputFile=reports/execution/storage.raw.json"
    ;;
  all-rules)
    run_storage_emulator_exec "npm run test:rules && npm run test:storage-rules -- --reporter=default --reporter=json --outputFile=reports/execution/storage.raw.json"
    ;;
  rules-and-sync)
    run_storage_emulator_exec "npm run test:rules && npm run test:storage-rules -- --reporter=default --reporter=json --outputFile=reports/execution/storage.raw.json && npm run test:emulator:sync"
    ;;
  clinical-visual-release)
    unset NO_COLOR || true
    export PLAYWRIGHT_JSON_OUTPUT="${PLAYWRIGHT_JSON_OUTPUT:-reports/e2e/clinical-visual-release-report.json}"
    run_firestore_emulator_exec "npx playwright test -c playwright.emulator-critical.config.ts e2e/clinical-release-visual-smoke.spec.ts --project=chromium"
    ;;
  e2e-clinical-stability)
    unset NO_COLOR || true
    export PLAYWRIGHT_JSON_OUTPUT="${PLAYWRIGHT_JSON_OUTPUT:-reports/e2e/clinical-stability-report.json}"
    mkdir -p "$(dirname "$PLAYWRIGHT_JSON_OUTPUT")"
    run_firestore_emulator_exec "npm run test:e2e:clinical-stability"
    ;;
  census-visual-nightly)
    # Census and clinical explorer layout checks against the production build (vite preview),
    # the way the hospital's 13-inch screens see it. Runs nightly; PRs keep the faster lanes.
    unset NO_COLOR || true
    export PLAYWRIGHT_USE_PREVIEW=1
    export PLAYWRIGHT_JSON_OUTPUT="${PLAYWRIGHT_JSON_OUTPUT:-reports/e2e/census-visual-nightly-report.json}"
    export CENSUS_VISUAL_OUTPUT_DIR="${CENSUS_VISUAL_OUTPUT_DIR:-reports/e2e/census-visual}"
    mkdir -p "$(dirname "$PLAYWRIGHT_JSON_OUTPUT")" "$CENSUS_VISUAL_OUTPUT_DIR"
    run_firestore_emulator_exec "npx playwright test -c playwright.emulator-critical.config.ts e2e/census-13-inch-visual.spec.ts e2e/clinical-explorer-visual.spec.ts e2e/clinical-explorer-history.spec.ts --project=chromium"
    ;;
  cudyr-flow)
    unset NO_COLOR || true
    export NO_UPDATE_NOTIFIER=1
    export PLAYWRIGHT_JSON_OUTPUT="${PLAYWRIGHT_JSON_OUTPUT:-reports/e2e/cudyr-playwright-report.json}"
    export PLAYWRIGHT_HTML_OUTPUT_DIR="playwright-report/cudyr"
    export FIRESTORE_EMULATOR_HOST
    FIRESTORE_EMULATOR_HOST="$(resolve_firestore_emulator_host)"
    mkdir -p "$(dirname "$PLAYWRIGHT_JSON_OUTPUT")"
    cudyr_config="$(mktemp "${TMPDIR:-/tmp}/hhr-cudyr-emulator.XXXXXX")"
    trap 'rm -f "$cudyr_config"' EXIT
    write_firestore_emulator_config "$cudyr_config" "$FIRESTORE_EMULATOR_HOST"
    firebase_bin="$(resolve_local_firebasetools)"
    "$firebase_bin" --project demo-hhr-e2e emulators:exec --config "$cudyr_config" --only firestore "npm run test:e2e:cudyr-flow"
    ;;
  nursing-accounts)
    firebase_bin="$(resolve_local_firebasetools)"
    config="$(mktemp "${TMPDIR:-/tmp}/hhr-nursing-emulator.XXXXXX")"
    trap 'rm -f "$config"' EXIT
    node --input-type=module - "$config" <<'NODE'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { pickEmulatorPorts } = await import(pathToFileURL(path.resolve('scripts/lib/emulatorPorts.mjs')).href);
const emulators = { ui: { enabled: false }, singleProjectMode: true };
const ports = await pickEmulatorPorts(['auth', 'firestore', 'storage', 'hub', 'logging']);
for (const [name, port] of Object.entries(ports)) emulators[name] = { host: '127.0.0.1', port };
fs.writeFileSync(process.argv[2], JSON.stringify({ firestore: { rules: path.resolve('firestore.rules') }, storage: { rules: path.resolve('storage.rules') }, emulators }));
NODE
    "$firebase_bin" emulators:exec --config "$config" --project demo-hhr-nursing-accounts --only auth,firestore,storage \
      'EMULATOR_SUITE=accounts npx vitest run -c vitest.emulator.config.ts src/tests/emulator/nursing-handoff-device.emulator.test.ts --maxWorkers=1 && EMULATOR_SUITE=accounts npx vitest run -c vitest.emulator.config.ts src/tests/emulator/nursing-accounts.emulator.test.ts --maxWorkers=1 && npx playwright test -c playwright.accounts.config.ts'
    ;;
  census-remote-performance)
    firebase_bin="$(resolve_local_firebasetools)"
    export FIRESTORE_EMULATOR_HOST="$(resolve_firestore_emulator_host)"
    auth_host="${FIREBASE_AUTH_EMULATOR_HOST:-127.0.0.1:19099}"
    auth_port="${auth_host##*:}"
    if [[ ! "$FIRESTORE_EMULATOR_HOST" =~ ^(127\.0\.0\.1|localhost):[0-9]+$ ]] ||
       [[ ! "$auth_host" =~ ^(127\.0\.0\.1|localhost):[0-9]+$ ]]; then
      echo 'This measurement requires loopback-only emulator endpoints.' >&2
      exit 1
    fi
    if [[ ! "$auth_port" =~ ^[0-9]+$ ]] || ! is_tcp_port_available "$auth_port"; then
      echo "Auth emulator port is unavailable: $auth_host" >&2
      exit 1
    fi
    export FIREBASE_AUTH_EMULATOR_HOST="$auth_host"
    export VITE_AUTH_EMULATOR_HOST="http://$auth_host"
    export VITE_FIRESTORE_EMULATOR_HOST="$FIRESTORE_EMULATOR_HOST"
    export PLAYWRIGHT_WEB_SERVER_PORT="${PLAYWRIGHT_WEB_SERVER_PORT:-4319}"
    export PLAYWRIGHT_FORCE_FRESH_SERVER=1
    export PLAYWRIGHT_JSON_OUTPUT="${PLAYWRIGHT_JSON_OUTPUT:-reports/e2e/census-remote-performance.json}"
    export NO_UPDATE_NOTIFIER=1
    mkdir -p "$(dirname "$PLAYWRIGHT_JSON_OUTPUT")"
    config_path="$(mktemp "${TMPDIR:-/tmp}/hhr-census-remote-perf.XXXXXX")"
    trap 'rm -f "$config_path"' EXIT
    write_firestore_emulator_config "$config_path" "$FIRESTORE_EMULATOR_HOST"
    node - "$config_path" "$auth_host" <<'NODE'
const fs = require('node:fs');
const [configPath, authHost] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const [host, port] = authHost.split(':');
if (!host || !Number.isInteger(Number(port))) throw new Error('Invalid auth emulator host');
config.emulators.auth = { host, port: Number(port) };
config.emulators.ui = { enabled: false };
fs.writeFileSync(configPath, JSON.stringify(config));
NODE
    "$firebase_bin" emulators:exec --project demo-hhr-e2e --config "$config_path" \
      --only auth,firestore \
      'npx playwright test -c playwright.emulator-critical.config.ts e2e/census-remote-performance.spec.ts --project=chromium'
    ;;
  *)
    echo "[run-emulator-ci] Unknown profile: $profile" >&2
    exit 1
    ;;
esac
