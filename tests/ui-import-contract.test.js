import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync("index.html", "utf8");
const app = readFileSync("app.js", "utf8");
const sw = readFileSync("sw.js", "utf8");
const css = readFileSync("styles.css", "utf8");
const manualImport = readFileSync("engine/manual-import.js", "utf8");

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
  "historical-backtest"
];

test("la interfaz incluye vista previa, confirmación, cancelación e integridad", () => {
  for (const id of REQUIRED_IDS) {
    assert.match(html, new RegExp(`id="${id}"`), `falta el elemento ${id}`);
  }
});

test("la PWA carga el motor de importación y el almacén del dataset", () => {
  assert.match(html, /\.\/engine\/manual-import\.js/);
  assert.match(html, /\.\/engine\/dataset-store\.js/);
  assert.match(html, /window\.AXIOM_IMPORT = \{/);
  assert.match(html, /window\.AXIOM_VALIDATION = \{/);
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
  assert.match(sw, /axiom-football-shell-v11/);
  for (const file of [
    "./engine/manual-import.js",
    "./engine/dataset-store.js",
    "./engine/ingestion-manifest.js",
    "./engine/backtest.js",
    "./engine/model-validation.js"
  ]) {
    assert.ok(sw.includes(file), `el service worker no cachea ${file}`);
  }
});

test("los estilos cubren la vista previa y la tabla de rechazos", () => {
  assert.match(css, /\.historical-preview/);
  assert.match(css, /\.historical-table/);
  assert.match(css, /\.historical-metrics/);
});
