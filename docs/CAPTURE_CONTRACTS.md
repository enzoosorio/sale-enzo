# Contratos de captura

Acuerdos entre quien **sube** fotos (el asistente del teléfono, la importación por lotes) y quien las **procesa** (el procesador en la PC del dueño). Si cambias uno, cambia el código que se cita y este documento juntos.

Reglas del dueño que no se negocian: el teléfono nunca quita fondos; los logos y el texto de la prenda nunca cambian; el planchado es manual; toda pieza pasa por revisión; nada se publica solo.

## 1. Foto pendiente en `staging.draft_images`

Quien sube hace solo esto: reserva la fila (`reserveDraftImage`), sube el original a R2 privado (`originals/{categoría}/{SKU}/{n}-{imageId}.{ext}`) y guarda `original_key` y `bytes_original`.

| Situación | `status` | `original_key` | Otras columnas |
|---|---|---|---|
| Reservada, subiendo | `pending` | null | |
| Falló la subida | `failed` | null | `error` |
| **Pendiente de procesar** (recién subida) | `pending` | sí | claves de salida null, `bg_provider` null, `cutout_quality` null, `needs_review` false |
| **Pendiente de rehacer** | `pending` | sí | conserva las `cutout_key` / `cutout_web_key` anteriores |
| La PC la está procesando | `processing` | sí | |
| La PC falló | `failed` | sí | `error` en palabras para el dueño |
| Lista | `done` | sí | ver la salida en el apartado 3 |

"Sin procesar" = tiene `original_key` y `status` distinto de `done` (`isUnprocessed`, en `src/lib/capture/photoState.ts`). Esas fotos se muestran con su original, no se envían a la tienda y **bloquean la publicación**: nunca se descartan en silencio.

"Analizar con IA" solo necesita originales: frente y además espalda o detalle (`hasRequiredOriginals`).

## 2. Reglas del procesador

1. **Qué toma:** filas con `original_key` en `pending`, de borradores no publicados ni descartados. También las `processing` sin cambios desde hace más de `STALE_PROCESSING_MS` (10 min): son de un procesador que murió. Las `failed` no se reintentan solas; el dueño pulsa "Reintentar en la PC".
2. **Reclamar:** pasar a `processing` con una guarda (`id` + `updated_at` leído). Si no actualiza ninguna fila, otro la cambió: saltarla.
3. **Claves nuevas siempre.** El bucket público se cachea un año como inmutable: `cutout/{categoría}/{SKU}/{n}-{uuid}.webp` y `web/{categoría}/{SKU}/{n}-{uuid}.webp` (`isKeyForSku` las acepta). Al guardar bien, borrar los objetos anteriores.
4. **Guardar con guarda:** `status = 'processing'` y el mismo `original_key`. Si no actualiza nada, borrar lo recién subido.
5. **Fallo:** `status = 'failed'` y `error`. Las claves anteriores se quedan.
6. **Colores del borrador:** si la foto es la principal (`is_main`) y tiene `dominant_colors`, escribir `main_color_hex` (el primero) y `secondary_colors` (hasta 3 más), salvo que `field_source.main_color_hex = 'user'`. No marcar el campo como `user`. Después recalcular `missing_fields` con `computeMissingFields`.
7. No tocar las columnas `ironed_*`.

## 3. Qué se hace con cada foto

Lo decide el rol (`photoTreatment`):

| Rol | Tratamiento |
|---|---|
| `front`, `back`, `extra`, sin asignar | **Recorte**: quitar fondo y recortar a la prenda |
| `detail`, `label`, `defect` | **Solo web**: nunca se recortan ni se planchan |

**Salida de un recorte:** `prepareCutoutInput` → modelo → `encodeServerCutout` (`src/lib/capture/serverCutout.ts`). Se guardan sus `fields` (`width`, `height`, `bytes_cutout`, `bytes_web`, `dominant_colors`, `cutout_quality`, `needs_review`), `cutout_key`, `cutout_web_key`, `bg_provider = 'local'`, `status = 'done'`, `error = null`.

**Salida de "solo web":** encuadre completo, sin recorte, girada según EXIF y sin metadatos (sin GPS). Mismas columnas: `cutout_key` (WebP calidad 90, tamaño completo), `cutout_web_key` (máx. 1600 px, calidad 80), `width`, `height`, `bytes_cutout`, `bytes_web`; `bg_provider = null`, `cutout_quality = null`, `needs_review = false`, `dominant_colors = []`, `status = 'done'`.

`bg_provider` es lo que distingue una salida de la otra. `'local'` requiere la migración `supabase/migrations/20261204000001_draft_image_local_bg_provider.sql`; **hay que aplicarla antes de ejecutar el procesador**.

### Volver a pendiente

`REPROCESS_PATCH` devuelve una foto al procesador (`requestReprocess`): ocurre cuando el dueño pide rehacerla, o al moverla a una casilla con otro tratamiento (`needsReprocessing`). Quitarle la casilla no reprocesa nada. El planchado anterior deja de valer; `ironed_version` se conserva porque esas generaciones ya se pagaron.

## 4. Lotes en la PC

```
ingest/
  inbox/                      ZIP o carpeta descargada de Drive
  <lote>/                     p. ej. 2026-12-04-drive
    prendas/
      001-polo-negro/         front.jpg  back.jpg  detail.jpg
      002-casaca-azul/        …
    sin-asignar/              lo que no se pudo agrupar
    manifest.json
    contactos.html            hoja de contactos para revisar el agrupado
```

- **Las carpetas son la fuente de verdad.** Qué fotos forman una prenda y la casilla de cada una es lo que haya en las carpetas en ese momento, después de que el dueño mueva archivos. El manifest solo recuerda lo que no se puede leer de ahí; las fotos se emparejan con él por `sha256`, nunca por ruta.
- Nombre de carpeta de prenda: tres dígitos, guion y slug (`garmentFolderName`).
- Casilla según el nombre de archivo (`shotRoleFromFileName`): `front.jpg`, `back.jpg`, `detail.jpg`, además `label.jpg`, `defect.jpg`, `extra.jpg`, `extra-2.jpg`. Cualquier otro nombre sigue en la prenda como foto sin asignar. No se pierde ninguna.
- Esquema de `manifest.json`: `BatchManifestSchema` en `src/lib/ingest/manifest.ts` (versión 1). Guarda la descripción de cada foto para no pagar dos veces por describirla.
- `ingest/` está en `.gitignore`: son fotos, no código.

## 5. Planchado

Solo desde la revisión, foto por foto, y solo con `CAPTURE_PROTECTED_IRON=true` y `GEMINI_API_KEY`. Es "protegido": la IA genera una guía y al recorte original solo se le aplica una corrección suave de luz fuera de las zonas detectadas como logo, texto, etiqueta o desgaste. Solo se publica si el dueño la acepta.

En Vercel hay que definir `CAPTURE_PROTECTED_IRON=true` para que el botón aparezca.

`npm run photos:eval` usa el mismo proveedor Gemini, que ahora pide la salida en 1:1 a 2K con el prompt del planchado protegido: sus comparaciones antiguas no son equivalentes.
