# AGENTS.md

## Mercados estadísticos: devolución y liquidación

- `fairOdds(p, push) = (1 - push) / p` y `EV = p * cuota - (1 - push)`. La
  devolución (`push`) es la misma para las dos selecciones de una línea entera:
  `suma(p_ganar) + push = 1`, nunca `suma(p_ganar + push) = 1`.
- Las líneas enteras no publican selección «Exacto»; el `push` va como nota.
- Tarjetas: `cardSettlement` (`STANDARD`, `RED_DOUBLE`, `YELLOW_ONLY`) se aplica
  al total, equipos, mitades y validación. Perfil desconocido → `STANDARD` con
  `cardSettlement.fallback = true`.
- `confidenceFor` nunca devuelve `ALTA` con menos de 50 partidos.
- `validateFamily` devuelve `predictions[]` y `settlement`; sirve para probar que
  no hay lookahead.

## Informe de partido (flujo guiado)

- `engine/match-report.js` no calcula probabilidades: agrupa disponibilidad de
  datos, forma y `evaluateMarkets`. Toda la evaluación vive en
  `engine/market-catalog.js`.
- La procedencia se declara siempre (`REAL`, `SYNTHETIC_TEST_FIXTURE`, `MIXED`,
  `NONE`). 1X2 y goles solo se evalúan con registros `REAL`
  (`queryTeamMatches` excluye sintéticos), así que un informe con datos de
  prueba muestra RESULT en 0 mercados y lo explica en `notes`.
- La interfaz (`#match-report-form` en `index.html`, `renderMatchReport` en
  `app.js`) solo formatea el informe; si falta un mercado, la familia lista el
  motivo y qué importar (`IMPORT_HINTS`).
- La cuota mínima `(1 + umbral - push) / p` es la condición `EV >= umbral`
  despejada (`minimumOddsForEv`); no es un filtro aparte ni sustituye a la
  validación del modelo.
- «Analizar partido» (tarjetas de Partidos) y el botón «Generar informe»
  entran por la misma función `generateMatchReport()` de `app.js`: no hay un
  segundo motor. La petición se arma y se valida en
  `engine/report-request.js` (`reportRequestProblems` devuelve el motivo por
  campo; un nombre ambiguo exige ID en vez de elegir uno al azar).
- Sin calendario (no configurado, con error o vacío) `renderFixturesList`
  pinta tarjetas con el partido real más reciente de cada liga-temporada
  importada y avisa de que no es el calendario oficial. Un partido ya jugado
  solo cambia la fecha a hoy: el kickoff es el que elige el usuario.
- Si el equipo no existe en los históricos, el informe se limpia
  (`lastMatchReport = null`) y no queda un resultado anterior en pantalla.
- Regresión en `tests/report-request.test.js` y en las pruebas de contrato de
  `tests/ui-import-contract.test.js` («Analizar partido»).

## Procedencia: lo sintético nunca es REAL

- `hasSyntheticMarker()` (`engine/manual-import.js`) reconoce `synthetic`,
  `isSynthetic`, `syntheticFixture`, `testFixture`, `isTestFixture`, `test`,
  `dataSource/source` sintético o `provenance.verification === "SYNTHETIC"`.
  Una marca de prueba gana siempre: ni la puerta canónica ni la de
  API-Football pueden convertirla en `REAL`, ni aunque el mismo objeto diga
  `dataSource: "REAL"`.
- Un archivo de API-Football con `synthetic: true` en la raíz entra completo
  como `SYNTHETIC_TEST_FIXTURE`; si la marca está en un solo fixture, solo ese
  fixture cambia.
- Los registros de prueba no generan tarjetas de «Analizar partido» ni
  publican mercados: `localFixtureCandidates` filtra `REAL` y el informe
  declara el origen.

## Históricos por equipo (dos equipos con estadísticas)

- `engine/team-history-ingestion.js` descarga los últimos partidos de un equipo
  con `fixtures?team=&league=&season=` (1 solicitud) y
  `fixtures/statistics?fixture=` (1 por partido). Devuelve corners, tarjetas,
  tiros, tiros a puerta, faltas y fueras de juego normalizados con
  `normalizeMatchStats`.
