# HHR (Hospital Handoff Record)

Aplicación web clínica del Hospital Hanga Roa (Rapa Nui) para censo diario, entrega de turno y gestión hospitalaria.

## Entradas canónicas

- Reglas irreducibles para agentes: [AGENTS.md](AGENTS.md) (incluido por [CLAUDE.md](CLAUDE.md))
- Runbooks operativos e índice: [docs/DOCUMENTATION_MAP.md](docs/DOCUMENTATION_MAP.md) y [docs/RUNBOOK_INDEX.md](docs/RUNBOOK_INDEX.md)
- Gates de CI y cierre: [docs/CI_GATES_AND_FAILURE_RUNBOOKS.md](docs/CI_GATES_AND_FAILURE_RUNBOOKS.md)
- Contratos serverless sensibles: `scripts/config/serverless-sensitive-coverage.json` y `src/shared/contracts/serverless.ts`
- Contratos de arquitectura, capas y dominio: código tipado, pruebas y gates en `package.json` (`npm run check:quality`, `npm run typecheck`, `npm run test:run`).

## Stack y aliases

React 19 + TypeScript + Vite 6 + Tailwind CSS 4 + TanStack Query + Dexie (IndexedDB offline) + Firebase (Firestore, Auth, Storage, Functions) + Vitest / Playwright. Alias `@/` → `src/`.
