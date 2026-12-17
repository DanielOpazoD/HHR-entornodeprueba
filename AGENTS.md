# HHR · `Pacific/Easter`

- UI clínica sobria, compacta y legible. Alinea texto e iconos. Destaca alertas, facilita edición directa y evita repetir clics y datos.
- Conserva lo útil sin capas extra. Reduce esperas y tráfico de Firebase. Preserva seguridad y uso offline. Comprueba usos dinámicos antes de borrar.
- Pasos pequeños y reversibles. Mide el mismo caso antes y después. Pruebas sintéticas en localhost, nunca en producción. Sin credenciales en logs.
- Una PR por tema en español claro. Prefijo del conector `API HHR-ELOISA`. Abre y fusiona a petición tras validar. Conserva la última prueba vigente.
- Tras integrar en `main` y pasar controles, Actions puede desplegar Functions en `hhr-pruebas`. Producción, reglas y demás despliegues de Functions requieren petición explícita.
- No alteres historial clínico verificado ni `HHR_CLINICAL_DERIVED_SPLIT_FROM` sin aprobación explícita.
- No toques la rama remota `codex/diat-formulario-interno`.
- La página HHR es de solo lectura respecto de Eloísa. Nunca inicia ni delega una escritura en la ficha. Solo Eloísa, con su extensión, puede iniciar ese registro. Las correcciones de HHR permanecen en HHR. Todo mensaje a la extensión pasa por `postExtensionMessage` y su lista de operaciones permitidas.
