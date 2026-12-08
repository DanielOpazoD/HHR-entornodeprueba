# Documentation Map

Índice operativo del repositorio. `npm run check:operational-runbooks` valida que todo `RUNBOOK_*.md` esté indexado aquí y que los enlaces locales y comandos `npm run` existan.

Las reglas de arquitectura, capas, reloj clínico, acceso y dominio viven en código ejecutable, tipos, ESLint, scripts (`scripts/check-*.mjs`) y pruebas (`src/tests/`).

## Raíz

- [README.md](../README.md)
- [AGENTS.md](../AGENTS.md) — reglas irreducibles para agentes (cargado por [CLAUDE.md](../CLAUDE.md))
- [CHANGELOG.md](../CHANGELOG.md)

## Contratos y guías operativas

- Registro de endpoints serverless sensibles: `scripts/config/serverless-sensitive-coverage.json` y `src/shared/contracts/serverless.ts` (verificado por `npm run check:serverless-runtime-governance`)
- [CI_GATES_AND_FAILURE_RUNBOOKS.md](CI_GATES_AND_FAILURE_RUNBOOKS.md) — gates de CI, guardrails de calidad y recuperación
- [GUIA_TURNO_ENFERMERIA.md](GUIA_TURNO_ENFERMERIA.md) — guía de una página para enfermería en el computador compartido

## Runbooks

- [RUNBOOK_INDEX](RUNBOOK_INDEX.md) — puerta de entrada operativa única
- [RUNBOOK_AUTH_ACCESS_INCIDENTS](RUNBOOK_AUTH_ACCESS_INCIDENTS.md) — incidentes de acceso de usuario
- [RUNBOOK_SECRET_ROTATION](RUNBOOK_SECRET_ROTATION.md) — inventario único y rotación de credenciales
- [RUNBOOK_SYNC_RESILIENCE](RUNBOOK_SYNC_RESILIENCE.md) — sync, cola y recuperación offline
- [RUNBOOK_SUPPORT_OPERATIONS](RUNBOOK_SUPPORT_OPERATIONS.md) — soporte técnico general
- [RUNBOOK_DAILY_ADMIN_CHECKLIST](RUNBOOK_DAILY_ADMIN_CHECKLIST.md) — checklist diario 1 página
- [RUNBOOK_AI_PROVIDER_OPERATIONS](RUNBOOK_AI_PROVIDER_OPERATIONS.md) — providers AI (Gemini/OpenAI/Anthropic)
- [RUNBOOK_OPERATIONAL_BUDGETS](RUNBOOK_OPERATIONAL_BUDGETS.md) — presupuestos operacionales
- [RUNBOOK_DAILY_CENSUS_RECOVERY](RUNBOOK_DAILY_CENSUS_RECOVERY.md) — recuperación de altas, movimientos y conflictos del censo diario
- [RUNBOOK_DAILY_RECORD_RESTORE](RUNBOOK_DAILY_RECORD_RESTORE.md) — restaurar un día del censo a un momento anterior
- [RUNBOOK_DAILY_RECORD_AUTHORITY_ROLLOUT](RUNBOOK_DAILY_RECORD_AUTHORITY_ROLLOUT.md) — transición de autoridad de escrituras diarias
- [RUNBOOK_DAILY_RECORD_MOVEMENT_TOMBSTONES](RUNBOOK_DAILY_RECORD_MOVEMENT_TOMBSTONES.md) — recuperación de movimientos eliminados
- [RUNBOOK_LABORATORY_SYSLAB_ISSUES](RUNBOOK_LABORATORY_SYSLAB_ISSUES.md) — incidentes del puente Syslab / laboratorio
- [RUNBOOK_NETLIFY_SERVERLESS_DEPLOY](RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md) — deploy serverless
- [RUNBOOK_PRESCRIPTIONS_BACKUP](RUNBOOK_PRESCRIPTIONS_BACKUP.md) — respaldo de recetas
- [RUNBOOK_PROFESSIONAL_RELEASE_CHECK](RUNBOOK_PROFESSIONAL_RELEASE_CHECK.md) — verificación profesional previa a release
- [RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH](RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH.md) — enriquecimiento clínico Rayen
- [RUNBOOK_LOCAL_E2E_EMULATOR](RUNBOOK_LOCAL_E2E_EMULATOR.md) — correr E2E con emulador Firestore en local
