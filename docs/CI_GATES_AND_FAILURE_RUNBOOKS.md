# CI Gates, Guardrails y Recuperación

Referencia operativa de los gates activos en [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml). Las reglas de dominio, capas y scripts de validación viven en `src/domain/`, `scripts/folder-dependency-matrix.json` y `package.json`.

## 1. Matriz de CI (`ci-summary`)

El único check requerido en la rama `main` es **`ci-summary`** (`ci-strict-summary`), que verifica fail-closed todos los gates aplicables según `ci-scope` (`scripts/resolve-ci-scope.mjs`):

| Gate                                                 | Cuándo corre                                           | Qué valida                                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci-scope`                                           | Siempre                                                | Clasifica PRs y `push` solo-documentación y cambios que tocan DICOM o rendimiento del censo (`scripts/resolve-ci-scope.mjs`).                                                         |
| `quality-checks`                                     | Siempre (incluso PRs solo-docs)                        | `npm run check:quality`: boundaries de carpetas, ciclos, módulos inalcanzables, patrones de código, reloj clínico, higiene de repo, secretos, paridad serverless y runbooks.          |
| `quality-static`                                     | Código (`docs_only != true`)                           | `npm run lint` (incluye `max-lines` `≤ 600` LOC, modifiers de test y resultados de auditoría), `npm run typecheck` y `npm run test:scripts` (`node --test scripts/tests/*.test.mjs`). |
| `unit` (4 shards)                                    | Código                                                 | `npm run test:ci:unit:shard` — suite unitaria Vitest particionada.                                                                                                                    |
| `clinical-sync`                                      | Código                                                 | `npm run test:clinical-sync-simulator` — invariantes de cola offline/CAS/conflicto.                                                                                                   |
| `rules-emulator`, `emulator-ui`, `accounts-emulator` | Código                                                 | Reglas Firestore/Storage + sync (`npm run test:rules-and-sync:ci`, `npm run test:storage-rules:ci`), sync UI y cuentas individuales contra emuladores reales.                         |
| `e2e-critical` (3 lanes)                             | Código                                                 | `npm run test:e2e:critical:ci`, flujo CUDYR y smoke de extensión Rayen en Chromium.                                                                                                   |
| `build` + `preview-smoke (app)`                      | Código                                                 | `npm run build`, `npm run check:netlify-functions-bundle`, `npm run check:bundle-budget` (presupuestos y grafo de chunks) y smoke sobre `dist/`.                                      |
| `preview-smoke-dicom` (3 lanes)                      | `push` o PR que toca radiología/DICOM/preview/build/CI | Lanes DICOM (`dicom-1`, `dicom-2`, `dicom-3`) sobre `dist/`; el estrés gráfico corre en nightly (`nightly-test-runtime.yml`).                                                         |
| `census-startup-performance`                         | `push` o PR que toca censo/shell/storage/bundle/CI     | `npm run test:e2e:census-performance` (5 muestras en PR, 30 en `push`).                                                                                                               |
| `validated-functions-deployment`                     | Solo `push` a `main` tras `ci-summary` verde           | Despliega Cloud Functions Gen 2 solo si `function-deploy-scope` detecta cambios en `functions/` o contratos compartidos.                                                              |

## 2. Verificación rápida antes de subir

```bash
npm run check:changed
npm run typecheck:local
npm run check:quality
npm run test:scripts
```

Para pruebas puntuales en local: `npx vitest run <ruta>` o `npm run test:emulator:file -- <ruta>` para suites que requieren emulador Firestore (puertos aislados).

## 3. Qué hacer cuando falla un gate

- **`check:bundle-budget`:** ejecutar `npm run build && npm run check:bundle-budget` (evalúa presupuestos y grafo de chunks). Revisar qué módulo entró en el grafo estático inicial o superó su techo en `scripts/config/bundle-budget.json`. Si falla solo en local por artefactos viejos, limpiar `dist/` y recompilar.
- **`check:folder-dependencies` / ESLint `max-lines`:** respetar las direcciones de capa en `scripts/folder-dependency-matrix.json`, mantener 0 ciclos de importación, dependencias declaradas y módulos alcanzables, y el límite duro de 600 líneas por módulo productivo (enforced por `npm run lint`).
- **`check:repo-hygiene`:** verifica higiene del repositorio, paridad de versión mayor de Node (`.nvmrc`, `package.json`, `netlify.toml`, `functions/package.json`), enlaces locales en documentos indexados por [DOCUMENTATION_MAP.md](./DOCUMENTATION_MAP.md) y comandos `npm run` existentes en `docs/**/*.md`.
- **`check:dependency-vulnerabilities` (y recuperación de CA local):** exige `0 high` y `0 critical` en raíz, `functions/` y `apps/horas-extras/`. Si falla localmente por certificado corporativo/proxy al consultar el registry npm, configurar la CA del sistema y reejecutar con `NODE_OPTIONS=--use-system-ca npm run check:dependency-vulnerabilities` (o definir `npm_config_cafile`).
- **`test:rules:ci` / `test:emulator:sync:ci` / `e2e-critical`:** reproducir con `npm run test:emulator:file -- <spec>` o ver [RUNBOOK_LOCAL_E2E_EMULATOR.md](./RUNBOOK_LOCAL_E2E_EMULATOR.md). Si el emulador tarda localmente pero pasa en CI, revisar puertos ocupados o procesos Java huérfanos.
- **`ci:preview-smoke:built` / instalación de Chromium:** el instalador `.github/actions/setup-ci-chromium/install-chromium.sh` reintenta una vez aislando repositorios apt de terceros y guarda paquetes `.deb` en caché; sus invariantes se prueban en `scripts/tests/ci-chromium-install.test.mjs`.
- **Despliegue de Functions tras `ci-summary`:** si falla `validated-functions-deployment`, revisar el log de `scripts/capture-firebase-functions-list.mjs` y relanzar `deploy-functions.yml` vía `workflow_dispatch` sobre el mismo SHA (no hace falta repetir `ci-summary`).
