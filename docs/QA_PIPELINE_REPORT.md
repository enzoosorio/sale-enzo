# QA del pipeline de captura (revisión de solo lectura)

Fecha: 3 de diciembre de 2026 · Rama `master` (`4ae267e`, igual a `origin/master`) · Producción: `https://sale-enzo.vercel.app`

No se modificó código, configuración, base de datos ni storage. No se crearon borradores, no se publicó nada y no se hizo ninguna llamada de IA de pago. Los campos obligatorios no se analizan aquí (los cubre la sesión "capture-fields").

---

## 0. Respuesta corta

**Hoy no se puede registrar un producto con fotos desde el celular en producción.** Hay dos bloqueos independientes y comprobados:

1. **El worker de imágenes no existe en producción.** `https://sale-enzo.vercel.app/workers/image-worker.js` responde **404**. Causa más probable: `.npmrc:1` tiene `ignore-scripts=true`, y con eso npm **no ejecuta** los hooks `prebuild`/`predev` (`package.json:19-20`), que son los que construyen el worker. También da 404 `/lottie/dotlottie-player.wasm`, que genera el mismo script.
2. **Los dos buckets de R2 no tienen CORS.** La respuesta literal al preflight es `CORS not configured for this bucket` (403) en `originals` y `media`. El navegador sube las fotos directo a R2, así que cada subida fallaría, también en local.

Esto concuerda con los datos: ambos buckets tienen **0 objetos**, `staging.draft_images` tiene **0 filas** y hay 6 borradores, todos en `capturing`, sin fotos ni nombre. Nunca se ha completado una captura con foto contra esta base y este storage.

Los dos arreglos son pequeños. Después queda probar el resto del flujo, que **nunca se ha ejecutado de punta a punta**.

---

## 1. Cómo leer los estados

| Estado | Significado |
|---|---|
| ✅ **Verificado** | Lo ejecuté y funcionó (con el alcance que se indica) |
| 🟡 **Sin probar** | Existe en el código; no lo ejecuté |
| 🔴 **Roto** | Comprobado que falla, o defecto claro leído en el código (se indica cuál) |
| ⚫ **No existe** | No está implementado |

---

## 2. Flujo completo por etapa

