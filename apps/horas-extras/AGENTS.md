# Horas extras: decisiones irreducibles del responsable

- Aislada del runtime clínico, Firebase clínico y login HHR (proyecto Firebase independiente; ver `cloud-setup.md` antes de desplegar).
- Clave inicial = RUT sin puntos ni DV, con cambio obligatorio al primer ingreso; clave libre (sin reglas de complejidad). No agregar enlaces de activación ni claves aleatorias.
- Alcance mínimo: solo ingreso, cambio de clave, registro propio de turnos y descarga Excel mensual por grupo para ADMIN. No reintroducir envíos, aprobaciones, cierres, bloqueos ni edición de turnos ajenos.
- Profesión y ADMIN son independientes (Médico se admite en perfil/Excel personal, fuera de equipo TENS/Enfermería). TENS y Enfermería se descargan por separado.
- Conservar `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs` y `tests/sites-worker.test.mjs`; no mezclar cuentas de prueba en producción.