- `scripts/ingest-teams.mjs` es el único camino previsto para traer esos datos:
  `--teams 50,52 --league 39 --season 2025 --per-team 10 --max-requests 25`.
  `--max-requests` es un techo duro; un partido ya guardado no se vuelve a
  pedir; `--dry-run` calcula el plan sin clave ni red.
- La clave sale solo de `API_FOOTBALL_KEY` y nunca se imprime. Los datos van a
  `AXIOM_DATA_DIR` (fuera del repositorio) y a
  `exports/axiom-<liga>-<temporada>-teams.json`, que es el archivo que consume
  el importador manual de la PWA.
- `localFixtureCandidates` solo acepta registros `REAL`: con históricos de
  prueba no hay tarjeta y la lista explica que los sintéticos no sirven para el
  informe (no se calculan mercados con ellos).
- `datasetStore.replaceAll()` / `clear()` no actualizan por sí solos la caché en
  memoria: hay que asignar `historicalCache` en el mismo bloque o el informe,
  el panel y las tarjetas siguen leyendo el dataset anterior hasta recargar.

## Procedencia, ventana temporal y trazabilidad

- Procedencia estricta: `PROVENANCE_MODES` (`REAL`, `TEST`) y `MIXED_POLICY`
  (`BLOCK` por defecto, `EXCLUDE`) en `engine/market-catalog.js`.
  `splitByProvenance` separa `real`, `synthetic` y `unlabelled`; un registro sin
  `dataSource: "REAL"` no cuenta como real.
- Conjunto mixto (reales + prueba) → `provenance.blocked = true`: ningún mercado
  publica `probabilities`, `fairOdds` ni EV, y todos llevan el mismo `reason`.
  Es la política por defecto del motor y del informe.
- El modo de pruebas es explícito (`includeSynthetic: true`), se etiqueta como
  `TEST` y el informe añade una nota de que no son recomendaciones.
- Frontera temporal estricta: un partido con `date === kickoff` **no** es
  histórico. `buildMatchReport` usa `time < referenceMs`; `queryTeamMatches` y
  `previousMatches` usan la misma comparación. Forma, H2H y muestra de mercados
  salen de la misma ventana, así que deben coincidir.
- El kickoff se construye con `engine/time-zone.js`
  (`zonedDateTimeToUtc({date, time, timeZone})`, IANA vía `Intl`). La interfaz
  envía fecha, hora y zona; el informe muestra la hora local y su equivalente
  UTC (`reference.zoneLabel` / `reference.utcLabel`).
- `traceability` del informe: modo, referencia, registros considerados/usados/
  excluidos (reales y de prueba) y el manifiesto de importación
  (`id`, `fixtures`, `status`, `checksum`) que cubre la liga.
- Contrato de importación: `dataSource: "REAL"`, `season` coherente con la fecha
  y `fetchedAt` no anterior al partido (más de 24 h de desfase se rechaza como
  «date futura respecto a la ingesta»). Un registro rechazado no entra en forma
  ni en mercados.
- El service worker precarga el cierre transitivo de módulos; hay test que falla
  si se añade un `import` sin añadirlo a `CORE` en `sw.js`.

## Mercados sin muestra publicable

- `distributionFor` devuelve `null` cuando la media es `<= 0`. Ninguna familia
  debe desreferenciarlo: `cornersFamily` y `cardsFamily` envuelven cada grupo de
  mercados en `if (distribution)` y, si no queda ningún mercado, devuelven una
  entrada con `reason` («la media … es cero»). El informe nunca debe romperse
  por una muestra degenerada: se abstiene y lo explica.
- Regresión cubierta en `tests/market-catalog.test.js` («una muestra con medias
  cero no rompe el informe») y `tests/report-pipeline.test.js` (importación →
  informe).

## Exportación del informe

