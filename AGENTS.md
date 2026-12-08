# Reglas para agentes

HHR es la app clínica del Hospital Hanga Roa (`Pacific/Easter`). Pruebas usan solo datos sintéticos y nunca tocan Firebase de producción.

- Publicar en producción o desplegar Functions/reglas solo si el responsable lo pide.
- No alterar historial clínico verificado ni `HHR_CLINICAL_DERIVED_SPLIT_FROM` sin aprobación explícita.
- No tocar la rama remota `codex/diat-formulario-interno`.
- Una PR por tema en español claro; no borrar la última prueba vigente ni exponer credenciales en logs.
