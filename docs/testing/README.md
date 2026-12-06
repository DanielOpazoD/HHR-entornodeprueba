# Guía de Testing - Hospital Hanga Roa

Este documento resume cómo se valida el repo hoy, con gates por capas en CI y comandos focales en local.

## 1. Capas de prueba

### Unitarias y de integración (`src/tests/`)

Cubren hooks, controllers, casos de uso, repositorios, contratos runtime, Cloud Functions y flujos integrados de negocio.

- **Suites puras en Node (`// @vitest-environment node`):** usar esta directiva solo en suites cuyo sujeto y aserciones no dependan de comportamiento del DOM ni navegador. Mantener tests de componentes, hooks y runtime browser en `jsdom` o Playwright sin agregar shims artificiales del DOM.

### Reglas y emulador

Validan seguridad Firestore/Storage, sincronización multi-dispositivo y cuentas individuales contra emuladores locales.

### E2E (`e2e/`)

Playwright cubre auth, startup, módulos críticos, preview de producción y regresiones visuales/operativas.

## 2. Comandos vigentes

| Comando                                 | Descripción                                                                                                               |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `npm run check:changed`                 | Controles formales sobre lo cambiado antes de subir (`pre-push`)                                                          |
| `npm run test:changed`                  | Pruebas unitarias que alcanzan lo cambiado                                                                                |
| `npm run check:quality`                 | Agregador de los 18 guardrails estáticos (arquitectura, patrones, boundaries, ciclos, tamaño, reloj, seguridad, runbooks) |
| `npm run test:ci:unit`                  | Suite unitaria/integración de CI sin reglas ni emulador                                                                   |
| `npm run test:unit:critical`            | Unión deduplicada de `test:risk:auth`, `test:risk:admin-health` y `test:risk:platform`                                    |
| `npm run test:smoke:critical-runtime`   | Smoke pack curado (`cold boot`, `login`, `offline -> online`, `sync conflict`, `export`, `clinical-documents`)            |
| `npm run test:clinical-sync-simulator`  | Simulador determinista de concurrencia clínica y replay offline                                                           |
| `npm run test:sync-lifecycle`           | Regresión de ciclo de vida de sincronización y reconciliación CUDYR/Eloísa                                                |
| `npm run test:rules:ci`                 | Reglas Firestore en emulador                                                                                              |
| `npm run test:storage-rules:ci`         | Reglas Storage en emulador                                                                                                |
| `npm run test:emulator:sync:ci`         | Suites de emulador sync y UI                                                                                              |
| `npm run test:emulator:file -- <ruta>`  | Ejecuta un archivo de prueba contra un emulador Firestore aislado                                                         |
| `npm run test:accounts:emulator:ci`     | Cuentas individuales y dispositivo de entrega contra emuladores Auth/Firestore/Storage                                    |
| `npm run test:e2e:critical:ci`          | E2E críticos sobre emulador y presupuesto de performance de arranque                                                      |
| `npm run test:e2e:flow-performance`     | Budgets de performance por flujo (`login`, `auth`, `censo visible`, `censo record-ready`, `clinical-documents`, `backup`) |
| `npm run check:flow-performance-budget` | Verifica el reporte de budgets contra `scripts/config/flow-performance-budgets.json`                                      |
| `npm run check:test-governance`         | Verifica marcadores `skip`/`only` y balance de los 4 shards unitarios (`scripts/config/unit-shard-balance.json`)          |
| `npm run test:scripts`                  | Pruebas unitarias en Node para scripts de tooling (`scripts/tests/*.test.mjs`)                                            |

### Selección rápida antes del PR

La matriz canónica de alcances automáticos (`docs-only`, `functions-only`, `tooling-only` y `full`) y los gates exactos viven en
[CI Gates and Failure Runbooks](../CI_GATES_AND_FAILURE_RUNBOOKS.md#alcance-automático-de-ci-en-pull-requests).

Para reproducir localmente el gate `functions-only`, usar Node.js 22 y ejecutar:

```bash
npm ci
npm ci --prefix functions
npx vitest run src/tests/functions \
  src/tests/build/functionDeploymentSupport.test.ts
npm run check:serverless-runtime-governance
npm --prefix functions run check:clinical-pdf-runtime
```

## 3. Criterio práctico

1. Durante la edición, ejecutar pruebas focalizadas del módulo tocado o `npm run test:changed`.
2. Antes de subir, ejecutar `npm run check:changed` (también corre en `pre-push`).
3. Si el cambio toca reglas Firestore/Storage o emulador, correr el archivo puntual con `npm run test:emulator:file -- <ruta>` o `npm run test:rules:ci`.
4. Dejar que CI del SHA final (`ci-summary`) acredite la matriz completa (`quality-static`, `unit-risk`, `build-budget`, `preview-smoke-lanes`, emuladores y `e2e-critical`).

## 4. Buenas prácticas

1. Usar mocks compartidos de `src/tests/setup.ts` cuando exista una variante oficial.
2. Evitar `any` en tests; preferir fixtures tipadas y `ApplicationOutcome` explícito. Para `DailyRecord` y pacientes reutilizar `DataFactory` de `src/tests/factories/DataFactory.ts` antes de crear otro builder o forzar `as unknown as DailyRecord`. Sobrescribir `beds: {}` cuando el escenario requiere un censo vacío y preservar explícitamente ausencias relevantes (por ejemplo, UPC heredado sin checklist).
3. Si aparece una falla E2E, migrar el spec a contratos estables (`data-testid`, ready states, errores visibles) antes de relajar assertions.
4. Si cambia el estándar operativo o los gates, actualizar [docs/CI_GATES_AND_FAILURE_RUNBOOKS.md](../CI_GATES_AND_FAILURE_RUNBOOKS.md).