- `engine/report-export.js` → `reportToMarkdown(report, { competition, generatedAt })`
  genera el mismo contenido que la interfaz (procedencia, registros, manifiesto,
  muestra, mercados con probabilidad y cuota justa). Es una función pura: se
  prueba en `tests/report-export.test.js` sin DOM.
- La interfaz expone el módulo como `window.AXIOM_REPORT_EXPORT`; el botón
  «Copiar informe» (`data-report-action="copy"`) usa el portapapeles y, si no
  está disponible, descarga `axiom-informe-<fecha>.md`.
- Añadir un módulo nuevo obliga a incluirlo en `CORE` de `sw.js` y a subir
  `CACHE`; `tests/ui-import-contract.test.js` lo verifica. Lo mismo vale para
  cualquier cambio en `index.html`, `app.js` o `styles.css`: si `CACHE` no
  sube, una PWA ya instalada sigue sirviendo el shell anterior y la interfaz
  se comporta como el código viejo aunque el motor ya esté actualizado.
- `window.AXIOM_REPORT_EXPORT` debe exponer `reportScopeLabel` junto a
  `reportToMarkdown`: la cabecera, el Markdown y el Historial usan la misma
  etiqueta de alcance. Si falta, `app.js` cae en su etiqueta local y pierde la
  temporada.

## Registro de informes (seguimiento local)

- `engine/report-log.js` guarda una foto del informe en
  `axiom-football-report-log-v1`: equipos, kickoff, procedencia, manifiesto y
  cada mercado publicado con su probabilidad y cuota justa. Tope de 100 fotos y
  una sola por partido (se reemplaza la anterior).
- El Historial muestra «INFORMES GUARDADOS» y la lista con borrado individual.
  Sin resultados verificados no se calcula ROI ni calibración: las métricas
  siguen en «—».
- `renderReportLog` se ejecuta al cargar y otra vez cuando termina la carga de
  módulos (`axiom:history-ready`), porque `app.js` es script clásico y corre
  antes que los `import`.

## Cobertura por mercado

- Cada mercado informa la cobertura del dato que realmente lo alimenta. En
  `shotsFamily` la muestra y la confianza se calculan por campo
  (`shotsTotal`, `shotsOnTarget`, `fouls`, `offsides`); heredarlas de
  `shotsTotal` publicaba mercados con 12 partidos como «Muestra: 0 · Cobertura:
  0%». Regresión en `tests/market-catalog.test.js`.
- La tarjeta de cada equipo declara las ligas de su muestra cuando mezcla más
  de una, y el informe exportado añade la columna «Ligas de la muestra». Con
  `leagueId` nulo el motor agrupa todas las competiciones del equipo: decirlo es
  obligatorio, no opcional.

## Interfaz y PWA (auditoría funcional 1.0)

- Los filtros de la vista Partidos (`#fixture-search`, `#competition-filter`)
  deben aplicarse también a las tarjetas locales de `localFixtures()`, no solo
  al calendario del Worker. `fixtureMatchesFilters` compara por nombre de liga
  resuelto (`fixtureLeagueLabel`): las tarjetas locales traen `leagueId`, no
  `league`, y filtrar por `league` las descartaba todas.
- Un informe guardado es una foto: se abre en `#report-log-detail` con sus
  mercados, probabilidad, cuota justa y manifiesto, sin recalcular. Se renderiza
  en tarjetas (`.snapshot-market`), no en tabla, para que sea legible a 390 px.
- Iconos instalables: `assets/icon-180.png` (apple-touch-icon),
  `icon-192.png` y `icon-512.png` (manifest, 512 también maskable). Se generan
  desde `assets/icon.svg` con Chromium headless; si cambia el SVG hay que
  regenerarlos o iOS/Android mostrarán el icono antiguo.
- La barra inferior móvil se desplaza en horizontal; `showView` hace
  `scrollIntoView` de la pestaña activa para que un enlace directo a `#sistema`
  no deje la pestaña fuera de pantalla.
