# Guía: probar la captura desde el celular

> **Desactualizada.** El teléfono ya no quita fondos ni usa un worker: solo sube originales, y el recorte se hace en la PC. Los pasos sobre el worker, la descarga del modelo, el planchado y "Rehacer fondo" no aplican. Ver [CAPTURE_CONTRACTS.md](CAPTURE_CONTRACTS.md).

Estado al 3 de diciembre de 2026.

| Paso previo | Estado |
|---|---|
| Arreglo del build del worker | Subido a `master` (`889e12b`), junto con la Fase 0 (`f47eb07`) |
| CORS en los dos buckets de R2 | **Aplicado**: el preflight responde 204 en ambos, para producción y `localhost:3000` |
| Worker en producción | **Desplegado**: worker, sus `.wasm` y el wasm de Lottie responden 200 |
| Subida real de una foto a R2 | **Sin probar** (ver pendiente 1, sección 6) |

Producción: `https://sale-enzo.vercel.app`. Prueba siempre ahí, no contra una IP local (`http://192.168…`): la cámara, el micrófono y el worker necesitan HTTPS.

---

## 0. Despliegue

Vercel despliega solo desde GitHub: un push a `master` genera el despliegue de producción; un push a otra rama genera una vista previa. Las vistas previas no sirven para esta prueba porque su dirección no está en el CORS.

El despliegue con el arreglo ya está hecho. Puedes confirmarlo desde el celular; ambas direcciones deben responder (no 404):

- `https://sale-enzo.vercel.app/workers/image-worker.js` (se ve código JavaScript)
- `https://sale-enzo.vercel.app/lottie/dotlottie-player.wasm` (descarga un archivo)

Si siguen en 404: en Vercel → Settings → Build and Deployment, el **Build Command** no debe estar sobrescrito con `next build`; tiene que usar `npm run build`.

## 1. Variables en Vercel (Settings → Environment Variables, entorno Production)

Solo revisa que existan y tengan valor. Si cambias alguna, hay que volver a desplegar.

| Para qué | Variables |
|---|---|
| Supabase | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY` |
| Fotos (R2) | `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_ORIGINALS`, `R2_BUCKET_MEDIA`, `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` (debe estar presente al compilar) |
| Análisis, voz, texto, búsqueda | `OPENAI_API_KEY` (**clave activa y con saldo**) |
| Planchado | `GEMINI_API_KEY` |
| Carrito y venta | `CART_MERGE_SECRET`, `NEXT_PUBLIC_WHATSAPP_NUMBER` |
| Opcionales (tienen valor por defecto) | `OPENAI_CHAT_MODEL`, `OPENAI_VISION_MODEL`, `OPENAI_WEB_MODEL`, `OPENAI_TRANSCRIBE_MODEL`, `OPENAI_EMBEDDING_MODEL`, `GEMINI_IMAGE_MODEL`, `RETOUCH_PROVIDER` (si existe: `gemini`), `NEXT_PUBLIC_BG_PROVIDER` (si existe: `imgly`) |
| No se usan | `REPLICATE_API_TOKEN`, `REPLICATE_BG_VERSION`, `PHOTOROOM_API_KEY`: déjalas vacías o bórralas |

Análisis, voz y texto usan hoy **OpenAI**. Gemini **solo plancha**; esa prueba es además la que confirma que tu facturación de Gemini funciona.

## 2. Dar acceso al fotógrafo

1. Que se registre en `https://sale-enzo.vercel.app/register` (y confirme el correo) o entre con Google.
2. En Supabase → SQL Editor:
   ```sql
   update public.users set role = 'admin' where email = 'correo-del-fotografo'
   returning email, role;
   ```
   Debe devolver **una fila** con `admin`. Si no devuelve ninguna, el correo no coincide o todavía no se registró.
3. Que cierre sesión, vuelva a entrar y abra `/admin/capture/new`.

Es admin **total**: puede publicar, borrar productos, ver pedidos con datos de contacto y gastar en IA.

## 3. Prueba real

Usa wifi la primera vez (se descarga el modelo de recorte, decenas de MB). En iPhone, iOS 16.4 o superior. Crea datos reales y gasta centavos de IA.

