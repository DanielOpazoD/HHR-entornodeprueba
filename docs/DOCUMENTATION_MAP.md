# Documentation Map

Índice operativo único del repositorio. `npm run check:operational-runbooks` valida que todo `RUNBOOK_*.md` esté indexado aquí y que los enlaces locales y comandos `npm run` existan.

Las reglas de arquitectura, capas, reloj clínico, acceso y dominio viven en código ejecutable, tipos, ESLint, scripts (`scripts/check-*.mjs`) y pruebas (`src/tests/`).

## Raíz

- [README.md](../README.md)
- [AGENTS.md](../AGENTS.md) — reglas irreducibles para agentes (cargado por [CLAUDE.md](../CLAUDE.md))
- [CHANGELOG.md](../CHANGELOG.md)

## Contratos y guías operativas

- Contratos serverless: `src/shared/contracts/serverless.ts` (paridad de runtime Node y endpoints retirados verificados por `npm run check:serverless-runtime-governance`)
- [CI_GATES_AND_FAILURE_RUNBOOKS.md](CI_GATES_AND_FAILURE_RUNBOOKS.md) — gates de CI, guardrails de calidad y recuperación
- [GUIA_TURNO_ENFERMERIA.md](GUIA_TURNO_ENFERMERIA.md) — guía de una página para enfermería en el computador compartido

## Runbooks

- [RUNBOOK_AUTH_ACCESS_INCIDENTS](RUNBOOK_AUTH_ACCESS_INCIDENTS.md) — incidentes de acceso de usuario
- [RUNBOOK_SECRET_ROTATION](RUNBOOK_SECRET_ROTATION.md) — inventario único y rotación de credenciales
- [RUNBOOK_SYNC_RESILIENCE](RUNBOOK_SYNC_RESILIENCE.md) — sync, cola, autoridad de escritura, pestañas inactivas y recuperación offline
- [RUNBOOK_SUPPORT_OPERATIONS](RUNBOOK_SUPPORT_OPERATIONS.md) — soporte técnico general y rutina diaria de `System Health`
- [RUNBOOK_AI_PROVIDER_OPERATIONS](RUNBOOK_AI_PROVIDER_OPERATIONS.md) — providers AI (Gemini/OpenAI/Anthropic)
- [RUNBOOK_OPERATIONAL_BUDGETS](RUNBOOK_OPERATIONAL_BUDGETS.md) — presupuestos operacionales
- [RUNBOOK_DAILY_CENSUS_RECOVERY](RUNBOOK_DAILY_CENSUS_RECOVERY.md) — recuperación de altas, movimientos, tombstones y conflictos del censo diario
- [RUNBOOK_DAILY_RECORD_RESTORE](RUNBOOK_DAILY_RECORD_RESTORE.md) — restaurar un día del censo a un momento anterior (PITR)
- [RUNBOOK_LABORATORY_SYSLAB_ISSUES](RUNBOOK_LABORATORY_SYSLAB_ISSUES.md) — incidentes del puente Syslab / laboratorio
- [RUNBOOK_NETLIFY_SERVERLESS_DEPLOY](RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md) — deploy y bundling de `netlify/functions`
- [RUNBOOK_PRESCRIPTIONS_BACKUP](RUNBOOK_PRESCRIPTIONS_BACKUP.md) — respaldo mensual y eliminación manual de recetas
- [RUNBOOK_PROFESSIONAL_RELEASE_CHECK](RUNBOOK_PROFESSIONAL_RELEASE_CHECK.md) — verificación previa a release
- [RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH](RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH.md) — enriquecimiento clínico Rayen
- [RUNBOOK_LOCAL_E2E_EMULATOR](RUNBOOK_LOCAL_E2E_EMULATOR.md) — correr E2E con emulador Firestore en local

## Arranque rápido por escenario

| Escenario                                                                      | Abrir en orden                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acceso, login o permisos                                                       | `src/shared/access/roleAccessMatrix.ts`, [RUNBOOK_AUTH_ACCESS_INCIDENTS.md](RUNBOOK_AUTH_ACCESS_INCIDENTS.md), [RUNBOOK_SECRET_ROTATION.md](RUNBOOK_SECRET_ROTATION.md)                                                                                          |
| Sync, IndexedDB, outbox, conflictos o degradación                              | [RUNBOOK_SYNC_RESILIENCE.md](RUNBOOK_SYNC_RESILIENCE.md), [RUNBOOK_DAILY_CENSUS_RECOVERY.md](RUNBOOK_DAILY_CENSUS_RECOVERY.md), [RUNBOOK_SUPPORT_OPERATIONS.md](RUNBOOK_SUPPORT_OPERATIONS.md), [RUNBOOK_OPERATIONAL_BUDGETS.md](RUNBOOK_OPERATIONAL_BUDGETS.md) |
| Restaurar un día o recuperar la base completa                                  | [RUNBOOK_DAILY_RECORD_RESTORE.md](RUNBOOK_DAILY_RECORD_RESTORE.md)                                                                                                                                                                                               |
| Reglas Firestore/Storage (`firestore.rules`, `storage.rules`, `firebase.json`) | `npm run check:security`, `npm run test:rules:ci`, [RUNBOOK_SYNC_RESILIENCE.md](RUNBOOK_SYNC_RESILIENCE.md)                                                                                                                                                      |
| Deploy Netlify, bundling o Functions                                           | [RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md](RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md), [CI_GATES_AND_FAILURE_RUNBOOKS.md](CI_GATES_AND_FAILURE_RUNBOOKS.md)                                                                                                               |
| Recetas, respaldo mensual o eliminación manual                                 | [RUNBOOK_PRESCRIPTIONS_BACKUP.md](RUNBOOK_PRESCRIPTIONS_BACKUP.md)                                                                                                                                                                                               |
| Operación AI, integraciones externas y secretos                                | [RUNBOOK_AI_PROVIDER_OPERATIONS.md](RUNBOOK_AI_PROVIDER_OPERATIONS.md), [RUNBOOK_SECRET_ROTATION.md](RUNBOOK_SECRET_ROTATION.md)                                                                                                                                 |
| Release, gates de CI o E2E con emulador                                        | [CI_GATES_AND_FAILURE_RUNBOOKS.md](CI_GATES_AND_FAILURE_RUNBOOKS.md), [RUNBOOK_LOCAL_E2E_EMULATOR.md](RUNBOOK_LOCAL_E2E_EMULATOR.md), [RUNBOOK_PROFESSIONAL_RELEASE_CHECK.md](RUNBOOK_PROFESSIONAL_RELEASE_CHECK.md)                                             |