- «Cobertura del calendario» mide solo las próximas 24 h de la fuente deportiva.
  Los históricos importados se cuentan en Sistema (`historical-summary`): no
  mezclar ambos números en la misma etiqueta.

## Arranque del motor (R1)

- El bootstrap vive en `engine/bootstrap.js`, no en un `<script type="module">`
  estático de `index.html`. Un módulo estático rechazado no aparece ni en
  consola: la app quedaba navegable pero sin motor y sin explicación.
- `bootEngine()` carga cada módulo por separado, publica `window.AXIOM_ENGINE_STATE`
  (`loading` / `ready` / `failed`, con `failures: [{ module, label, reason }]`) y
  emite `axiom:engine-loading`, `axiom:engine-ready` y `axiom:engine-failed`
  (más los eventos heredados `axiom:analytics-ready` y `axiom:history-ready`).
- Si falta un módulo **no se publica ningún espacio de nombres a medias**:
  `AXIOM_ANALYTICS` y compañía solo existen cuando la carga es completa.
- `describeEngineError` reduce el mensaje a «módulo + motivo»: nunca URL
  absolutas, parámetros de consulta ni stack.
- `app.js` pinta `#engine-notice` (visible en todas las vistas), con lista de
  módulos caídos, diagnóstico plegable y «Reintentar carga»
  (`window.AXIOM_ENGINE_RETRY`). El reintento reimporta
  `engine/bootstrap.js?retry=N` para no reutilizar el módulo fallido en caché.
- Mientras carga no hay aviso de error; a los 12 s sin estado se avisa igual
  (el arranque pudo no ejecutarse nunca). Pruebas en
  `tests/engine-bootstrap.test.js`.

## Service worker

- `CORE` no puede repetir rutas: `Cache.addAll()` rechaza peticiones duplicadas
  y **el install falla entero** (la PWA se queda sin worker y sin offline, sin
  ningún error visible). Regresión cubierta en `tests/ui-contract.test.js`.
- El install usa `cache.add()` por entrada con `Promise.allSettled`: un recurso
  caído degrada el precache, no lo tumba.
- El registro en `app.js` avisa por `console.warn` si falla; antes se silenciaba.

## Registrar módulos del motor (trampa que cuesta una tarde)

- `engine/bootstrap.js` **solo carga** los módulos listados en `ENGINE_MODULES`.
  `at(specifier)` devuelve `loaded.get(specifier) ?? {}`, así que un módulo que
  no está en la lista produce un espacio de nombres con las claves en
  `undefined` en vez de un error visible: `window.AXIOM_TEAMS.resolveTeam` no es
  una función y la interfaz cae en su respaldo silencioso.
- Al añadir un módulo hay que tocar tres sitios: `ENGINE_MODULES`, el bloque de
  `namespaces()` que lo expone y `CORE` de `sw.js` (para el modo offline).
- Los respaldos de la interfaz deben avisar por consola la primera vez que se
  usan; un respaldo mudo convierte un fallo de carga en un «no se encontró» que
  parece un problema de datos.

## Históricos reales

- `scripts/collect-football-data.mjs` descarga football-data.co.uk y escribe en
  `../axiom-data` (fuera del repo, `axiom-data/` está en `.gitignore`). Nunca
  usa claves ni API-Football.
- El resultado final sale solo de `FTHG`/`FTAG`; `HTHG`/`HTAG` van a
  `homeGoalsHT`/`awayGoalsHT`. Un descanso mayor que el final se anula y se
  registra como incidencia, nunca se corrige en silencio.
- Los IDs de equipo son propios (`AXIOM_HASH`, 900000–999999) y viven en
  `team-registry.json`; los de partido empiezan en 800000000 para no chocar con
  los de API-Football.
- Cobertura de la fuente: goles, descanso, corners, tarjetas, faltas, tiros,
  tiros a puerta y fuera de juego. No hay mitades de corners/tarjetas ni
  jugadores: esos mercados se abstienen con motivo.

## Vista Partidos

