# Reglas para agentes

HHR es la aplicación clínica del Hospital Hanga Roa (Rapa Nui, `Pacific/Easter`). Producción opera con datos reales de pacientes; las pruebas usan solo datos sintéticos y nunca tocan Firebase de producción.

## Límites que CI no puede imponer

- **Despliegues:** Netlify tiene autodeploy bloqueado; publicar en producción, desplegar Functions/reglas o cambiar configuración de Netlify solo si el responsable lo pide.
- **Historial clínico inmutable:** no alterar CUDYR saneado, decisiones manuales, censos verificados, horas oficiales de egreso de Eloísa (`TIME-03`, `CUD-01`) ni `HHR_CLINICAL_DERIVED_SPLIT_FROM` sin aprobación explícita del responsable.
- **Alcance y trabajo con el responsable:** avanzar sin pedir permiso en lo reversible; preguntar en lo irreversible o decisiones de producto. Una PR por tema, sin corregir de paso lo no pedido; títulos/descripciones y respuestas en español claro. Antes de cerrar, comprobar `gh pr view --json mergeStateStatus` y evidencia; mergear directo las PRs propias en verde de a una. Nunca usar `git stash` sin etiqueta propia.
- **Calidad:** no borrar la última prueba de un comportamiento vigente; no agregar reescrituras, plataformas ni colas nuevas sin cuello de botella medido; no registrar excepciones crudas ni credenciales en telemetría. Al corregir un error recurrente, imponerlo en tipos, lint o prueba en lugar de sumar prosa aquí.

## Consulta bajo demanda

- Flujos y puertas de código: [feature-map.json](scripts/config/feature-map.json)
- Reglas clínicas (`ID-01`..`SAVE-04`): [docs/DOMAIN_RULES.md](docs/DOMAIN_RULES.md)
- Límites de capas y trampas locales de pruebas: [docs/architecture.md](docs/architecture.md), [CONTRIBUTING.md](CONTRIBUTING.md)
