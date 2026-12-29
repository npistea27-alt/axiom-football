# Alinear GitHub Pages con `main`

Documento de trabajo de la Fase 1. **No se ha modificado ninguna configuración de
GitHub Pages.** Este archivo describe el estado verificado y las opciones para
corregirlo, con sus riesgos y su plan de reversión.

## 1. Estado verificado (evidencia)

Consultado con la API de GitHub el 2026-12-29:

| Dato | Valor |
| --- | --- |
| Fuente de Pages | rama `feat/stabilize-worker-and-pwa`, ruta `/`, build legacy |
| Último despliegue | `0736caa` — "fix(api): align client contract with worker response" |
| `main` | `b90c031` — "feat: activate evidence-based market analysis" |
| Ramas remotas | `main` (`b90c031`) y `feat/stabilize-worker-and-pwa` (`0736caa`) |
| Divergencia | `main` y la rama publicada difieren en 6 commits cada una |
| Commit no publicado en `main` | `3d17bfe` — "data: import Liga BetPlay historical dataset" |
| Workflows | solo `pages-build-deployment` (dinámico de GitHub) |
| URL pública | `https://npistea27-alt.github.io/axiom-football/` |
| Worker que consume la PWA | `axiom-football-api-staging…workers.dev` |

Consecuencias:

1. Lo que se publica no es lo que está en `main`; cualquier cambio en `main`
   (incluida esta fase) no llega a producción hasta cambiar la fuente.
2. Producción no tiene los módulos de análisis manual, historial ni importador.
3. Si alguien fuerza push sobre `main`, producción no se entera (y viceversa).
4. No hay staging real: el único entorno publicado usa un Worker llamado
   "staging", así que producción depende de un backend etiquetado como staging.

## 2. Opciones (de menor a mayor control)

### Opción A — Cambiar la fuente de Pages a `main`

Settings → Pages → Source: "Deploy from a branch" → `main` / `/`.

- Ventaja: una sola rama de verdad, sin divergencia.
- Riesgo: publica de inmediato todo lo que hoy solo está en `main`, incluido el
  dataset histórico de BetPlay (`3d17bfe`) cuya procedencia no está verificada
  en el repositorio. También publica código que nunca pasó por revisión en
  producción.
- Riesgo: si el sitio se rompe, no hay rama de respaldo publicada.
- Reversión: volver a seleccionar la rama anterior (`0736caa`) y esperar el
  redespliegue (1–2 min). Los clientes con service worker reciben el shell
  nuevo en la siguiente carga (estrategia network-first para HTML/JS/CSS).

### Opción B — Rama de publicación protegida (recomendada)

1. Crear `release` desde el commit que se quiera publicar.
2. Settings → Pages → Source: `release` / `/`.
3. Proteger `release`: solo merges desde `main` vía pull request.
4. A partir de ahí: `main` = integración, `release` = producción.

- Ventaja: control explícito de qué llega a producción y rollback trivial
  (revertir el merge en `release`).
- Coste: un paso manual por release; hay que evitar commits directos a
  `release`.
- Reversión: mover el puntero de `release` al commit anterior.

### Opción C — Publicar con GitHub Actions (`actions/deploy-pages`)

Settings → Pages → Source: "GitHub Actions", más un workflow que construya el
artefacto solo si `npm test` pasa.

- Ventaja: la verificación ocurre antes del despliegue y queda registrada.
- Coste: requiere permisos `pages: write` e `id-token: write` y una ventana de
  transición; el repositorio no tiene build, así que el workflow solo copia
  archivos estáticos.
- Riesgo: un error en el workflow deja el sitio sin actualizar (no lo rompe,
  pero se queda en la versión anterior).

### Opción D — Cloudflare Pages (fase posterior)

Permitiría previews por pull request, headers de seguridad y control de caché.
No se aborda en Fase 1 porque implica mover el hosting.

## 3. Recomendación

Opción B, y solo después de:

1. Congelar la rama publicada (no aceptar más commits en
   `feat/stabilize-worker-and-pwa`, hoy en `0736caa`).
2. Revisar `3d17bfe` (dataset BetPlay) y decidir si se mantiene en `main`.
3. Probar `main` en local con `node dev-proxy.mjs` (sirve el árbol actual en
   `http://127.0.0.1:8080`).
4. Verificar el Worker: `GET /api/health` y `GET /api/fixtures` con el origen
   `https://npistea27-alt.github.io`.

## 4. Checklist antes de cambiar la fuente

- [ ] `npm test` en verde sobre el commit a publicar.
- [ ] `curl -s https://<worker>/api/health` responde `ok: true`.
- [ ] El origen `https://npistea27-alt.github.io` sigue permitido por CORS.
- [ ] `config.js` apunta al Worker correcto (hoy: staging).
- [ ] El service worker sube de versión (`CACHE`) para invalidar el shell.
- [ ] Existe una rama/commit de rollback identificado por SHA.

## 5. Después del cambio

- Confirmar `GET /` devuelve el HTML nuevo (buscar el texto del último cambio).
- Revisar la pestaña Application → Service Workers: `CACHE` debe ser la nueva.
- Verificar que las vistas cargan datos reales del Worker y que los contadores
  del panel muestran valores reales (no "—") cuando hay fixtures.
- Registrar la fecha y el SHA publicado en este documento.

## 6. Riesgos conocidos que este cambio no resuelve

- El Worker de producción es el de staging; separar staging/producción es una
  tarea de Fase 2 (requiere cuenta de Cloudflare).
- No hay cuotas reales: la PWA no debe mostrar valor esperado ni "apuestas
  aprobadas" hasta conectar un proveedor verificado.
- El dataset histórico de `main` no tiene validación de procedencia en el
  repositorio.
