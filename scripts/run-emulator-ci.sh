#!/usr/bin/env bash
set -euo pipefail

profile="${1:-}"
if [ -z "$profile" ]; then
  echo "Usage: bash scripts/run-emulator-ci.sh <firestore-rules|storage-rules|clinical-visual-release|e2e-clinical-stability|census-visual-nightly|cudyr-flow>" >&2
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
  *)
    echo "[run-emulator-ci] Unknown profile: $profile" >&2
    exit 1
    ;;
esac
