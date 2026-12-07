# Contribuir a HHR

Entorno declarado: Node **22.x** (`npm ci`, `cp .env.example .env.local`, `npm run dev`). `functions/` tiene su propio `package-lock.json`.

## Trampas locales de pruebas

- `src/tests/setup.ts` mockea `@/application/ports/dailyRecordPort` globalmente. Toda prueba que necesite el puerto o repositorio real debe declarar `vi.unmock('@/application/ports/dailyRecordPort')`.
- `npx vitest run <ruta>` ejecuta una suite; `npm run test:changed` corre pruebas ligadas por imports directos (no cubre pruebas que solo citan el módulo en `vi.mock`).
- `npm run test:emulator:file -- <ruta>` levanta un emulador Firestore en puertos libres para `src/tests/emulator/` o `src/tests/emulator-ui/` (seguro en worktrees paralelos).
- Un arreglo de defecto empieza por una prueba que falla antes del cambio y verifica efectos observables (no llamadas internas a wrappers).

## Validación y caché local

- Antes de subir: `npm run check:changed` y `npm run typecheck:local` (también los corren `.husky/pre-commit`, `.husky/commit-msg` y `.husky/pre-push`).
- Si `typecheck:local` o `check:unchecked-index` discrepan con CI, borra `output/typecheck/*.tsbuildinfo`.
- CI (`ci-summary`) acredita la matriz completa del SHA final; no duplicar toda la matriz en local salvo diagnóstico.
- Mantener cero markers `TODO`/`FIXME`/`HACK`/`XXX` dispersos en `src/**` y `functions/**`.

## Adopción de versiones mayores de dependencias

- Cuando Dependabot abre un bump mayor (`X.0.0 → X+1.0.0`), esperar **60 días** desde su publicación en el registry antes de mergear (excepción: parches de seguridad críticos CVE high/critical sin workaround, mínimo 7 días).
- No mergear bumps mayores en viernes, vísperas de turnos clínicos largos ni sin leer el CHANGELOG completo.
- Si toca **React**, **Firebase** o **Vite**, exigir `ci-summary` verde y soak en preview antes de promover a producción.