| # | Etapa | Estado | Evidencia |
|---|---|---|---|
| 1 | Protección anónima de `/admin` y `/api/admin/*` | ✅ Verificado | En producción: `GET /admin` y `/admin/staging` → 307 a `/login`; `POST` a las 10 rutas `/api/admin/*` probadas y `GET /api/admin/r2/download` → 401 |
| 2 | Abrir `/admin/capture/new` con sesión admin | 🟡 Sin probar | `src/app/(app)/admin/capture/new/page.tsx`. Requiere que entres tú |
| 3 | Tomar foto (cámara / galería) | 🟡 Sin probar | `PhotosStep.tsx:233` (`capture="environment"`; galería múltiple) |
| 4 | Cola persistente en el navegador | 🟡 Sin probar (con 2 defectos, §3) | `src/lib/capture/queue.ts`, `src/hooks/useCaptureQueue.ts` |
| 5 | Construcción del worker (local) | ✅ Verificado | Compilé con la misma configuración de esbuild a una carpeta temporal: compila, y `public/workers` local es idéntico byte a byte |
| 5b | Worker en producción | 🔴 **Roto** | `/workers/image-worker.js` → 404; `/workers/webp_enc.wasm` → 404 |
| 6 | Subida del original a R2 privado | 🔴 **Roto** | CORS sin configurar (preflight 403). `image.worker.ts:258`. La credencial sí lista el bucket; **la escritura no la probé** |
| 7 | Quitar fondo en el dispositivo (imgly) | 🟡 Sin probar | `src/lib/bg/imgly.ts`. Descarga el modelo (decenas de MB) desde el CDN de IMG.LY la primera vez |
| 8 | Control de calidad del recorte, recorte y WebP, colores | 🟡 Sin probar en navegador | La lógica pura (`imageOps`) pasa sus pruebas unitarias. `image.worker.ts:179-242` |
| 9 | Fallback Replicate (`/api/admin/bg`) | 🔴 **No operativo** | `REPLICATE_API_TOKEN` vacía y `REPLICATE_BG_VERSION` ausente en `.env` → responde 501 y se salta. El botón de rehacer recorte usa solo Replicate (`usePhotoRetouch.ts:135`), así que fallará. (No sé qué hay en Vercel) |
| 10 | Subida de recortes a R2 público | 🔴 **Roto** | Mismo CORS. El dominio público sí responde (404 para un objeto inexistente = acceso público activo) |
| 11 | Planchado (`/api/admin/retouch`, Gemini) | 🟡 Sin probar | Clave válida y modelo `gemini-nano-banana-2.1` existe. La llamada usa la API *Interactions* (`gemini.ts:11`); como no generé ninguna imagen, no sé si responde ni si la cuenta tiene facturación |
| 11b | Planchado con PhotoRoom | 🔴 No operativo | `PHOTOROOM_API_KEY` vacía (solo importa si cambias `RETOUCH_PROVIDER`) |
| 12 | Análisis IA de fotos (`/api/admin/analyze-photos`) | 🟡 Sin probar | OpenAI, modelo `gpt-4o-mini` (existe). Botón manual (`PhotosStep.tsx:143`) |
| 13 | Voz: transcripción + extracción | 🟡 Sin probar | `gpt-4o-transcribe` existe. `useVoiceCapture.ts` |
| 14 | Verificar en la web (`/api/admin/verify-title`) | 🟡 Sin probar | OpenAI `web_search` por **texto** (`verifyTitle.ts:130`). No comprobé que el modelo acepte la herramienta (requiere llamada de pago) |
| 15 | Texto público (`/api/admin/copy`) | 🟡 Sin probar | Botón en el paso Precio (`PriceStep.tsx:25`) |
| 16 | Publicar (`publishDraft`) | 🟡 Sin probar | `publish.ts:45`. Las migraciones coinciden con la base. Ningún borrador publicado hasta hoy |
| 17 | Embedding al publicar | 🟡 Sin probar (falla en silencio) | `publish.ts:183`; `productWrites.ts` nunca lanza error. Si falla, el producto queda publicado pero fuera de la búsqueda, sin aviso |
| 18 | Búsqueda híbrida (RPC) | 🔴 **Parcialmente rota** | La rama semántica responde (✅ 15 resultados usando un embedding ya guardado). La búsqueda **solo texto devuelve 0** incluso con el nombre de un ítem con perfil: los 15 perfiles tienen `search_text` vacío. Además **71 de 86 ítems no tienen perfil** |

---

## 3. Defectos encontrados leyendo el código (no reproducidos en navegador)

1. **Cambiar de paso mata el procesamiento de fotos.** `PhotosStep` solo se monta con `step === "photos"` (`CaptureWizard.tsx:253`) y al desmontarse la cola hace `worker.terminate()` (`useCaptureQueue.ts:106-109`). Si el fotógrafo toma la foto y pasa a "Producto" mientras procesa, el trabajo se corta y se reintenta solo al volver a "Fotos". La promesa vieja queda esperando y a los 150 s puede marcar como fallida una foto que el reintento ya terminó (carrera). Contradice directamente el "que trabaje en paralelo mientras lleno datos".
2. **Un fallo en el primer intento deja la fila en `processing`.** `useCaptureQueue.ts:94` usa `next.imageId`, copia tomada **antes** de reservar la fila, así que en fotos nuevas es `null` y el estado `failed` nunca se guarda en la base (la pantalla sí muestra el error). Si luego se descarta el trabajo, queda una fila huérfana.

---

## 4. El flujo ideal (foto → "Google Lens" + fondo y planchado en paralelo)

