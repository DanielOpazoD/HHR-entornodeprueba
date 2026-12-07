# Documentation Map

Última actualización: 2026-12-07

> Índice único del repositorio. Si un documento nuevo no aparece aquí, o queda
> sin categoría, debe añadirse en el mismo PR que lo crea. `check:operational-runbooks`
> comprueba enlaces locales en los documentos aquí enlazados y exige indexar
> todos los ADR y runbooks de `docs/`.

## Lectura recomendada

1. [README.md](../README.md)
2. [Contrato operativo](DOMAIN_RULES.md) y [glosario](GLOSSARY.md); después, la [página de arquitectura](architecture.md): dónde va cada cosa
3. [Cómo contribuir y validar](../CONTRIBUTING.md) y [reglas para agentes](../AGENTS.md), que Claude Code carga desde [CLAUDE.md](../CLAUDE.md)
4. README del módulo que vas a tocar en `src/features/*/README.md` o `src/*/README.md`
5. [docs/RUNBOOK_INDEX.md](RUNBOOK_INDEX.md)
6. [PROJECT_STATUS.md](../PROJECT_STATUS.md)

## Módulos canónicos por área

- Auth y acceso: [src/services/auth/README.md](../src/services/auth/README.md)
- Firebase runtime: [src/services/firebase-runtime/README.md](../src/services/firebase-runtime/README.md)
- Repositorios y `dailyRecord`: [src/services/repositories/README.md](../src/services/repositories/README.md)
- Clinical documents: [src/features/clinical-documents/README.md](../src/features/clinical-documents/README.md)
- Laboratory: [src/features/laboratory/README.md](../src/features/laboratory/README.md)
- Radiología DICOM y anexos Word: [MMRAD_DICOM.md](features/MMRAD_DICOM.md)

## Categorías

### Canónica

Documentos que gobiernan decisiones activas y estructura actual del repo.

- [README.md](../README.md)
- [ARCHITECTURE.md](../ARCHITECTURE.md) — punto de entrada a la guía canónica
- [docs/architecture.md](architecture.md) — la única página de arquitectura: capas, reglas, dueños y dónde va cada cosa
- [CONTRIBUTING.md](../CONTRIBUTING.md) — entorno, selección de pruebas, política de dependencias mayores y publicación
- [PROJECT_STATUS.md](../PROJECT_STATUS.md)
- [docs/DOMAIN_RULES.md](DOMAIN_RULES.md) — intención, invariantes y políticas operativas; leer antes de modificar un flujo
- [docs/AUTH_ACCESS_MODEL.md](AUTH_ACCESS_MODEL.md) — modelo canónico de roles, permisos y acceso
- [docs/FIREBASE_POLICY.md](FIREBASE_POLICY.md) — política de entornos Firebase (`hhr-pruebas`), despliegue y Storage IAM
- [docs/GLOSSARY.md](GLOSSARY.md) — vocabulario canónico del dominio (paciente/cama/alta/traslado/CUDYR/CMA/MINSAL…)
- [docs/README_AUDIT.md](README_AUDIT.md) — auditoría v2: qué se registra, conexiones por equipo y pantalla Auditoría (agrupaciones, filtros, exportación)
- [docs/CLINICAL_MUTATION_AUDIT_POLICY.md](CLINICAL_MUTATION_AUDIT_POLICY.md) — postura de auditoría declarada por `AuditAction` (gate `check:clinical-mutation-audit-policy`)
- [docs/CLINICAL_SYNC_SIMULATOR_CONTRACT.md](CLINICAL_SYNC_SIMULATOR_CONTRACT.md) — contrato del simulador de sincronización clínica
- [docs/CUDYR_HISTORY.md](CUDYR_HISTORY.md) — archivo histórico y lectura mensual CUDYR
- [docs/SERVERLESS_SENSITIVE_CONTRACTS.md](SERVERLESS_SENSITIVE_CONTRACTS.md) — contratos de seguridad de endpoints serverless sensibles
- [docs/SYNC_CONCURRENCY_MODEL.md](SYNC_CONCURRENCY_MODEL.md) — rutas de escritura del censo diario, enrutamiento a la autoridad, guardas y límites conocidos
- [docs/SYNC_PERFORMANCE_REGRESSION_CHECKS.md](SYNC_PERFORMANCE_REGRESSION_CHECKS.md) — umbrales y controles de regresión de rendimiento de sincronización
- [docs/DESIGN_DAILY_RECORD_PHASE1_CLINICAL_DERIVED.md](DESIGN_DAILY_RECORD_PHASE1_CLINICAL_DERIVED.md) — diseño aprobado: datos clínicos derivados fuera del registro del día (fase 1a), riesgos, plan de PR y activación
- [docs/rayen-incremental-clinical-sync.md](rayen-incremental-clinical-sync.md) — enriquecimiento clínico incremental Eloísa → HHR: checkpoint, escritor por corrida y cola por fecha
- [docs/system-behaviors.md](system-behaviors.md) — comportamientos transversales del sistema y preferencias de sesión
- [docs/transfer-paperwork-formats.md](transfer-paperwork-formats.md) — formatos de formularios y documentación de traslados

