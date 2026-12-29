# Fase 1 — Correcciones de motor, métricas y navegación

Documento de cambios verificables. No incluye cuotas, resultados históricos ni
validación estadística: el modelo sigue marcado como **no validado**.

## Alcance

| # | Corrección | Archivos |
|---|------------|----------|
| 1 | Rejilla de marcadores renormalizada | `engine/manual-model.js` (nuevo), `app.js`, `index.html`, `sw.js` |
| 2 | URIs malformadas en el proxy de desarrollo | `dev-proxy.mjs` |
| 3 | Contadores del panel con datos reales | `engine/dashboard-metrics.js` (nuevo), `app.js`, `index.html`, `sw.js` |
| 4 | Atrás/adelante del navegador | `app.js` |
| 5 | Competición ausente o inválida | `engine/manual-model.js`, `engine/dashboard-metrics.js` |
| 6 | Token `--surface` y áreas seguras iOS | `styles.css` |
| 7 | Pruebas automatizadas | `package.json`, `tests/` |
| 8 | Integración continua | `.github/workflows/ci.yml` |

## Detalle

### 1. Rejilla de Poisson

La rejilla anterior (0–8 goles por equipo) no se renormalizaba: con λ 4.5/0.15
se perdía hasta un 4 % de la masa y el 1X2 sumaba 0.9597. Ahora la matriz se
construye hasta 15 goles (`MANUAL_MAX_GOALS`) y cada probabilidad se divide por
la masa total antes de agregar mercados. En el navegador, con Arsenal/Chelsea
(1.80 / 0.90 / 1.40 / 1.30, muestra 5): 48.4 % + 25.5 % + 26.1 % = 100.0 % y
residual 0.0000 %.

### 2. URIs malformadas

`decodeURIComponent` se ejecuta dentro de `try/catch` y responde `400 Bad
Request`; el handler completo está envuelto para responder `500` si algo más
falla. Antes, `GET /%E0%A4%A` lanzaba `URIError` y terminaba el proceso.

### 3. Contadores del panel

`ANÁLISIS DISPONIBLES` cuenta fixtures cuya liga es verificable y en los que
ambos equipos tienen al menos `MIN_SAMPLE_MATCHES` partidos anteriores a la
fecha del encuentro. `REVISIÓN T−30` cuenta `NS`/`TBD`. `APUESTAS APROBADAS`
permanece en 0 porque no existe cuota verificable. La lógica vive en
`engine/dashboard-metrics.js` (sin DOM) y `app.js` solo pinta el resultado.

### 4. Navegación

El clic de navegación usa `history.pushState`; la carga inicial usa
`replaceState`; `popstate` y `hashchange` restauran la vista desde el hash.

### 5. Competición

`normalizeLeague` descarta objetos, booleanos, `NaN` e `Infinity`, elimina
caracteres de control, colapsa espacios y limita a 80 caracteres. En las
métricas, un fixture sin liga numérica válida no se cuenta como analizable: el
almacén interpreta `null` como "cualquier competición" y sumaría partidos
ajenos.

### 6. Estilos

Se define `--surface: var(--panel)` (estaba referenciado sin definir) y se
añaden `env(safe-area-inset-*)` con fallback `0px` en la barra superior, el
contenido y la navegación inferior.

## Evidencia

```
$ npm run check
CHECK OK

$ npm test
tests 74
pass 74
fail 0
```

Cobertura de la suite: `poissonPmf`, renormalización y regresión del 4 %,
Dixon-Coles, validación histórica, almacén sin fuga temporal, value-engine,
backtest, métricas del panel, proxy real en un puerto efímero y contratos de UI.

## Fuera de alcance

- Sin cuotas de casas de apuestas ni resultados históricos nuevos.
- Sin cambios en GitHub Pages, Cloudflare Workers, KV ni secretos.
- El modelo no se declara validado: faltan resultados reales y calibración.