| Lo que recuerdas | Lo que existe hoy |
|---|---|
| Tomo una foto y arranca todo solo | Automático solo: subir original, quitar fondo, control de calidad, recorte, WebP, colores |
| **Esa foto se busca tipo Google Lens con Gemini** | ⚫ **No existe.** No hay ninguna búsqueda inversa por imagen en el código |
| Gemini obtiene nombre y datos | ⚫ Gemini **solo** se usa para planchar. Nombre y datos salen de **OpenAI visión** (`gpt-4o-mini`), con un prompt cerrado, **sin acceso a internet**, y solo al pulsar "Analizar con IA" |
| Verificación en internet | Existe aparte: OpenAI `web_search` **por texto** (nombre + marca ya escritos), manual, y solo sugiere |
| Mientras, un worker quita el fondo | ✅ en diseño: es un Web Worker en el teléfono (imgly). Replicate solo como respaldo (hoy sin clave) |
| ...y plancha en paralelo | ⚫ El planchado **no es automático**: botón por foto, máximo 2 generaciones, y luego hay que aceptar o rechazar. No corre en el worker; el servidor llama a Gemini y el resultado vuelve a pasar por el worker |
| Todo en paralelo | Solo la subida del original va en paralelo con el modelo de fondo. Las fotos se procesan **de una en una**. "Analizar" exige una foto de frente **ya terminada** (`PhotosStep.tsx:123`), o sea que va en serie después del worker |

### Qué haría falta

1. **Identificación por imagen** en el servidor, con el original ya subido. Opciones:
   - **Google Cloud Vision · Web Detection**: es búsqueda inversa real (entidades, "best guess", páginas con imágenes coincidentes). Necesita un proyecto de Google Cloud con la API habilitada y su credencial; no asumas que la clave de AI Studio sirve. Precio según fuentes secundarias: ~US$3.50 por 1000, con 1000 gratis al mes (confirmar en la página oficial).
   - **Gemini multimodal + Google Search**: Gemini lee la foto (logos, etiqueta, texto) y busca en la web. La documentación de *grounding* que se consultó **no dice** que acepte imagen como consulta ni que haga búsqueda inversa: hay que prototiparlo antes de prometer "tipo Lens". Grounding en Gemini 3.x: 5000 búsquedas gratis al mes y luego US$14 por 1000.
   - Una API de terceros de resultados de Google Lens (de pago).
   - En ropa usada genérica, la búsqueda inversa acertará poco; donde rinde es en prendas con equipo, jugador, modelo o colaboración. La foto de etiqueta suele aportar más.
2. **Orquestación automática**: al terminar la subida del original de "Frente", lanzar identificación sin botón; si se quiere, también el planchado (cuesta dinero en cada foto).
3. **Sacar la cola del componente de Fotos** (subirla a `CaptureWizard` o a un proveedor) para que siga trabajando en cualquier paso.
4. Mantener la política actual: la IA solo sugiere, y el planchado nunca se publica sin tu aceptación.

---

## 5. Claves (solo presencia y comprobaciones gratuitas; ningún valor impreso)

Comprobado sobre el `.env` local. **Las variables de Vercel no las pude ver**: hay que revisarlas aparte.

