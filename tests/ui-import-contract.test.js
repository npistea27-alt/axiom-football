import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync("index.html", "utf8");
const app = readFileSync("app.js", "utf8");
const matchReport = readFileSync("engine/match-report.js", "utf8");
const sw = readFileSync("sw.js", "utf8");
const css = readFileSync("styles.css", "utf8");
const manualImport = readFileSync("engine/manual-import.js", "utf8");
const bootstrap = readFileSync("engine/bootstrap.js", "utf8");
const intake = readFileSync("engine/report-intake.js", "utf8");

const REQUIRED_IDS = [
  "historical-import-form",
  "historical-json-file",
  "historical-format",
  "historical-csv-delimiter",
  "historical-source-confirm",
  "historical-confirm-btn",
  "historical-cancel-btn",
  "historical-clear-btn",
  "historical-import-status",
  "historical-preview",
  "historical-summary",
  "historical-integrity",
  "historical-backtest-btn",
  "historical-backtest",
  "historical-stats-file",
  "historical-stats-preview-btn",
  "historical-stats-confirm-btn",
  "historical-stats-preview",
  "stat-markets-form",
  "stat-markets-settlement",
  "stat-markets-home",
  "stat-markets-away",
  "stat-markets-league",
  "stat-markets-reference",
  "stat-markets-status",
  "stat-markets-tabs",
  "stat-markets-results"
];

test("la interfaz incluye vista previa, confirmación, cancelación e integridad", () => {
  for (const id of REQUIRED_IDS) {
    assert.match(html, new RegExp(`id="${id}"`), `falta el elemento ${id}`);
  }
});