#### ADRs

Cada ADR declara su `**Estado:**` en la primera línea después del título:
`Vigente`, `Superseded by <X>` o `Histórico`. Si se marca superseded, el PR debe
actualizar el `Estado` y apuntar al ADR reemplazante.

- [ADR_ACCESS_POLICY_FACADE](adr/ADR_ACCESS_POLICY_FACADE.md) — Vigente
- [ADR_APPLICATION_USE_CASES](adr/ADR_APPLICATION_USE_CASES.md) — Vigente
- [ADR_AUTH_RUNTIME_RECOVERY](adr/ADR_AUTH_RUNTIME_RECOVERY.md) — Vigente
- [ADR_CANONICAL_WRITE_COMMANDS](adr/ADR_CANONICAL_WRITE_COMMANDS.md) — Vigente
- [ADR_CENSUS_WORKBOOK_PROTECTION](adr/ADR_CENSUS_WORKBOOK_PROTECTION.md) — Aprobado
- [ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT](adr/ADR_CLINICAL_DOCUMENT_WORKSPACE_CONTRACT.md) — Vigente
- [ADR_CLINICAL_EPISODE_MODEL](adr/ADR_CLINICAL_EPISODE_MODEL.md) — Vigente
- [ADR_CONFLICT_VERSION_RECOVERY](adr/ADR_CONFLICT_VERSION_RECOVERY.md) — Aceptada
- [ADR_CONTROLLER_DECOMPOSITION_PATTERN](adr/ADR_CONTROLLER_DECOMPOSITION_PATTERN.md) — Vigente
- [ADR_DAILY_RECORD_RUNTIME_PATH](adr/ADR_DAILY_RECORD_RUNTIME_PATH.md) — Vigente
- [ADR_DAILY_RECORD_DOCUMENT_GRANULARITY](adr/ADR_DAILY_RECORD_DOCUMENT_GRANULARITY.md) — Aceptada
- [ADR_DAILY_CENSUS_TRUTH_CONTRACT](adr/ADR_DAILY_CENSUS_TRUTH_CONTRACT.md) — Vigente
- [ADR_DAILY_CENSUS_MOVEMENT_CONFLICT_INVARIANTS](adr/ADR_DAILY_CENSUS_MOVEMENT_CONFLICT_INVARIANTS.md) — Vigente
- [ADR_DAILY_CENSUS_CLINICAL_DATA_OWNERSHIP](adr/ADR_DAILY_CENSUS_CLINICAL_DATA_OWNERSHIP.md) — Vigente
- [ADR_DEBOUNCED_INPUT_MULTITAB_SAFETY](adr/ADR_DEBOUNCED_INPUT_MULTITAB_SAFETY.md) — Vigente
- [ADR_HANDOFF_RUNTIME_SURFACES](adr/ADR_HANDOFF_RUNTIME_SURFACES.md) — Vigente
- [ADR_REPOSITORY_PROVIDER_REQUIRED](adr/ADR_REPOSITORY_PROVIDER_REQUIRED.md) — Vigente
- [ADR_SYNC_OUTCOME_POLICY](adr/ADR_SYNC_OUTCOME_POLICY.md) — Vigente
- [ADR_SYNC_CONVERGENCE_HEALTH](adr/ADR_SYNC_CONVERGENCE_HEALTH.md) — Vigente

#### Runbooks