| Variable | Estado | Comprobación |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL` | presentes, iguales | ✅ proyecto remoto, responde |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | presente | ✅ select y RPC |
| `SUPABASE_SECRET_KEY` | presente | ✅ select en `public` y `staging` |
| `OPENAI_API_KEY` | presente | ✅ consulta de modelos |
| `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL` | presentes | ✅ `gpt-4o-mini`, `text-embedding-3-small` existen |
| `OPENAI_VISION_MODEL`, `OPENAI_WEB_MODEL`, `OPENAI_TRANSCRIBE_MODEL` | **ausentes** | ✅ los valores por defecto del código existen (`gpt-4o-mini`, `gpt-4o-mini`, `gpt-4o-transcribe`) |
| `GEMINI_API_KEY` | presente | ✅ lista 67 modelos. Facturación **no comprobada** |
| `GEMINI_IMAGE_MODEL` | presente | ✅ `gemini-nano-banana-2.1` aparece en la lista |
| `RETOUCH_PROVIDER` | presente (`gemini`) | — |
| `PHOTOROOM_API_KEY` | **vacía** | no probada |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | presentes | ✅ listan ambos buckets. Leer CORS: `AccessDenied` (normal en token de objetos). Escritura no probada |
| `R2_BUCKET_ORIGINALS`, `R2_BUCKET_MEDIA` | presentes | ✅ existen, **vacíos**, 🔴 **sin CORS** |
| `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` | presente | ✅ responde. Es un dominio `r2.dev` (limitado; usa dominio propio) |
| `NEXT_PUBLIC_BG_PROVIDER` | presente (`imgly`) | — |
| `REPLICATE_API_TOKEN` | **vacía** | no probada |
| `REPLICATE_BG_VERSION` | **ausente** | no probada |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | **vacía** en local | ✅ en producción sí hay enlaces `wa.me` en producto, carrito y "cómo comprar" |
| `NEXT_PUBLIC_SITE_URL` | ausente | usa el valor por defecto del código |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | presentes | el código no las lee; Supabase reporta Google habilitado. Inicio de sesión no probado |
| `MERCADO_PAGO_CHECKOUT_ENABLED` | presente (no activado) | — |
| `MERCADO_PAGO_ACCESS_TOKEN`, `_WEBHOOK_SECRET`, `_COLLECTOR_ID`, `SITE_URL`, `CHECKOUT_CRON_SECRET` | vacías | no bloquea: `/checkout` redirige al carrito y se vende por WhatsApp |
| `CART_MERGE_SECRET` | **vacía** | revisar que esté en Vercel: firma el carrito de invitado (`guestCookie.ts`) |
| `APIFY_TOKEN`, `CHUNK_SIZE`, `CHUNK_OVERLAP`, `MAX_TOKENS`, `TEMPERATURE`, `SIMILARITY_THRESHOLD`, `SIMILARITY_TOP_K`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `R2_TOKEN_VALUE` | presentes, sin uso en el código | restos; borra los secretos que no uses y rótalos si ya no sabes dónde se usaron |

`ANALYZE`, `SEARCH_EVAL_URL` y `SUPABASE_SERVICE_ROLE_KEY` (solo en un script antiguo) están ausentes y no afectan la captura.

---

## 6. Perfil administrativo y el amigo fotógrafo

### Cómo se protege

| Capa | Qué hace | Referencia |
|---|---|---|
| `proxy.ts` | Exige sesión real (no anónima) en `/admin`, `/account`, `/favorites`, `/api/admin`. **No comprueba admin** | `supabase-middleware.ts:48-51` |
| `admin/layout.tsx` | `isAdmin()`; si no, redirige a `/home` | RPC `is_admin()` |
| Rutas `/api/admin/*` (12) | Todas comprueban admin dentro | ✅ anónimo → 401 en producción; con usuario no admin: no probado |
| Acciones de borradores y publicación | `getAdminUserId()` en las que escriben | `staging.ts`, `publish.ts` |
| Base de datos | `is_admin()` = fila en `public.users` con `role = 'admin'`; RLS en `staging` y notas privadas | ✅ anónimo: `staging.*` → permiso denegado; notas, usuarios y pedidos → 0 filas |

Estado actual: 4 usuarios, **1 admin**, 3 clientes. Registro abierto, con confirmación de correo; Google, Facebook y correo habilitados.

### Cómo darle acceso al fotógrafo

1. Que se registre en `/register` (y confirme el correo) o entre con Google.
2. Tú, en el editor SQL de Supabase (modifica datos, hazlo solo si aceptas el alcance):
   ```sql
   update public.users set role = 'admin' where email = 'correo-del-fotografo';
   ```
3. Que entre y vaya a **Dashboard → Capturar** (`/admin/capture/new`). Después del login no vuelve solo a la captura.

**Alcance de ese permiso:** admin **total**. Puede publicar, borrar productos y borradores, ver pedidos con datos de contacto, editar categorías y gastar en IA. ⚫ No existe un rol "solo captura". Si quieres uno, hacen falta un rol nuevo, una función `is_staff()` y aplicarla a las rutas y acciones de captura (sin publicar, o publicar con tu aprobación).

`docs/R2_SETUP.md:33` está desactualizado: dice usar `raw_app_meta_data.role`, pero la función de las migraciones mira `public.users.role`.

### Lo que queda sin proteger

| Riesgo | Detalle | Confianza |
|---|---|---|
| 🔴 **Tablas sin RLS**: `variant_colors`, `variant_color_categories`, `user_features`, `user_interactions` | Las migraciones no activan RLS y dan `GRANT ALL` a `anon`. Con la clave pública, sin sesión, leí 162 y 22 filas de las dos primeras. Con eso, **cualquiera podría modificarlas o borrarlas** | Lectura comprobada; escritura **inferida** (no la probé) |
| 🔴 Acciones de servidor sin comprobación, con clave de servicio | `src/utils/colors/clustering.ts` es `"use server"`: `assignClusterLabel`, `getOrCreateColorCluster`, `processSecondaryColors` y lecturas | Aparecen en el manifiesto del build local del 15/10; invocación no probada |
| 🔴 Gasto de OpenAI sin comprobación | `enhanceDescription` (`enhance-description.ts:35`): dos llamadas por invocación, sin admin y sin límite de longitud | Igual que arriba |
| 🟡 Acciones sin comprobación propia que dependen de RLS | `categories.ts`, `categoryImages.ts`, `subcategoryImages.ts`, `admin/clustering.ts`, `admin/clustering-scraping.ts` | Código. Las de clustering escriben en una tabla sin RLS |
| 🟡 Páginas protegidas solo por el layout y que leen con clave de servicio | `capture/new`, `staging/[id]`, `products/[id]`, `products/[id]/edit`, `clustering`. Next.js desaconseja confiar solo en el layout | Riesgo teórico, no probado |
| 🟡 Sin límite de uso en `/api/search` | Cada consulta nueva cuesta un embedding (muy barato, pero abierto) | Código |

Cualquier usuario registrado (el registro es abierto) pasa el filtro del proxy, así que las filas 2 y 3 importan.

Para confirmar el estado de RLS (solo lectura):

```sql
select relname, relrowsecurity from pg_class
where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1;
```

---

## 7. Salud del proyecto

| Comprobación | Resultado |
|---|---|
| `npx tsc --noEmit --incremental false` | ✅ sin errores |
| `npm test` | ✅ 38 archivos, 267 pruebas |
| `npm run lint` | 🔴 se cae (`ENOENT`): ESLint recorre `.claude/worktrees/`, que no está ignorado en `eslint.config.mjs` |
| ESLint solo sobre `src`, `scripts`, `next.config.ts` | 111 errores y 65 avisos (74 son `any`); **0 errores en los archivos del pipeline de captura** |
| `npm run build`, `test:db`, `test:race` | No ejecutados (el build reescribe `.next` en una carpeta compartida; las pruebas de base requieren Supabase local) |
| Migraciones vs base remota | ✅ 32 tablas comparadas por nombre de columna, sin diferencias; las funciones esperadas están expuestas. **No** comparé cuerpos de funciones, políticas, permisos ni índices |

### Uso en móvil

| Tema | Estado |
|---|---|
| Manifest PWA e icono en producción | ✅ `/admin.webmanifest` y `/pwa/icon-192.png` → 200 |
| HTTPS | Producción sí. **No pruebes desde el celular contra `http://192.168.x.x`**: `crypto.randomUUID` (`queue.ts:34`), el micrófono y WebGPU exigen contexto seguro; además ese origen no estaría en CORS |
| Inicio de sesión dentro de la app instalada en iPhone | 🟡 Riesgo: `scope` es `/admin/` y `/login` queda fuera. Probar en el aparato |
| Versión del navegador | Usa worker de tipo módulo y `OffscreenCanvas`: iOS reciente (16.4 o superior). No probado |
| Primera foto | Descarga el modelo de fondo: hacerlo con wifi. En teléfonos con poca memoria el worker puede morir (hay reinicio tras 150 s sin avances) |
| Límites y tiempos | `bg` 90 s, `retouch` y `analyze-photos` 60 s; `transcribe`, `extract`, `copy`, `verify-title` usan el valor por defecto. `transcribe` admite 25 MB en el código, pero Vercel corta el cuerpo en torno a 4.5 MB (dictados cortos no se ven afectados) |
| Sin conexión | Las fotos quedan en el teléfono (IndexedDB), pero no hay service worker: la app no abre sin red |

---

## 8. Restos del proyecto que afectan registrar o vender

1. **El catálogo publicado es mayormente de relleno:** de 86 variantes, **82 usan imágenes de Pexels (71) o Unsplash (11)**; solo 4 usan imágenes en Supabase. Se ven en producción, mientras los términos dicen que las prendas se venden como se ven en las fotos. Habría que desactivarlos antes de vender.
2. **Búsqueda:** 71 de 86 ítems sin perfil y 15 con `search_text` vacío. `npm run search:reindex` (primero con `--dry-run`) parece ser la solución; escribe en la base y gasta embeddings (centavos o menos).
3. Hay **1 ítem en estado `reserved`** sin pedido ni reserva asociada: revisar, probablemente quedó colgado.
4. 0 pedidos, 0 opciones de entrega, 0 proveedores de pago. La venta es por WhatsApp; falta probar el registro de la venta desde **Pedidos** para que la prenda deje de aparecer disponible (🟡).
5. 6 borradores vacíos (SE-0001 a SE-0006) en Staging; se pueden purgar desde la interfaz.
6. Storage antiguo de Supabase (`variant-images`, `subcategory-images`) convive con R2.

---

## 9. Qué falta, en orden

### P0 · Sin esto no se registra nada
1. **Construir el worker en el build.** Cambiar los scripts para que no dependan de hooks: `"build": "node scripts/build-worker.mjs && next build"` y lo mismo en `dev`. Redesplegar y confirmar 200 en `/workers/image-worker.js`.
2. **Configurar CORS en los dos buckets** (Cloudflare → R2 → bucket → Settings → CORS):
   ```json
   [{ "AllowedOrigins": ["https://sale-enzo.vercel.app", "http://localhost:3000"],
      "AllowedMethods": ["PUT", "GET", "HEAD"],
      "AllowedHeaders": ["content-type"],
      "MaxAgeSeconds": 3600 }]
   ```
3. **Revisar variables en Vercel** (Supabase, R2, OpenAI, Gemini, `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` presente en el build) y que `staging` esté expuesto (en la base que usa `.env` sí lo está).
4. **Hacer una captura real de prueba** de punta a punta (§10).

### P1 · Antes de que suba el fotógrafo
5. Activar RLS en las 4 tablas y poner comprobación de admin en las acciones de §6.
6. Que la cola no muera al cambiar de paso, y corregir el estado `failed` (§3).
7. Decidir rol: admin total o rol de captura.
8. Configurar Replicate (o aceptar que un recorte malo solo se arregla repitiendo la foto).
9. Reindexar la búsqueda y avisar cuando el embedding falle al publicar.
10. Desactivar el catálogo de relleno.

### P2 · Tu flujo ideal
11. Identificación por imagen (prototipo y decisión de proveedor, §4).
12. Análisis automático al subir "Frente"; planchado automático opcional.
13. Dominio propio para R2; arreglar `npm run lint`; actualizar `docs/R2_SETUP.md`; limpiar variables sin uso.

---

## 10. Pruebas manuales que debes hacer tú (después de P0)

Hazlas en producción, desde el celular, con una prenda real. Varias crean datos y gastan centavos.

| # | Prueba | Esperado |
|---|---|---|
| 1 | Abrir `/workers/image-worker.js` en el navegador | Código JavaScript, no un 404 |
| 2 | Iniciar sesión y abrir Capturar, en Safari/Chrome y desde el icono instalado | Carga y mantiene la sesión |
| 3 | Foto de frente | Pasa por subir, quitar fondo y subir recortes; aparece la miniatura. Anota cuánto tarda la primera y la segunda |
| 4 | Espalda y etiqueta, desde cámara y desde galería | Todas terminan; orientación correcta |
| 5 | Tomar una foto y pasar enseguida a "Producto"; volver al minuto | Hoy espero que se haya interrumpido (§3.1) |
| 6 | Recargar la página a mitad de un proceso; probar en modo avión | La foto se conserva y reintenta |
| 7 | Fondo difícil (prenda blanca sobre fondo claro) | Aparece "Recorte dudoso" |
| 8 | "Analizar con IA" | Campos autocompletados y "Sugeridos" razonables |
| 9 | Dictado y texto escrito | Rellena campos; permiso de micrófono en iOS |
| 10 | "Verificar en la web" con un nombre concreto y otro genérico | Fuentes reales / "sin coincidencia" |
| 11 | Planchar una foto, comparar y aceptar | Imagen idéntica salvo arrugas; manchas intactas |
| 12 | Generar texto, publicar | Producto visible con fotos propias |
| 13 | Buscarlo por nombre y por descripción vaga | Aparece. Comprueba que se creó su fila en `product_rag_profiles` |
| 14 | Pedirlo por WhatsApp y registrar la venta en Pedidos | Deja de estar disponible |
| 15 | Con una cuenta **cliente**, entrar a `/admin/capture/new` | Redirige a `/home` |
| 16 | Repetir 2 a 12 con el celular del fotógrafo | Igual que contigo |

### Pruebas de pago que puedo hacer si me das permiso

Costos **aproximados**, sin verificar contra tu facturación.

| Prueba | Qué confirma | Costo estimado |
|---|---|---|
| 1 planchado Gemini | Que la API Interactions, el modelo y la facturación funcionan | ~US$0.034 por imagen 1K (cifra de la página oficial vía resumen; confirmar) |
| 1 análisis de 3 o 4 fotos | Visión + esquema | US$0.01 a 0.03 |
| 1 dictado de 30 s + extracción | Transcripción y extracción | < US$0.01 |
| 1 "Verificar en la web" | Que `web_search` funciona con ese modelo | US$0.01 a 0.03 |
| 1 texto público + 1 búsqueda | Redacción y embedding de consulta | < US$0.01 |
| 1 recorte en Replicate (requiere clave) | Fallback | < US$0.01 |

Con todo, menos de US$0.15. Las pruebas que además escriben en tu base o en R2 necesitan tu permiso aparte.

---

## 11. Límites de esta revisión

- No inicié sesión ni levanté el servidor local: nada del interior del panel está marcado como verificado.
- No probé escritura en R2 ni en Supabase, ni el modelo de fondo en un navegador (implica descargarlo).
- La causa del 404 del worker (`ignore-scripts`) es una deducción fuerte (`npm config get ignore-scripts` → `true`, y npm omite los hooks con esa opción); no vi los registros de build de Vercel.
- El análisis de acciones expuestas usa el build local existente (15/10), no el de producción.
- La carpeta es compartida: al cerrar la revisión habían aparecido archivos nuevos de otras sesiones (`src/lib/catalog/aiGuards.ts` y su prueba, `docs/CAPTURE_FIELDS_TIERS.md`). No los revisé; los resultados de tipos, pruebas y lint y los números de línea son del momento en que se ejecutaron.
- `docs/CAPTURE_PIPELINE.md` describe bien las etapas, pero no refleja que el flujo aún no ha funcionado contra esta base y storage.

Fuentes externas de precios y capacidades: [precios de Gemini](https://aistudio.google.com/docs/pricing), [grounding con Google Search](https://aistudio.google.com/docs/google-search), [Cloud Vision Web Detection](https://docs.cloud.google.com/vision/docs/detecting-web), [precio de Vision según tercero](https://invoiceextractor.ai/google-cloud-vision-api-pricing).