test("la PWA carga el motor de importación, el almacén y los mercados", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/manual-import\.js"/);
  assert.match(bootstrap, /specifier:\s*"\.\/dataset-store\.js"/);
  assert.match(bootstrap, /specifier:\s*"\.\/market-catalog\.js"/);
  assert.match(bootstrap, /specifier:\s*"\.\/family-validation\.js"/);
  assert.match(bootstrap, /AXIOM_IMPORT: \{/);
  assert.match(bootstrap, /AXIOM_VALIDATION: \{/);
  assert.match(bootstrap, /AXIOM_MARKETS: \{/);
});

test("app.js conecta la evaluación por familias y la validación walk-forward", () => {
  assert.match(app, /evaluateMarkets/);
  assert.match(app, /validateFamily/);
  assert.match(app, /buildStatsPreview/);
  assert.match(app, /applyStatsImport/);
  assert.match(app, /DATA INSUFICIENTES|DATOS INSUFICIENTES/);
});

test("app.js usa el motor de importación y el almacén persistente", () => {
  assert.match(app, /createBrowserDatasetStore/);
  assert.match(app, /buildImportPreview/);
  assert.match(app, /applyImport/);
  assert.match(app, /buildImportManifests/);
  assert.match(app, /runWalkForwardBacktest/);
  assert.match(app, /historical-csv-delimiter/);
});

test("app.js delega el dataset histórico en el almacén y no usa la clave antigua", () => {
  assert.doesNotMatch(app, /HISTORICAL_KEY/);
  assert.doesNotMatch(app, /axiom-football-historical-dataset-v1/);
  assert.doesNotMatch(app, /localStorage\.(get|set|remove)Item\(HISTORICAL/);
});

test("el motor de importación no hace llamadas de red", () => {
  assert.doesNotMatch(manualImport, /\bfetch\s*\(/);
  assert.doesNotMatch(manualImport, /XMLHttpRequest/);
  assert.doesNotMatch(manualImport, /api-sports\.io/);
});

test("el service worker cachea los módulos nuevos y sube la versión", () => {
  const cacheVersion = Number(/axiom-football-shell-v(\d+)/.exec(sw)?.[1] || 0);
  assert.ok(cacheVersion >= 13, `la caché debe ir por delante de v13, es v${cacheVersion}`);
  for (const file of [
    "./engine/manual-import.js",
    "./engine/dataset-store.js",
    "./engine/ingestion-manifest.js",
    "./engine/backtest.js",
    "./engine/model-validation.js",
    "./engine/match-stats-schema.js",
    "./engine/market-models.js",
    "./engine/market-catalog.js",
    "./engine/family-validation.js"
  ]) {
    assert.ok(sw.includes(file), `el service worker no cachea ${file}`);
  }
});

test("los estilos cubren la vista previa, la tabla de rechazos y los mercados", () => {
  assert.match(css, /\.historical-preview/);
  assert.match(css, /\.historical-table/);
  assert.match(css, /\.historical-metrics/);
  assert.match(css, /\.market-tabs/);
  assert.match(css, /\.market-table/);
  assert.match(css, /\.confidence-badge/);
});

test("el motor de mercados no hace llamadas de red", () => {
  const catalog = readFileSync("engine/market-catalog.js", "utf8");
  const models = readFileSync("engine/market-models.js", "utf8");
  const validation = readFileSync("engine/family-validation.js", "utf8");
  for (const source of [catalog, models, validation]) {
    assert.doesNotMatch(source, /\bfetch\s*\(/);
    assert.doesNotMatch(source, /api-sports\.io/);
  }
});

test("el panel declara la devolución y el perfil de tarjetas", () => {
  assert.match(html, /value="RED_DOUBLE"/);
  assert.match(html, /value="YELLOW_ONLY"/);
  assert.match(app, /function marketEv\(probability, odds, push = 0\)/);
  assert.match(app, /devolución/);
  assert.match(app, /no es una recomendación/);
  assert.match(app, /cardSettlement: settlement/);
});

test("las reglas de aprobación usan las fórmulas con devolución", () => {
  assert.match(html, /<code>\(1 − P_devolución\) \/ P_ganar<\/code>/);
  assert.match(html, /<code>\(1\.05 − P_devolución\) \/ P_ganar<\/code>/);
  assert.doesNotMatch(html, /1\.05 × \(1 − P_devolución\)/, "la cuota mínima debe ser el EV despejado, no un factor sobre la cuota justa");
  assert.match(html, /Cuota mínima para EV ≥ \+5 % \(informativa\)/);
  assert.match(html, /La cuota mínima no es un filtro aparte/);
  assert.match(html, /<code>\(P_ganar × cuota\) − \(1 − P_devolución\)<\/code>/);
  assert.doesNotMatch(html, /<code>1 \/ P<\/code>/, "no debe quedar la cuota justa antigua");
  assert.doesNotMatch(html, /<code>\(P × cuota\) − 1<\/code>/, "no debe quedar el EV antiguo");
  assert.match(html, /La devolución no se publica como selección/);
});

test("la interfaz no reimplementa la fórmula del valor esperado", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/market-models\.js"/);
  assert.match(bootstrap, /AXIOM_MARKETS:[\s\S]*?expectedValue:\s*models\.expectedValue[\s\S]*?fairOdds:\s*models\.fairOdds/);
  assert.match(app, /engine\.expectedValue\(probability, odds, push\)/);
  assert.doesNotMatch(app, /probability \* odds - 1/);
});

test("la liquidación de tarjetas explica la segunda amarilla", () => {
  assert.match(html, /Segunda amarilla y liquidación/);
  assert.match(html, /cuenta 2 con «Amarilla 1 · roja 1», 3 con «Amarilla 1 · roja 2» y 1 con «Solo amarillas»/);
  assert.match(html, /Si tu casa liquida distinto/);
});

test("el informe de partido usa el motor existente y se declara no validado", () => {
  assert.match(html, /id="match-report-form"/);
  assert.match(html, /id="match-report-output"/);
  assert.match(html, /id="report-teams"/);
  assert.match(bootstrap, /specifier:\s*"\.\/match-report\.js"/);
  assert.match(bootstrap, /AXIOM_REPORT:[\s\S]*?buildMatchReport:\s*report\.buildMatchReport[\s\S]*?MODEL_STATUS:\s*report\.MODEL_STATUS/);
  assert.match(app, /reportApi\.buildMatchReport\(\{/);
  assert.match(app, /Modelo <b>NO VALIDADO<\/b>/);
  assert.doesNotMatch(app, /probabilidad garantizada|beneficio garantizado/i);
});

test("el service worker sirve también el módulo de informes", () => {
  assert.match(sw, /"\.\/engine\/match-report\.js"/);
});

test("el motor de informes delega la evaluación en el catálogo de mercados", () => {
  assert.match(matchReport, /import \{[^}]*evaluateMarkets[^}]*\} from "\.\/market-catalog\.js"/);
  assert.match(matchReport, /evaluateMarkets\(\{/);
  assert.doesNotMatch(matchReport, /Math\.exp\(|poisson|dixon/i, "el informe no debe reimplementar modelos");
  assert.match(matchReport, /time < referenceMs/, "la frontera temporal debe ser estricta");
  assert.doesNotMatch(matchReport, /time <= referenceMs/, "un partido en la referencia no es histórico");
  assert.match(matchReport, /mixedPolicy/, "el informe debe poder bloquear conjuntos mixtos");
});

test("el informe ofrece copia con trazabilidad y el shell precarga el exportador", () => {
  assert.match(app, /data-report-action="copy"/, "el botón de copiar debe existir en el informe");
  assert.match(app, /AXIOM_REPORT_EXPORT/);
  assert.match(app, /reportToMarkdown\(reportWithSelection\(lastMatchReport\.report\)/, "la copia respeta los mercados seleccionados");
  assert.match(app, /snapshotFromReport\(reportWithSelection\(lastMatchReport\.report\)/, "el guardado respeta los mercados seleccionados");
  assert.match(app, /navigator\.clipboard\.writeText/);
  assert.match(app, /axiom-informe-\$\{day\}\.md/, "si no hay portapapeles debe descargar el informe");
  assert.match(sw, /report-export\.js/, "el service worker debe precargar el exportador");
  assert.match(bootstrap, /reportToMarkdown:\s*exportReport\.reportToMarkdown/, "el arranque debe exponer el exportador");
});

test("la interfaz, el Markdown y el Historial comparten la etiqueta de alcance", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/report-export\.js"/);
  assert.match(bootstrap, /AXIOM_REPORT_EXPORT:[\s\S]*?reportScopeLabel:\s*exportReport\.reportScopeLabel[\s\S]*?reportToMarkdown:\s*exportReport\.reportToMarkdown/);
  assert.match(app, /exportApi\.reportScopeLabel\(report, \{ leagueLabel: leagueName \}\)/);
  assert.match(app, /competition: lastMatchReport\.competition/, "el registro guarda la misma etiqueta");
  assert.doesNotMatch(app, /"Todas las competiciones";/, "la interfaz no puede inventar el alcance");
  assert.match(html, /id="report-season"/, "el formulario declara la temporada");
  assert.match(app, /season: \$\("#report-season"\)\?\.value \|\| null/);
});

test("el informe se puede guardar y aparece en el Historial", () => {
  assert.match(app, /data-report-action="save"/);
  assert.match(html, /id="report-log-list"/);
  assert.match(html, /id="h-reports"/);
  assert.match(bootstrap, /AXIOM_REPORT_LOG:[\s\S]*?appendSnapshot:\s*log\.appendSnapshot[\s\S]*?snapshotFromReport:\s*log\.snapshotFromReport/);
  assert.match(app, /axiom-football-report-log-v1/);
  assert.match(app, /function saveMatchReport\(/);
  assert.match(app, /function renderReportLog\(/);
  assert.match(app, /data-report-log-delete/);
});

test("el service worker precarga el registro de informes", () => {
  assert.match(sw, /\.\/engine\/report-log\.js/);
  // La versión debe subir cuando cambia el shell; si no, una PWA instalada
  // sigue sirviendo el HTML y el CSS antiguos (visto con el selector de temporada).
  const version = sw.match(/const CACHE = "axiom-football-shell-v(\d+)"/);
  assert.ok(version, "el service worker declara una versión de caché numérica");
  assert.ok(Number(version[1]) >= 21, `caché del shell al día (actual v${version[1]})`);
});

test("«Analizar partido» ejecuta el mismo motor que el formulario", () => {
  assert.match(app, /data-analyze-id="\$\{esc\(f\.id\)\}"[^>]*>Analizar partido</, "la tarjeta publica el botón");
  assert.match(app, /\[data-analyze-id\]/, "hay un listener de clic para el botón");
  assert.match(app, /if \(fixture\) analyzeFixture\(fixture\);/, "el clic llama al análisis compartido");
  assert.match(app, /function analyzeFixture\(fixture\)/, "existe el punto de entrada del botón");
  assert.match(app, /return generateMatchReport\(\);/, "el botón usa el generador del formulario");
  assert.doesNotMatch(app, /renderSelectedMatchAnalysis/, "no queda un segundo motor paralelo");
  assert.doesNotMatch(app, /analytics\.analyzeMatch\(\{\s*fixtureId/, "el botón no analiza por su cuenta");
  assert.match(app, /\$\("#match-report-form"\)\?\.addEventListener\("submit", async \(event\) => \{\s*event\.preventDefault\(\);[\s\S]{0,160}?await generateMatchReport\(\);/, "el formulario y el botón comparten entrada");
});

test("el informe se limpia antes de recalcular y avisa de lo que falta", () => {
  assert.match(app, /matchReport = null;\s*renderMatchReport\(null\);/, "no se reutiliza el informe anterior");
  assert.match(app, /lastMatchReport = null;/, "un informe limpiado no se puede guardar por error");
  assert.match(app, /prepareReportRequest\(\{/, "se validan los datos antes de calcular");
  assert.match(intake, /reportRequestProblems\(\{/, "la validación vive en un módulo sin DOM");
  assert.match(intake, /summarizeReportProblems\(problems\)/, "se muestra qué falta, campo por campo");
  assert.match(app, /if \(!intake\.ok\)/, "no se calcula nada si la petición no es válida");
  assert.match(app, /await ensureHistoricalDataset\(\)/, "el informe espera a los históricos antes de leer");
  assert.match(app, /renderReportDatasetHint\(dataset\)/, "el formulario explica qué históricos ve");
  assert.match(bootstrap, /AXIOM_REPORT_REQUEST:[\s\S]*?kickoffPartsInZone:\s*request\.kickoffPartsInZone[\s\S]*?summarizeReportProblems:\s*request\.summarizeReportProblems/);
  assert.match(sw, /\.\/engine\/report-request\.js/, "el módulo nuevo entra en el shell precargado");
});

test("el calendario nunca presenta históricos como próximos encuentros", () => {
  assert.doesNotMatch(app, /renderFixtureCards\(container, local, \{/, "no se pintan históricos en «Próximas 24 h»");
  assert.doesNotMatch(app, /Histórico · \$\{formatBogotaKickoff/, "ninguna tarjeta del calendario se etiqueta como histórico");
  assert.doesNotMatch(app, /Calendario sin datos: analiza desde tus históricos/, "el respaldo histórico desaparece del calendario");
  assert.match(app, /Los partidos analizables ahora mismo son los de «Históricos importados»/, "la sección remite a los históricos");
  assert.match(app, /data-scroll-historical/, "hay un atajo a la lista de históricos");
  assert.match(app, /renderFixturesList\(allFixtures\);/, "las tarjetas se refrescan al importar históricos");
  assert.match(app, /function localFixtures\(\)/, "el catálogo local sigue disponible para el análisis directo");
  assert.match(app, /function openHistoricalReport\(record\)/, "existe una única ruta de informe retrospectivo");
});

test("un partido ya jugado siempre genera un informe retrospectivo", () => {
  assert.match(app, /if \(fixture\.origin === "LOCAL"\) \{\s*const report = openHistoricalReport\(/, "el calendario histórico delega en la ruta retrospectiva");
  assert.match(app, /historicalContext = \{ record \};/, "el informe queda marcado como histórico");
  assert.match(app, /if \(time\) time\.value = clock;/, "el kickoff es el del partido, no el de hoy");
  assert.match(app, /if \(zone\) zone\.value = "UTC";/, "la referencia se fija en UTC");
  assert.doesNotMatch(app, /no el del partido antiguo/, "ya no se analiza con la fecha de hoy");
  assert.match(app, /const isFuture = Number\.isFinite\(fixtureMs\) && fixtureMs > Date\.now\(\);/, "los próximos siguen distinguiéndose de los jugados");
});

test("el informe exportado y el guardado llevan la etiqueta retrospectiva", () => {
  assert.match(app, /exportApi\.reportToMarkdown\(reportWithSelection\(lastMatchReport\.report\), \{\s*competition: lastMatchReport\.competition,\s*historical: historicalContext\?\.record/, "la copia incluye el partido histórico");
  assert.match(app, /logApi\.snapshotFromReport\(reportWithSelection\(lastMatchReport\.report\), \{\s*competition: lastMatchReport\.competition,\s*historical: historicalContext\?\.record/, "el guardado incluye el partido histórico");
  assert.match(app, /entry\.retrospective \?/, "el registro marca las fotos retrospectivas");
  assert.match(app, /RETROSPECTIVE_LABEL|retrospectiveSummary/, "la etiqueta viene del módulo de exportación");
});

test("una fecha sin hora no se presenta como hora real", () => {
  assert.match(app, /function historicalKickoffLabel\(record\)/, "hay una etiqueta de kickoff para históricos");
  assert.match(app, /Hora no disponible en la fuente/, "el usuario ve que la fuente no da hora");
  assert.match(app, /if \(record\?\.kickoffPrecision === "time"\) return formatBogotaKickoff/, "solo se pinta la hora cuando la fuente la publica");
  assert.match(app, /esc\(historicalKickoffLabel\(row\)\)/, "las tarjetas usan esa etiqueta");
});

test("si el motor no carga, el resolutor de equipos se recupera solo", () => {
  assert.match(app, /function recoverTeamResolver\(\)/, "existe la recuperación del resolutor");
  assert.match(app, /import\("\.\/engine\/team-resolver\.js"\)/, "se importa el módulo directamente");
  assert.match(app, /if \(resolver && typeof resolver\.resolveTeam === "function"\) return resolver\.resolveTeam/, "se usa el resolutor cuando está");
  assert.match(app, /recoverTeamResolver\(\);\s*return \{ id: null, candidates: \[\], suggestions: \[\], reason: "engine-missing" \}/, "sin resolutor se informa del motor, no de un equipo inexistente");
  assert.match(app, /reason === "engine-missing"/, "el mensaje explica qué hacer");
});

test("el contexto histórico no se queda activo si el envío falla", () => {
  assert.match(app, /pendingHistoricalAnalyze = true;[\s\S]{0,120}?try \{[\s\S]{0,80}?requestSubmit\(\);[\s\S]{0,120}?\} finally \{[\s\S]{0,220}?pendingHistoricalAnalyze = false;/, "el flag se limpia en finally");
  assert.doesNotMatch(app, /pendingHistoricalAnalyze = false;\s*generateMatchReport\(\);/, "el manejador de envío ya no depende de limpiar el flag");
  assert.match(app, /function historicalContextMatchesForm\(\)/, "el contexto caduca si el formulario cambia");
  assert.match(app, /if \(!pendingHistoricalAnalyze && !historicalContextMatchesForm\(\)\) historicalContext = null;/, "un reintento del mismo partido conserva la marca");
});

test("la caché en memoria se sincroniza tras importar, borrar y enriquecer", () => {
  const source = readFileSync("app.js", "utf8");

  // Sin esta sincronización el informe, el panel de calidad y las tarjetas de
  // Partidos seguían leyendo el dataset anterior hasta recargar la página.
  const afterReplaceAll = /await datasetStore\.replaceAll\(merged\.records\);\s*(?:\/\/[^\n]*\n\s*)*historicalCache = merged\.records;/;
  const afterClear = /await datasetStore\.clear\(\);\s*historicalCache = \[\];/;
  const afterStats = /await datasetStore\.replaceAll\(updated\);\s*historicalCache = updated;/;

  assert.match(source, afterReplaceAll, "la importación debe refrescar la caché en memoria");
  assert.match(source, afterClear, "borrar históricos debe vaciar también la caché");
  assert.match(source, afterStats, "enriquecer estadísticas debe refrescar la caché");
});

test("la lista de partidos históricos ofrece filtros y un botón Analizar", () => {
  assert.match(html, /id="historical-matches-panel"/, "la vista Partidos publica el panel de históricos");
  assert.match(html, /id="historical-matches-list"/, "existe el contenedor de la lista");
  for (const id of ["hist-filter-query", "hist-filter-competition", "hist-filter-season", "hist-filter-date", "hist-filter-state"]) {
    assert.match(html, new RegExp(`id="${id}"`), `el filtro ${id} está en el marcado`);
  }
  assert.match(app, /function renderHistoricalMatches\(\)/, "existe el renderizador de la lista");
  assert.match(app, /data-analyze-historical="\$\{esc\(String\(row\.fixtureId\)\)\}"/, "cada partido publica su botón Analizar");
  assert.match(app, /function analyzeHistoricalMatch\(fixtureId\)/, "el botón abre el informe retrospectivo");
  assert.match(app, /historicalContext = \{ record \};/, "el informe se marca como histórico");
  assert.match(app, /renderHistoricalMatches\(\);\n\}/, "la lista se refresca tras importar o borrar");
});

test("el navegador de históricos está registrado y precargado", () => {
  assert.match(bootstrap, /\.\/historical-browser\.js/, "el módulo entra en ENGINE_MODULES");
  assert.match(bootstrap, /AXIOM_HISTORICAL_BROWSER: \{[\s\S]*?buildRows: browser\.buildRows/, "el espacio AXIOM_HISTORICAL_BROWSER se publica");
  assert.match(sw, /\.\/engine\/historical-browser\.js/, "el service worker precarga el módulo");
});

test("la vista Partidos explica por qué no hay calendario", () => {
  assert.match(html, /id="fixtures-diagnostic"/, "hay un contenedor de diagnóstico");
  assert.match(app, /function renderFixturesDiagnostic\(\)/, "se pinta el estado real de la conexión");
  assert.match(app, /No se muestran encuentros inventados/, "el mensaje no promete datos que no existen");
  assert.match(app, /data-retry-fixtures/, "el diagnóstico permite reintentar");
});
