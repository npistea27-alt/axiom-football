#!/usr/bin/env node
/**
 * AXIOM FOOTBALL — ejecución del backtest walk-forward.
 *
 * Uso:
 *   node backtest/run.mjs [--config backtest/configs/walk-forward.default.json]
 *                         [--dataset ../axiom-data/packages/football-data]
 *                         [--out artifacts/backtest] [--run-id demo] [--quiet]
 *
 * Solo lectura sobre los datos y sobre el motor: no modifica probabilidades,
 * mercados, interfaz ni configuración de producción.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildInventory, loadDataset } from "./lib/dataset.js";
import { engineFingerprint, harnessFingerprint, runChecksumOf, sha256 } from "./lib/identity.js";
import { oddsEvaluationState, runWalkForward } from "./lib/walk-forward.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

function parseArgs(argv) {
  const args = { quiet: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    if (key === "quiet") {
      args.quiet = true;
      continue;
    }
    const value = argv[index + 1];
    args[key] = value;
    index += 1;
  }
  return args;
}

function gitSha() {
  try {
    const raw = fs.readFileSync(path.join(REPO, ".git", "HEAD"), "utf8").trim();
    if (!raw.startsWith("ref: ")) return raw;
    const ref = raw.slice(5).trim();
    const direct = path.join(REPO, ".git", ref);
    if (fs.existsSync(direct)) return fs.readFileSync(direct, "utf8").trim();
    const packed = path.join(REPO, ".git", "packed-refs");
    if (fs.existsSync(packed)) {
      for (const line of fs.readFileSync(packed, "utf8").split("\n")) {
        const [sha, name] = line.trim().split(/\s+/);
        if (name === ref) return sha;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function resolvePath(value, fallback) {
  const target = value ?? fallback;
  return path.isAbsolute(target) ? target : path.resolve(REPO, target);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function round(value, digits = 6) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

function formatMetric(value, digits = 4) {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function buildReport({ config, inventory, fingerprint, harness, runChecksum, result, odds }) {
  const lines = [];
  const metrics = result.metrics;
  const order = Object.keys(metrics).sort((a, b) => {
    const left = metrics[a];
    const right = metrics[b];
    if (left.family !== right.family) return String(left.family).localeCompare(String(right.family));
    const brierLeft = left.model.brier ?? Infinity;
    const brierRight = right.model.brier ?? Infinity;
    return brierLeft - brierRight;
  });

  lines.push("# AXIOM FOOTBALL — informe de backtest walk-forward", "");
  lines.push("**Estado del modelo: NO_VALIDADO**", "");
  lines.push("Este informe describe el comportamiento del motor sobre un conjunto histórico concreto.");
  lines.push("No constituye evidencia de rentabilidad ni aprueba el modelo.", "");
  lines.push("## Configuración", "");
  lines.push(`- Bloques: ${config.evaluation.from} → ${config.evaluation.to}, ${config.evaluation.blockDays} días por bloque.`);
  lines.push(`- Alcance: ${config.scope?.season === "match" ? "liga + temporada del partido" : "liga (todas las temporadas)"}.`);
  lines.push(`- Liquidación de tarjetas: ${config.cardSettlement}.`);
  lines.push(`- Semilla bootstrap: ${config.bootstrap?.seed ?? 1}, iteraciones: ${config.bootstrap?.iterations ?? 2000}.`);
  lines.push(`- Huella del motor: \`${fingerprint.sha256.slice(0, 16)}…\` (${fingerprint.files} módulos).`);
  lines.push(`- Checksum del dataset: \`${inventory.datasetChecksum.slice(0, 16)}…\``);
  lines.push(`- Huella del arnés de backtest: \`${harness.sha256.slice(0, 16)}…\` (${harness.files} módulos).`);
  lines.push(`- Identidad de la ejecución: \`${runChecksum}\``);
  lines.push("");
  lines.push("> Esta identidad solo puede registrarse en `APPROVED_PROTOCOL_RUNS` tras revisión humana del informe, de los controles anti-leakage y de un bloque de prueba no utilizado.");
  lines.push("");
  lines.push("## Cobertura", "");
  lines.push(`- Partidos en el conjunto: ${result.summary.records}.`);
  lines.push(`- Partidos evaluados: ${result.summary.evaluatedMatches}; con al menos un mercado puntuado: ${result.summary.scoredMatches}.`);
  lines.push(`- Mercados con observaciones: ${result.summary.marketsScored} de ${result.summary.markets}.`);
  lines.push(`- Cortes anti-leakage: ${result.controls.summary.leakedFixtures} partidos evaluados dentro de su propia historia, ${result.controls.summary.sameDayRecords} registros del mismo día en la historia.`);
  lines.push("");
  lines.push("## Resultados por mercado", "");
  lines.push("| Mercado | Familia | n | Brier | Baseline | Δ Brier | LogLoss | RPS | ECE | Veredicto |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  for (const id of order) {
    const entry = metrics[id];
    lines.push(
      `| ${id} | ${entry.family} | ${entry.model.n} | ${formatMetric(entry.model.brier)} | ${formatMetric(
        entry.baseline.brier
      )} | ${formatMetric(entry.delta.brierDelta)} | ${formatMetric(entry.model.logLoss)} | ${formatMetric(
        entry.model.rps
      )} | ${formatMetric(entry.model.ece)} | ${entry.verdict.state} |`
    );
  }
  lines.push("");
  lines.push("## Apuestas y valor esperado", "");
  lines.push(`**${odds.state}**`, "", odds.reason, "");
  lines.push("## Limitaciones", "");
  lines.push("- La fuente solo publica la fecha: no se asume orden intra-día y se excluye el día completo de cada partido de su propia historia.");
  lines.push("- No hay cuotas históricas con timestamp: ROI, yield y EV no se calculan.");
  lines.push("- Los mercados que requieren datos por mitades, fueras de juego o jugadores no son liquidables con esta fuente.");
  lines.push("");
  return lines.join("\n");
}

const args = parseArgs(process.argv.slice(2));
const configPath = resolvePath(args.config, "backtest/configs/walk-forward.default.json");
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const datasetDir = resolvePath(args.dataset ?? config.datasetDir, "../axiom-data/packages/football-data");
const outRoot = resolvePath(args.out ?? config.outputDir, "artifacts/backtest");

const fingerprint = engineFingerprint(REPO);
const harness = harnessFingerprint(REPO);
const configHash = sha256(JSON.stringify(config)).slice(0, 12);
const runId = args["run-id"] ?? `${new Date().toISOString().replace(/[:.]/g, "-")}-${configHash}`;
const outDir = path.join(outRoot, runId);
ensureDir(outDir);

const dataset = loadDataset(datasetDir);
const inventory = buildInventory(dataset);

if (!args.quiet) {
  console.log(`AXIOM backtest · ${dataset.records.length} registros · ${inventory.leagues.length} ligas-temporada`);
  console.log(`Dataset: ${datasetDir}`);
  console.log(`Ejecución: ${runId}`);
}

const started = Date.now();
const result = runWalkForward({
  records: dataset.records,
  config,
  onBlock: args.quiet
    ? null
    : ({ block, matches, scoredMatches, marketsScored }) => {
        console.log(`  bloque ${block.index} ${block.from}→${block.to}: ${matches} partidos, ${scoredMatches} con mercados, ${marketsScored} observaciones`);
      }
});
const elapsedMs = Date.now() - started;

const runChecksum = runChecksumOf({
  engine: fingerprint,
  harness,
  datasetChecksum: dataset.checksum,
  configHash
});

const manifest = {
  runId,
  runChecksum,
  generatedAt: new Date().toISOString(),
  gitSha: gitSha(),
  node: process.version,
  engineFingerprint: fingerprint,
  harnessFingerprint: harness,
  configPath: path.relative(REPO, configPath),
  config,
  configHash,
  dataset: {
    directory: datasetDir,
    checksum: dataset.checksum,
    packages: dataset.packages.map(({ file, sha256: hash, records, competition }) => ({ file, sha256: hash, records, competition })),
    schemaProblems: dataset.problems.length
  },
  elapsedMs
};

writeJson(path.join(outDir, "manifest.json"), manifest);
writeJson(path.join(outDir, "inventory.json"), inventory);
writeJson(path.join(outDir, "coverage.json"), {
  summary: result.summary,
  blocks: result.blocks,
  markets: result.coverage
});
writeJson(path.join(outDir, "leakage-controls.json"), {
  summary: result.controls.summary,
  blocks: result.controls.blocks,
  notes: [
    "La historia de cada bloque contiene solo registros con día estrictamente anterior al inicio del bloque.",
    "Se excluye el día completo del partido evaluado: con fecha sin hora no puede demostrarse el orden intra-día.",
    "El partido evaluado nunca forma parte de la historia que recibe el motor.",
    "Los registros sintéticos no se evalúan ni alimentan baselines en la ejecución principal."
  ]
});
writeJson(path.join(outDir, "metrics.json"), {
  summary: result.summary,
  odds: oddsEvaluationState(),
  markets: result.metrics,
  byLeague: result.byLeague,
  baselines: result.baselines
});

const predictionsPath = path.join(outDir, "predictions.jsonl");
const handle = fs.openSync(predictionsPath, "w");
for (const row of result.predictions) fs.writeSync(handle, `${JSON.stringify(row)}\n`);
fs.closeSync(handle);

const odds = oddsEvaluationState();
fs.writeFileSync(
  path.join(outDir, "report.md"),
  `${buildReport({ config, inventory, fingerprint, harness, runChecksum, result, odds })}\n`,
  "utf8"
);

const summary = {
  runId,
  runChecksum,
  outDir,
  elapsedMs,
  records: result.summary.records,
  evaluatedMatches: result.summary.evaluatedMatches,
  scoredMatches: result.summary.scoredMatches,
  abstainedMatches: result.summary.abstainedMatches,
  blocks: result.summary.blocks,
  marketsScored: result.summary.marketsScored,
  controls: result.controls.summary,
  odds: odds.state,
  topMarkets: Object.entries(result.metrics)
    .filter(([, entry]) => entry.model.n > 0)
    .sort((a, b) => (a[1].model.brier ?? 9) - (b[1].model.brier ?? 9))
    .slice(0, 8)
    .map(([id, entry]) => ({
      id,
      n: entry.model.n,
      brier: round(entry.model.brier),
      baselineBrier: round(entry.baseline.brier),
      deltaBrier: round(entry.delta.brierDelta),
      verdict: entry.verdict.state
    }))
};
writeJson(path.join(outDir, "summary.json"), summary);

if (!args.quiet) {
  console.log("");
  console.log(`Listo en ${(elapsedMs / 1000).toFixed(1)} s → ${path.relative(REPO, outDir)}`);
  console.log(`Identidad de la ejecución: ${runChecksum}`);
  console.log(`Partidos evaluados: ${summary.evaluatedMatches} · con mercados: ${summary.scoredMatches}`);
  console.log(`Controles: ${summary.controls.leakedFixtures} fugas · ${summary.controls.sameDayRecords} mismo día`);
  console.log(`Apuestas/EV: ${summary.odds}`);
  for (const entry of summary.topMarkets) {
    console.log(`  ${entry.id.padEnd(28)} n=${String(entry.n).padStart(5)} brier=${formatMetric(entry.brier)} base=${formatMetric(entry.baselineBrier)} Δ=${formatMetric(entry.deltaBrier)} ${entry.verdict}`);
  }
}

process.exitCode = 0;
