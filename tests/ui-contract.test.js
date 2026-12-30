import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(join(ROOT, relativePath), "utf8");

const html = read("index.html");
const app = read("app.js");
const styles = read("styles.css");
const sw = read("sw.js");
const bootstrap = read("engine/bootstrap.js");
/** El arranque del motor vive en engine/bootstrap.js; index.html solo lo invoca. */
const engine = `${html}\n${bootstrap}`;

/** Elementos creados en tiempo de ejecución por app.js. */
const DYNAMIC_IDS = new Set(["log-analysis-btn"]);

test("el manifest es instalable y funciona bajo una subruta (GitHub Pages)", () => {
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.name, "AXIOM FOOTBALL");
  assert.equal(manifest.id, "./");
  assert.equal(manifest.start_url, "./index.html");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");

  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes("192x192"), "falta el icono de 192 px");
  assert.ok(sizes.includes("512x512"), "falta el icono de 512 px");
  for (const icon of manifest.icons) {
    assert.ok(existsSync(join(ROOT, icon.src)), `el icono ${icon.src} no existe`);
    assert.doesNotMatch(icon.src, /^\//, `la ruta ${icon.src} es absoluta y rompe la subruta`);
  }
});

test("el service worker solo cae al shell en navegaciones", () => {
  // Devolver index.html ante un .js caído produce un error de sintaxis en el motor.
  assert.match(sw, /request\.mode === "navigate"/);
  assert.doesNotMatch(sw, /return cached \|\| cache\.match\("\.\/index\.html"\)/);
});

test("la foto guardada declara la devolución de las líneas enteras", () => {
  // Dos líneas con la misma probabilidad y cuotas justas distintas parecían un error.
  assert.match(app, /devolución \$\{\(refund \* 100\)\.toFixed\(1\)\}%/);
});

test("index.html no contiene ids duplicados", () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicates, []);
});

test("todo selector $('#id') de app.js existe en index.html", () => {
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  const selectors = [...app.matchAll(/\$\("#([A-Za-z0-9_-]+)"\)/g)].map((match) => match[1]);
  const missing = [...new Set(selectors)].filter((id) => !htmlIds.has(id) && !DYNAMIC_IDS.has(id));
  assert.deepEqual(missing, [], `ids referenciados por app.js pero ausentes en el HTML: ${missing.join(", ")}`);
});

test("los módulos importados por el arranque existen en disco", () => {
  const imports = [...bootstrap.matchAll(/specifier:\s*"(\.\/[^"]+)"/g)].map((match) => match[1]);
  assert.ok(imports.length >= 5, "se esperaban al menos 5 módulos en el arranque del motor");
  const missing = imports.filter((relativePath) => !existsSync(join(ROOT, "engine", relativePath)));
  assert.deepEqual(missing, []);
});

test("index.html expone el motor manual y la muestra mínima a app.js", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/manual-model\.js"/);
  assert.match(engine, /MIN_SAMPLE_MATCHES/);
  assert.match(bootstrap, /AXIOM_ANALYTICS:\s*\{[\s\S]*?runManualAnalysis:\s*manual\.runManualAnalysis/);
});

