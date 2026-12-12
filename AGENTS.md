# HHR · `Pacific/Easter`

- Escritorio clínico sobrio, compacto y legible. Alinea textos e iconos, destaca alertas y facilita la edición directa. Quita clics y datos repetidos.
- Conserva lo útil. Evita capas extra. Reduce esperas y tráfico de Firebase sin perder seguridad ni continuidad offline. Comprueba usos dinámicos antes de borrar.
- Pasos pequeños y reversibles. Mide antes y después con el mismo caso. Prueba en localhost con datos sintéticos. Nunca en producción. Sin credenciales en logs.
- Una PR por tema en español claro. Abre y fusiona a petición. Valida antes de integrar. Conserva la última prueba vigente.
- GitHub Actions puede desplegar Functions en `hhr-pruebas` tras integrar en `main` y pasar controles. Producción, reglas y demás despliegues de Functions requieren petición explícita.
- No alteres historial clínico verificado ni `HHR_CLINICAL_DERIVED_SPLIT_FROM` sin aprobación explícita.
- No toques la rama remota `codex/diat-formulario-interno`.