- [RUNBOOK_INDEX](RUNBOOK_INDEX.md) — puerta de entrada operativa única
- [RUNBOOK_AUTH_ACCESS_INCIDENTS](RUNBOOK_AUTH_ACCESS_INCIDENTS.md) — incidentes de acceso de usuario
- [RUNBOOK_SECRET_ROTATION](RUNBOOK_SECRET_ROTATION.md) — inventario único y rotación de credenciales
- [RUNBOOK_SYNC_RESILIENCE](RUNBOOK_SYNC_RESILIENCE.md) — sync, cola y recuperación offline
- [RUNBOOK_SUPPORT_OPERATIONS](RUNBOOK_SUPPORT_OPERATIONS.md) — soporte técnico general
- [RUNBOOK_DAILY_ADMIN_CHECKLIST](RUNBOOK_DAILY_ADMIN_CHECKLIST.md) — checklist diario 1 página
- [RUNBOOK_AI_PROVIDER_OPERATIONS](RUNBOOK_AI_PROVIDER_OPERATIONS.md) — providers AI (Gemini/OpenAI/Anthropic)
- [RUNBOOK_OPERATIONAL_BUDGETS](RUNBOOK_OPERATIONAL_BUDGETS.md) — presupuestos operacionales
- [RUNBOOK_DAILY_CENSUS_RECOVERY](RUNBOOK_DAILY_CENSUS_RECOVERY.md) — recuperación de altas, movimientos y conflictos del censo diario
- [GUIA_TURNO_ENFERMERIA](GUIA_TURNO_ENFERMERIA.md) — guía de una página para enfermería en el computador compartido
- [RUNBOOK_DAILY_RECORD_RESTORE](RUNBOOK_DAILY_RECORD_RESTORE.md) — restaurar un día del censo a un momento anterior
- [RUNBOOK_DAILY_RECORD_AUTHORITY_ROLLOUT](RUNBOOK_DAILY_RECORD_AUTHORITY_ROLLOUT.md) — transición de autoridad de escrituras diarias
- [RUNBOOK_DAILY_RECORD_MOVEMENT_TOMBSTONES](RUNBOOK_DAILY_RECORD_MOVEMENT_TOMBSTONES.md) — recuperación de movimientos eliminados
- [RUNBOOK_LABORATORY_SYSLAB_ISSUES](RUNBOOK_LABORATORY_SYSLAB_ISSUES.md) — incidentes del puente Syslab / laboratorio
- [RUNBOOK_NETLIFY_SERVERLESS_DEPLOY](RUNBOOK_NETLIFY_SERVERLESS_DEPLOY.md) — deploy serverless
- [RUNBOOK_PRESCRIPTIONS_BACKUP](RUNBOOK_PRESCRIPTIONS_BACKUP.md) — respaldo de recetas
- [RUNBOOK_PROFESSIONAL_RELEASE_CHECK](RUNBOOK_PROFESSIONAL_RELEASE_CHECK.md) — verificación profesional previa a release
- [RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH](RUNBOOK_RAYEN_CLINICAL_ENRICHMENT_BATCH.md) — enriquecimiento clínico Rayen
- [CI_GATES_AND_FAILURE_RUNBOOKS](CI_GATES_AND_FAILURE_RUNBOOKS.md) — gates de CI, guardrails de calidad, checklist de cierre, Definition of Done y recuperación
- [RUNBOOK_LOCAL_E2E_EMULATOR](RUNBOOK_LOCAL_E2E_EMULATOR.md) — correr E2E con emulador Firestore en local

### Operativa

Documentos que ayudan a ejecutar trabajo, validar cambios o entender un área concreta.

- `docs/testing/*`
- `docs/features/*`
- `docs/architecture/*`
- `docs/operations/*`
- `docs/migration/*`
- `docs/design/*`
- `docs/ui/*`
- `docs/moa/*`
- README por módulo en `src/`
- [rules/README.md](../rules/README.md)
- [docs/architecture/FIRESTORE_RULES_CRITICAL_ACCESS_MATRIX.md](architecture/FIRESTORE_RULES_CRITICAL_ACCESS_MATRIX.md)
- [docs/architecture/FIRESTORE_STORAGE_COST_CONTROL.md](architecture/FIRESTORE_STORAGE_COST_CONTROL.md)
- [docs/architecture/NETLIFY_AUTH_ROLE_CONVERGENCE.md](architecture/NETLIFY_AUTH_ROLE_CONVERGENCE.md)

### Generada

Artefactos producidos por tooling o reportes automáticos. Son útiles para consulta, pero no son la fuente primaria de diseño.

- `reports/**/*.md`
- `reports/**/*.json`

## Reglas de mantenimiento

- Si un documento describe decisiones activas del código, debe estar en la categoría canónica u operativa.
- Si un archivo se regenera desde scripts o CI, debe tratarse como generado aunque esté versionado.
- No duplicar decisiones arquitectónicas entre documentos generados y canónicos.
- Si un documento canónico cambia una regla, el tracker y el README correspondiente deben quedar alineados en la misma iteración.
- Si una decisión ya quedó resumida en un README de módulo, los planes, trackers y phase notes deben enlazarlo en vez de repetir la regla completa.
- Las rutas internas de documentación deben ser relativas al repo. No agregar rutas absolutas locales ni URLs de archivo local.
- Las compatibilidades legacy de roles/auth/rules se documentan como protección de migración hasta que la app sea oficial; no deben crecer con consumidores nuevos.

## Decisión sobre `reports`

- `reports/` no se versiona en Git (ignorado en `.gitignore`): cada corrida local o de CI genera sus propios snapshots y CI los sube como artefactos.
- Cada reporte es un snapshot generado, no un documento narrativo de arquitectura.
- Las decisiones activas deben resumirse en documentación canónica, no delegarse a un reporte.
