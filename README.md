# HHR (Hospital Handoff Record)

Aplicación web clínica del Hospital Hanga Roa (Rapa Nui) para censo diario, entrega de turno y gestión hospitalaria.

## Entradas canónicas

- Reglas clínicas y de dominio: [docs/DOMAIN_RULES.md](docs/DOMAIN_RULES.md) y [docs/GLOSSARY.md](docs/GLOSSARY.md)
- Arquitectura y límites de capas: [docs/architecture.md](docs/architecture.md)
- Reglas para agentes: [AGENTS.md](AGENTS.md) (incluido por [CLAUDE.md](CLAUDE.md))
- Entorno local y validación: [CONTRIBUTING.md](CONTRIBUTING.md) y scripts en `package.json`
- Mapa documental y runbooks: [docs/DOCUMENTATION_MAP.md](docs/DOCUMENTATION_MAP.md) y [docs/RUNBOOK_INDEX.md](docs/RUNBOOK_INDEX.md)
- Modelo de acceso e incidentes: [docs/AUTH_ACCESS_MODEL.md](docs/AUTH_ACCESS_MODEL.md) y [docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md](docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md)
- Gates de CI y cierre: [docs/CI_GATES_AND_FAILURE_RUNBOOKS.md](docs/CI_GATES_AND_FAILURE_RUNBOOKS.md)

## Stack y aliases

React 19 + TypeScript + Vite 6 + Tailwind CSS 4 + TanStack Query + Dexie (IndexedDB offline) + Firebase (Firestore, Auth, Storage, Functions) + Vitest / Playwright. Alias `@/` → `src/`.

## Evidencia y estado

`reports/` no se versiona: para evaluar un PR o commit, consultar la corrida de CI del SHA correspondiente (`ci-summary`, `quality-static`, `unit-shards`, `build-budget`, emuladores y `e2e-critical`). Ver [PROJECT_STATUS.md](PROJECT_STATUS.md).
