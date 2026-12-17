# HHR (Hospital Handoff Record)

Aplicación web clínica del Hospital Hanga Roa (Rapa Nui) para censo diario, entrega de turno y gestión hospitalaria.

## Contrato clínico con Eloísa

La página HHR es de solo lectura respecto de Eloísa. Nunca inicia ni delega una escritura en la ficha. Solo Eloísa, con su extensión, puede iniciar ese registro. Las correcciones de HHR permanecen en HHR. Todo mensaje a la extensión pasa por `postExtensionMessage` y su lista de operaciones permitidas.

## Entradas canónicas

- Reglas irreducibles para agentes: [AGENTS.md](AGENTS.md) (incluido por [CLAUDE.md](CLAUDE.md))
- Los contratos de correo del censo están en `src/shared/contracts/censusEmail.ts` y los de documentos clínicos en `src/shared/contracts/serverless.ts`.
- Contratos de arquitectura, capas y dominio: código tipado, pruebas y gates en `package.json` (`npm run check:quality`, `npm run typecheck`, `npm run test:ci:unit`).

## Runbooks operativos (`docs/`)

| Documento                                                                      | Cuándo abrirlo                                                                        |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| [docs/GUIA_TURNO_ENFERMERIA.md](docs/GUIA_TURNO_ENFERMERIA.md)                 | Guía de 1 página para enfermería en computador compartido.                            |
| [docs/RUNBOOK_SYNC_RESILIENCE.md](docs/RUNBOOK_SYNC_RESILIENCE.md)             | IndexedDB degradado, cola atascada, `ConcurrencyError`, conflictos y censo diario.    |
| [docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md](docs/RUNBOOK_AUTH_ACCESS_INCIDENTS.md) | Incidentes de login, roles, acceso por RUT (`signInWithRutSantiago`), CSP y sesiones. |
| [docs/RUNBOOK_DAILY_RECORD_RESTORE.md](docs/RUNBOOK_DAILY_RECORD_RESTORE.md)   | Restauración de emergencia PITR / `gcloud firestore databases restore`.               |
| [docs/RUNBOOK_SECRET_ROTATION.md](docs/RUNBOOK_SECRET_ROTATION.md)             | Inventario vivo de credenciales, rotación por proveedor y respuesta ante compromiso.  |
| [docs/RUNBOOK_CLINICAL_INTEGRATIONS.md](docs/RUNBOOK_CLINICAL_INTEGRATIONS.md) | Syslab, enriquecimiento transaccional Rayen, recetas QR+PIN y proveedores IA.         |
| [docs/CI_GATES_AND_FAILURE_RUNBOOKS.md](docs/CI_GATES_AND_FAILURE_RUNBOOKS.md) | Gates de CI (`ci-summary`), emuladores locales, empaquetado Netlify y release check.  |

## Stack y aliases

React 19 + TypeScript + Vite 6 + Tailwind CSS 4 + TanStack Query + Dexie (IndexedDB offline) + Firebase (Firestore, Auth, Storage, Functions) + Vitest / Playwright. Alias `@/` → `src/`.
