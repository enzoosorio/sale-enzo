# Preparar un lote de Drive

Deja el ZIP en `ingest/inbox/` del checkout principal. El comando prepara las fotos de forma local y deja el ZIP disponible con los originales. También acepta una carpeta de fotos.

```sh
npm run ingest:prepare -- ingest/inbox/fotos-diciembre.zip
```

Desde un worktree pasa la ruta absoluta del ZIP. En PowerShell, usa `npm.cmd run ingest:prepare --% -- RUTA_DEL_ZIP`.

- `ingest/fotos-diciembre/inventario.json` resume formatos, dimensiones por orientación, fechas disponibles y errores.
- `ingest/fotos-diciembre/contactos.html` abre las miniaturas por orden de captura. Puedes abrir cada copia a tamaño completo.
- `manifest.json` registra las huellas del archivo original y de su copia JPEG, el nombre en la fuente, la fecha EXIF cuando existe y la descripción. Los JPEG quedan orientados para revisión y sueltos en `sin-asignar/` hasta el agrupado. El ZIP conserva los HEIC originales.

## Describir y agrupar

Con la autorización para usar OpenAI, pasa `--describe 5` para empezar con hasta cinco solicitudes. Sube el máximo para continuar con el resto. El comando usa `OPENAI_API_KEY` y `OPENAI_VISION_MODEL` del entorno o del checkout principal. Envía una copia reducida por solicitud y guarda el estado por huella antes de continuar. Si una solicitud falla, la foto queda visible con su error y fuera del cobro automático de otro intento.

Cuando estén registradas las descripciones, ejecuta el mismo comando con `--group`. Las propuestas quedan en `prendas/NNN-nombre/`. Las fotos ambiguas y las que tuvieron errores quedan en `sin-asignar/`. La hoja indica coincidencias dudosas y prendas a las que les falta la foto de detalle que exige el análisis.

Para corregir un grupo, mueve los archivos entre carpetas. Para corregir un rol, usa `front.jpg`, `back.jpg`, `detail.jpg`, `label.jpg` o `defect.jpg`. Vuelve a ejecutar el comando inicial para actualizar la hoja y el manifest según las ubicaciones actuales. Los cambios manuales se conservan.

La salida de preparación queda en el disco local. La importación de carpetas confirmadas a revisión es el paso S5.