| # | Qué tocar | Resultado esperado |
|---|---|---|
| 1 | En Safari o Chrome: `/login`, entra con tu cuenta admin | Sesión iniciada |
| 2 | Abre `/admin/capture/new` (o menú → **Dashboard** → **Capturar**) | Pantalla "Nuevo producto", paso **Fotos** |
| 3 | Casilla **Frente** → toma la foto. **Quédate en Fotos** | Subiendo original → Descargando modelo → Quitando fondo → Comprimiendo → Subiendo recortes → miniatura. Anota el tiempo |
| 4 | **Espalda** (obligatoria) y **Etiqueta**; prueba una desde el icono de galería. **Quédate en Fotos hasta que no quede ningún círculo girando** | Todas con miniatura y bien orientadas |
| 5 | Botón **Analizar con IA** | Rellena marca, talla y detalles; puede dejar campos vacíos o por revisar. Precio y estado los pones tú |
| 6 | Pasos **Producto** y **Variante**: usa el micrófono (permite el acceso) y también el botón de teclado | Rellena campos sin borrar lo que escribiste a mano |
| 7 | Paso **Producto** → **Verificar en la web** | Sugerencias con fuentes, o sin coincidencia. No aplica nada solo |
| 8 | Vuelve a **Fotos** → toca la miniatura de Frente → **Planchar con IA** (se cobra; máximo 2 intentos). No cambies de paso mientras trabaja | Aparece la pestaña **Planchada**. Compara: misma prenda, mismas manchas, menos arrugas. Acepta o vuelve al recorte |
| 9 | Paso **Precio**: estado, precio → **Generar con IA** | Descripción y nota de estado. Revísalas |
| 10 | Paso **Revisar** → **Publicar** | Aviso "publicado" |
| 11 | Abre la tienda (`/products`) y busca la prenda por nombre y por una descripción vaga | Aparece con tus fotos. Ver nota sobre la búsqueda más abajo |
| 12 | Repite 1 a 10 con el celular del fotógrafo | Igual que contigo |

Extra: con una cuenta **cliente**, entrar a `/admin/capture/new` debe redirigir a `/home`.

### Dos cosas que no debes hacer

- **No cambies de paso mientras procesan las fotos.** Según el código, la cola se corta al salir de Fotos. Si pasó, vuelve a Fotos y espera; si alguna queda en error, toca reintentar.
- **No uses "Rehacer fondo con BiRefNet".** Usa solo Replicate, que no está configurado: fallará. Si un recorte sale mal ("Revisar recorte"), repite la foto con un fondo que contraste.

## 4. Si algo falla, anota

Paso, hora, celular y navegador, texto exacto del error (captura de pantalla) y SKU (arriba, `SE-00…`).

| Lo que ves | Causa probable |
|---|---|
| "El worker de imágenes falló" | El worker no se desplegó (revisa la sección 0) o el navegador es antiguo |
| `presign 401` / `presign 500` | Sin sesión admin / faltan variables de R2 o de Supabase |
| `R2 upload original failed: network error` | CORS (¿estás en la dirección de producción exacta?) o conexión |
| `R2 upload … failed: 403` | Claves de R2 en Vercel incorrectas o sin permiso de escritura |
| `R2 upload … failed: 400` o `501` | Ver riesgo del checksum, abajo |
| "El procesamiento no responde" | Memoria del teléfono o red lenta al bajar el modelo |
| La miniatura no carga | `NEXT_PUBLIC_R2_PUBLIC_BASE_URL` ausente o distinta en Vercel |
| Falla análisis, voz, verificar o texto | Clave o saldo de OpenAI |
| `Gemini 4xx: …` al planchar | Facturación, cuota, clave o modelo de Gemini. El intento no se descuenta |

Para errores del servidor: Vercel → proyecto → **Logs**, a la hora anotada.

## 5. CORS de R2 (referencia, ya aplicado)

Cloudflare → R2 → bucket `sale-enzo-originals` → **Settings** → **CORS Policy** → Add/Edit → pegar → Save. Repetir en `sale-enzo-media`.

```json
[{ "AllowedOrigins": ["https://sale-enzo.vercel.app", "http://localhost:3000"],
   "AllowedMethods": ["PUT", "GET", "HEAD"],
   "AllowedHeaders": ["content-type"],
   "MaxAgeSeconds": 3600 }]
```

Coincide con lo que hace el navegador: sube con `PUT` enviando solo `content-type` (`src/workers/image.worker.ts:121`) y lee originales con `GET` sin cabeceras propias. La URL firmada solo exige la cabecera `host`. Si algún día usas dominio propio, agrégalo a `AllowedOrigins`.

## 6. Pendientes anotados (no corregidos)

1. **Riesgo sin verificar, puede bloquear la subida:** la URL firmada que genera el SDK de AWS incluye `x-amz-checksum-crc32=AAAAAA==` (checksum de un archivo vacío). Se han [reportado errores de R2 con ese parámetro](https://answeroverflow.com/m/1331234803575427096). Nunca se ha hecho una subida real contra estos buckets. Si la subida falla con 400 o 501, el arreglo probable está en `src/lib/r2.ts` (`requestChecksumCalculation: "WHEN_REQUIRED"`).
2. La cola de fotos se corta al cambiar de paso.
3. Si una foto nueva falla al primer intento, su fila queda en `processing`.
4. "Rehacer fondo con BiRefNet" sigue visible sin Replicate.
5. La URL firmada de `media` no lleva `Cache-Control`: las fotos se guardan sin la caché larga que el código pretende.
6. Búsqueda: la de solo texto devolvía 0 resultados y muchos productos no tienen perfil. Si el embedding falla al publicar, no avisa.
7. `docs/R2_SETUP.md` dice usar `raw_app_meta_data.role`; lo correcto es `public.users.role`.
8. Antes de abrir el acceso a más personas: tablas sin RLS y acciones sin comprobación de admin (`docs/QA_PIPELINE_REPORT.md`, sección 6).
