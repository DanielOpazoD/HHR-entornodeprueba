# CI Gates, Emuladores, Deploy y Release

Referencia operativa de ingeniería para los gates de [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml), emuladores locales, empaquetado Netlify y checklist de release.

## 1. Matriz de CI (`ci-summary`)

El único check requerido en `main` es **`ci-summary`**, que verifica fail-closed todos los gates aplicables según `ci-scope` (`scripts/resolve-ci-scope.mjs`):

| Gate                                                 | Cuándo corre                                           | Qué valida                                                                                                                                                                   |
| ---------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci-scope`                                           | Siempre                                                | Clasifica PRs solo-docs y cambios que tocan DICOM o rendimiento del censo (`scripts/resolve-ci-scope.mjs`).                                                                  |
| `quality-checks`                                     | Siempre (incluso PRs solo-docs)                        | `npm run check:quality`: boundaries de carpetas, ciclos, módulos inalcanzables, patrones de código, reloj clínico `Pacific/Easter`, higiene de repo, secretos y Node parity. |
| `quality-static`                                     | Código (`docs_only != true`)                           | `npm run lint` (`max-lines <= 600`), `npm run typecheck` y `npm run test:scripts` (`node --test scripts/tests/*.test.mjs`).                                                  |
| `unit` (4 shards)                                    | Código                                                 | `npm run test:ci:unit:shard` — suite unitaria Vitest particionada.                                                                                                           |
| `clinical-sync`                                      | Código                                                 | `npm run test:clinical-sync-simulator` — invariantes de cola offline/CAS/conflicto.                                                                                          |
| `rules-emulator`, `emulator-ui`, `accounts-emulator` | Código                                                 | Reglas Firestore/Storage + sync (`test:rules-and-sync:ci`, `test:storage-rules:ci`), sync UI y cuentas contra emuladores reales.                                             |
| `e2e-critical` (3 lanes)                             | Código                                                 | `npm run test:e2e:critical:ci`, flujo CUDYR y smoke de extensión Rayen en Chromium.                                                                                          |
| `build` + `preview-smoke (app)`                      | Código                                                 | `npm run build`, `npm run check:netlify-functions-bundle`, `npm run check:bundle-budget` (presupuestos + grafo de chunks) y smoke sobre `dist/`.                             |
| `preview-smoke-dicom` (3 lanes)                      | `push` o PR que toca radiología/DICOM/preview/build/CI | Lanes DICOM (`dicom-1`, `dicom-2`, `dicom-3`) sobre `dist/`; el estrés gráfico corre en nightly (`nightly-test-runtime.yml`).                                                |
| `census-startup-performance`                         | `push` o PR que toca censo/shell/storage/bundle/CI     | `npm run test:e2e:census-performance` (5 muestras en PR, 30 en `push`).                                                                                                      |
| `validated-functions-deployment`                     | Solo `push` a `main` tras `ci-summary` verde           | Despliega Cloud Functions Gen 2 solo si `function-deploy-scope` detecta cambios en `functions/` o contratos compartidos.                                                     |

**`main` hereda la corrida de la PR.** En un `push` a `main`, `ci-scope` salta los gates de prueba y compilación cuando la PR fusionada ya probó ese mismo árbol: el commit es la fusión de una sola PR hacia `main`, la cabeza de la PR contenía la punta anterior de `main`, el árbol es idéntico y la última corrida de `ci-cd` de esa cabeza terminó verde con `ci-summary` en éxito y declara, en el primer paso de `ci-scope`, que probó esa PR hacia `main`. `ci-summary` nombra la corrida heredada. Siempre corren `quality-checks`, `census-startup-performance` (30 muestras, si aplica) y el despliegue de Functions. `main` corre completo si cambian `package.json`, `package-lock.json`, `.npmrc` o `.github/` (así republica las cachés que usan las PR), y ante cualquier duda o error de consulta.

## 2. Verificación rápida antes de subir

```bash
npm run check:changed
npm run typecheck:local
npm run check:quality
npm run test:scripts
```

Para cierre de release: agregar `npm run build && npm run check:bundle-budget`, `npm run check:netlify-functions-bundle`, `npm run check:dependency-vulnerabilities` y `npm run test:e2e:clinical-visual-release` (verifica Censo, Documentos Clínicos, CUDYR, entrega médica y descargas Excel sin overflow).

## 3. Emuladores locales y rendimiento de arranque

- **Requisitos:** Node 22 (`.nvmrc`) y **Java 21+** (`brew install openjdk@21`; si falta en `PATH`, exportar `JAVA_HOME=/opt/homebrew/opt/openjdk@21` y `PATH="$JAVA_HOME/bin:$PATH"`).
- **Suite puntual en emulador (puertos aislados):**
  ```bash
  npm run test:emulator:file -- src/tests/emulator/cma-specialty-readback.emulator.test.ts -- --maxWorkers=2
  npm run test:emulator:file -- src/tests/emulator-ui/missingRemoteDay.emulator-ui.test.ts -- --maxWorkers=2
  ```
- **Paquete completo E2E críticos:** `bash scripts/run-e2e-critical-emulator-ci.sh`. Si `webServer` hace timeout en frío, precalentar una vez con `npm run dev -- --host 127.0.0.1 --port 3100` o revisar puertos ocupados (`lsof -i :3100` / `:4173`).
- **Presupuesto de arranque del censo (único pipeline canónico contra build de producción):**
  ```bash
  CENSUS_PERF_ENV=production CENSUS_PERF_SAMPLES=5 CENSUS_PERF_SMOKE=1 npm run test:e2e:census-performance
  ```
  Para simular el enlace de alta latencia de Rapa Nui (`150 ms` RTT, `10 Mbps` bajada / `2 Mbps` subida), agregar `CENSUS_PERF_NETWORK_PROFILE=rapa-nui`. Los umbrales viven en `scripts/config/flow-performance-budgets.json`.
  Para medir el ingreso con Auth y Firestore emulados se usa `CENSUS_PERF_NETWORK_PROFILE=rapa-nui npm run test:e2e:census-remote-performance`. El perfil se aplica antes de enfocar el formulario para incluir la precarga y se retira tras confirmar el censo y pintar la tabla. El JSON mide desde el clic en Ingresar y desglosa la espera desde el inicio de la suscripción hasta la confirmación de Firestore. Vite sirve el código en desarrollo y las funciones de cuentas se simulan. Compara solo mediciones del mismo entorno y perfil.

## 4. Qué hacer cuando falla un gate o deploy

- **`check:bundle-budget`:** ejecutar `npm run build && npm run check:bundle-budget`. Verificar que `exceljs` siga como `vendor/exceljs.bare.min.js` y que `heic2any`, `pdfjs-dist`, `pdf-lib`, `jspdf` y DICOM permanezcan fuera del precache y de `app-authenticated-shell`. Cortar imports estáticos antes de subir presupuestos.
- **`check:folder-dependencies` / ESLint `max-lines`:** respetar `scripts/folder-dependency-matrix.json`, 0 ciclos, módulos alcanzables y `<= 600` líneas por módulo productivo.
- **`check:repo-hygiene`:** verifica aislamiento de `apps/horas-extras`, techo de `AGENTS.md`, higiene git y paridad de Node 22 entre `.nvmrc`, `package.json`, `netlify.toml` y `functions/package.json`.
- **`check:netlify-functions-bundle` y deploy Netlify:**
  - Compila y valida carga ESM de las 4 funciones auxiliares en `netlify/functions/` (`firebase-config`, `operational-telemetry`, `operational-telemetry-retry`, `eloisa-drift-alert`); los flujos clínicos autenticados corren en Cloud Functions Gen 2 (`southamerica-west1`).
  - No importar runtime de `firebase-functions` desde `netlify/functions`; declarar externos solo en `netlify.toml > external_node_modules`.
  - Si Netlify falla **antes** del build en `/.netlify/plugins/` con `ENOTFOUND`, desactivar el Build Plugin remoto en **Site configuration → Build & deploy → Build plugins** y hacer **Clear cache and deploy site**.
- **`check:dependency-vulnerabilities` (CA/TLS local):** exige `0 high` y `0 critical` en raíz, `functions/` y `apps/horas-extras/`. Ante fallo de certificado corporativo en local usar `NODE_OPTIONS=--use-system-ca npm run check:dependency-vulnerabilities` (nunca `strict-ssl false` ni `NODE_TLS_REJECT_UNAUTHORIZED=0`), o validar el workflow `Security Audit / dependency-vulnerabilities` en GitHub Actions para el mismo SHA.
- **Despliegue de Functions tras `ci-summary`:** si falla `validated-functions-deployment`, revisar el log de `scripts/capture-firebase-functions-list.mjs` y relanzar `deploy-functions.yml` vía `workflow_dispatch` sobre el mismo SHA.