- `#view-partidos` abre con la lista de históricos importados
  (`engine/historical-browser.js` + `renderHistoricalMatches()`), no con el
  formulario. El formulario está al final y sigue siendo el único punto de
  cálculo (`generateMatchReport`).
- El calendario de próximos encuentros depende del Worker: si la consulta falla,
  `#fixtures-diagnostic` muestra el error real, la URL configurada y un botón
  para reintentar. Nunca se rellenan huecos con partidos inventados.
- Un partido histórico se analiza con `openHistoricalReport()` (lo usan
  `analyzeHistoricalMatch()` y `analyzeFixture()` cuando el partido es `LOCAL`):
  rellena el formulario en UTC con el kickoff del partido, marca
  `historicalContext` y el informe sale con la etiqueta
  `RETROSPECTIVE_LABEL` (`engine/report-export.js`), también en la copia
  Markdown y en la foto guardada.
- El calendario de «Próximas 24 h» solo lista partidos del Worker: los
  históricos nunca se pintan ahí. Si no hay calendario, la sección remite a
  «Históricos importados».
- `kickoffPrecision`: `"time"` solo cuando la fuente publica hora (API-Football).
  Todo lo demás es `"date"` y la interfaz muestra «Hora no disponible en la
  fuente»; el mediodía UTC es referencia de cálculo, nunca hora del partido.
- La búsqueda de equipos (lista y calendario) usa `matchQueryTokens()` de
  `engine/team-resolver.js`: alias (`utd`→`united`, `ath`→`athletic`), prefijos
  y sin tildes.
- La build de pruebas incluye `data/*.json` y el botón «Cargar paquetes
  incluidos»; `probeBundledPackages()` lo oculta cuando no hay `data/_manifest.json`.

## Backtest walk-forward (validación fuera de muestra)

- `npm run backtest` ejecuta `backtest/run.mjs` sobre el protocolo
  `docs/BACKTEST_VALIDATION_PROTOCOL.md`: bloques de 28 días, historia solo
  anterior al bloque y liquidación real de cada mercado.
- Configuraciones congeladas en `backtest/configs/` (liga completa y por
  temporada). No se ajustan parámetros mirando el bloque de prueba.
- Artefactos en `artifacts/backtest/<run-id>/` (ignorado por Git): `manifest.json`
  con SHA, huella del motor y checksums; `leakage-controls.json`;
  `coverage.json`; `predictions.jsonl`; `metrics.json`; `report.md`.
- El motor no se modifica: el backtest importa `buildMatchReport` en lectura.
  Cualquier veredicto distinto de `NO_VALIDADO` exige criterio aprobado antes de
  ver resultados y un nuevo bloque de prueba no utilizado.
- Mercados no liquidables con la fuente actual: mitades de corners/tarjetas,
  fueras de juego y jugadores. ROI/EV: `NO EVALUABLE` (sin cuotas históricas).

## Estado del modelo (integridad de validación)

- El estado oficial vive en `engine/model-validation.js` y es **NO_VALIDADO**.
  Solo cambia si una huella de ejecución aparece en `APPROVED_PROTOCOL_RUNS`,
  lista vacía que se edita a mano tras revisar el protocolo.
- `evaluateModelValidationStatus()` es diagnóstico: puede devolver
  `thresholdsMet: true` y `canRequestReview: true`, pero nunca
  `isModelValidated: true`. Ignora cualquier `isModelValidated` que envíe el
  llamante.
- `engine/backtest.js` es el diagnóstico interno del navegador: devuelve
  `source: "LEGACY_BACKTEST"` y `canChangeModelStatus: false`. Sus baselines de
  Over 2.5 y BTTS salen de la frecuencia histórica de la liga (uniforme = 0.5),
  nunca de las probabilidades del modelo.
- `analyzeMatch()` deriva la validación de `protocolRunChecksum`, no de una
  bandera del llamante: un resultado del backtest antiguo no aprueba valor.
- La interfaz presenta ese cálculo como «diagnóstico interno» y muestra siempre
  el estado oficial; el backtest walk-forward del protocolo es `npm run backtest`.