test("app.js delega el cálculo manual en el motor y no mantiene una rejilla propia", () => {
  assert.match(app, /engine\.runManualAnalysis\(/);
  assert.doesNotMatch(app, /Array\.from\(\{length:9\}/, "la rejilla 0..8 sin renormalizar no debe volver");
  assert.doesNotMatch(app, /function poissonProb\(/, "poissonProb debe vivir en engine/manual-model.js");
});

test("el precache no repite recursos ni se cae entero por uno solo", () => {
  const block = sw.match(/const CORE = \[([\s\S]*?)\];/);
  assert.ok(block, "no se encontró la lista CORE en sw.js");
  const entries = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const duplicates = entries.filter((entry, index) => entries.indexOf(entry) !== index);
  assert.deepEqual(duplicates, [], "Cache.addAll rechaza peticiones repetidas y tumba el install");
  assert.doesNotMatch(sw, /cache\.addAll\(/, "un recurso caído no debe romper todo el precache");
});

test("los recursos precargados por el service worker existen", () => {
  const coreBlock = sw.match(/const CORE = \[([\s\S]*?)\];/);
  assert.ok(coreBlock, "no se encontró la lista CORE en sw.js");
  const entries = [...coreBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(entries.includes("./engine/manual-model.js"), "el motor manual debe estar cacheado");
  assert.ok(entries.includes("./app.js"));

  const missing = entries
    .filter((entry) => entry !== "./")
    .filter((entry) => !existsSync(join(ROOT, entry.replace(/^\.\//, ""))));
  assert.deepEqual(missing, []);
});

test("el service worker precarga el cierre transitivo de módulos de la app", () => {
  const coreBlock = sw.match(/const CORE = \[([\s\S]*?)\];/);
  const entries = new Set([...coreBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]));

  const seen = new Set();
  const queue = ["app.js", "pwa-analytics.js", "index.html"];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !existsSync(join(ROOT, file))) continue;
    seen.add(file);
    const source = read(file);
    const dir = dirname(file);
    for (const match of source.matchAll(/from "(\.\/[^"]+)"/g)) {
      queue.push(join(dir, match[1]).split("\\").join("/"));
    }
  }

  const missing = [...seen].filter((file) => file !== "index.html" && !entries.has(`./${file}`));
  assert.deepEqual(missing, [], "todo módulo importado debe estar en CORE para funcionar offline");
});

test("la navegación usa pushState y responde a popstate", () => {
  assert.match(app, /if \(historyMode === "push"\) history\.pushState\(null, "", `#\$\{name\}`\)/);
  assert.match(app, /else if \(historyMode === "replace"\) history\.replaceState\(null, "", `#\$\{name\}`\)/);
  assert.match(app, /addEventListener\("popstate"/);
  assert.match(app, /addEventListener\("hashchange"/);
  assert.match(app, /showView\(b\.dataset\.view\)/, "el clic del usuario debe apilar historial");
});

test("el panel de métricas delega en un módulo puro y probado", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/dashboard-metrics\.js"/);
  assert.match(bootstrap, /AXIOM_ANALYTICS:[\s\S]*?summarizeDashboardMetrics:\s*dashboard\.summarizeDashboardMetrics/);
  assert.match(app, /engine\.summarizeDashboardMetrics\(/);
  assert.match(sw, /"\.\/engine\/dashboard-metrics\.js"/);
  assert.ok(existsSync(join(ROOT, "tests/dashboard-metrics.test.js")));
});

test("el comparador manual de cuotas está conectado al motor", () => {
  assert.match(html, /id="odds-input"/);
  assert.match(html, /id="odds-compare-btn"/);
  assert.match(html, /id="odds-output"/);
  assert.match(bootstrap, /specifier:\s*"\.\/odds-comparison\.js"/);
  assert.match(bootstrap, /AXIOM_ANALYTICS:[\s\S]*?compareOdds:\s*odds\.compareOdds/);
  assert.match(app, /analytics\.compareOdds\(/);
  assert.match(app, /analytics\.parseOddsLines\(/);
  assert.match(sw, /"\.\/engine\/odds-comparison\.js"/);
  assert.ok(existsSync(join(ROOT, "tests/odds-comparison.test.js")));
});

test("el análisis de partidos ajusta por fuerza del rival", () => {
  assert.match(bootstrap, /specifier:\s*"\.\/team-strength\.js"/);
  assert.match(bootstrap, /AXIOM_ANALYTICS:[\s\S]*?computeTeamRatings:\s*strength\.computeTeamRatings/);
  assert.match(app, /analytics\.computeTeamRatings\(/);
  assert.match(app, /analytics\.attachOpponentStrength\(/);
  assert.match(sw, /"\.\/engine\/team-strength\.js"/);
  assert.ok(existsSync(join(ROOT, "tests/team-strength.test.js")));
});

test("la hoja de estilos define el token de superficie y áreas seguras", () => {
  assert.match(styles, /--surface\s*:\s*var\(--panel\)/);
  assert.ok(styles.includes("safe-area-inset-bottom"));
  assert.ok(styles.includes("safe-area-inset-top"));
});

test("la tarjeta de mercado muestra la muestra por equipo cuando no hay total", () => {
  assert.match(app, /Number\.isFinite\(Number\(sample\.home\)\)/, "debe contemplar sample.home/sample.away");
  assert.doesNotMatch(app, /Muestra: \$\{Number\(sample\.matches\) \|\| 0\}/, "no puede mostrar 0 partidos con datos disponibles");
});

test("el informe exige fecha y desambigua equipos con nombre repetido", () => {
  assert.match(html, /id="report-date"[^>]*required/, "sin fecha no hay kickoff");
  assert.match(app, /function resolveTeamCandidates/);
  assert.match(app, /coincide con varios equipos/, "un nombre ambiguo no puede resolverse al azar");
  assert.match(app, /probabilities\?\.\[/, "las cuotas no deben romper con mercados bloqueados");
  assert.match(bootstrap, /AXIOM_LEAGUES:[\s\S]*?LEAGUE_NAMES:\s*validation\.LEAGUE_NAMES[\s\S]*?leagueLabel:\s*validation\.leagueLabel/);
  assert.match(app, /leagueName\(group\.leagueId\)/, "el historial debe mostrar el nombre de la competición");
});

test("la importación avisa del tamaño, del noop y de las estadísticas no aplicables", () => {
  assert.match(app, /const MAX_IMPORT_BYTES = 25 \* 1024 \* 1024/);
  assert.match(app, /importSizeError\(file\)/);
  assert.match(app, /Nada que importar/, "reimportar el mismo archivo no debe parecer una importación nueva");
  assert.match(app, /Procedencia declarada: <b>\$\{preview\.summary\.sources\.real\}/);
  assert.match(app, /Sin partido importado:/, "el usuario debe saber qué fixtureId no enganchan");
  assert.match(app, /no se sobrescriben/, "las estadísticas en conflicto no se pisan en silencio");
});

test("el Historial no llama predicciones a los registros de seguimiento", () => {
  const html = read("index.html");
  assert.doesNotMatch(html, /PREDICCIONES REGISTRADAS/);
  assert.match(html, /REGISTROS DE SEGUIMIENTO/);
  assert.match(html, /id="h-count"/);
});

test("el estado de importación no contradice el resumen de históricos", () => {
  const app = readFileSync(join(ROOT, "app.js"), "utf8");
  assert.match(app, /partidos en este dispositivo/);
  assert.match(app, /Sin históricos importados\. Se guardan solo en este dispositivo\./);
});
