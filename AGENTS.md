# Reglas para agentes

HHR es la app clínica del Hospital Hanga Roa (`Pacific/Easter`). Pruebas usan solo datos sintéticos y nunca tocan Firebase de producción.

- GitHub Actions puede desplegar Functions automáticamente en `hhr-pruebas` tras integrar en `main` y superar los controles del flujo. No hace falta pedir otra confirmación.
- Publicar en producción, desplegar reglas o desplegar Functions fuera de ese flujo requiere una solicitud explícita del responsable.
- No alterar historial clínico verificado ni `HHR_CLINICAL_DERIVED_SPLIT_FROM` sin aprobación explícita.
- No tocar la rama remota `codex/diat-formulario-interno`.
- Una PR por tema en español claro; no borrar la última prueba vigente ni exponer credenciales en logs.
