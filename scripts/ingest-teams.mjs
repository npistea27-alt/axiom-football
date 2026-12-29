#!/usr/bin/env node
/**
 * AXIOM FOOTBALL — CLI de históricos por equipo (con estadísticas).
 *
 * Uso:
 *   node scripts/ingest-teams.mjs --teams 50,52 --league 39 --season 2025 --dry-run
 *   API_FOOTBALL_KEY=... node scripts/ingest-teams.mjs --teams 50,52 --league 39 --season 2025
 *
 * Reglas:
 * - La clave se lee SOLO de `API_FOOTBALL_KEY`; nunca se imprime ni se escribe.
 * - `--max-requests` es un techo duro (25 por defecto) y se respeta aunque el
 *   plan pidiera más: la ingesta se interrumpe, no se pasa del presupuesto.
 * - Los partidos ya guardados no se vuelven a pedir.
 * - Los datos se escriben fuera del repositorio (por defecto ../axiom-data).
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createFileCheckpointStore } from "../engine/checkpoint-store.js";
import { createLedger, rollover, summarizeLedger, utcDayKey } from "../engine/budget-ledger.js";
import { buildManifest, mergeSeasonRecords, verifyManifest } from "../engine/ingestion-manifest.js";
import {
  estimateTeamHistoryRequests,
  fetchTeamHistory,
  statsCoverageOf,
  TEAM_HISTORY_INTERRUPTS
} from "../engine/team-history-ingestion.js";
import { validateHistoricalDataset } from "../engine/validate-historical-data.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MAX_REQUESTS = 25;
const DEFAULT_PER_TEAM = 20;

const USAGE = `Uso: node scripts/ingest-teams.mjs --teams <id,id> --league <id> --season <anio> [opciones]

Opciones:
  --dry-run                Calcula el plan sin red y sin clave.
  --max-requests <n>       Techo duro de solicitudes (por defecto ${DEFAULT_MAX_REQUESTS}).
  --per-team <n>           Partidos por equipo a descargar (por defecto ${DEFAULT_PER_TEAM}).
  --data-dir <ruta>        Directorio de datos (por defecto AXIOM_DATA_DIR o ../axiom-data).
  --help                   Muestra esta ayuda.

La clave se lee de API_FOOTBALL_KEY y nunca se imprime.`;

function parseArgs(argv) {
  const args = { dryRun: false, help: false, teams: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = () => {
      index += 1;
      return argv[index];
    };
    switch (token) {
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--help":
        args.help = true;
        break;
      case "--teams":
        args.teams = String(next() || "")
          .split(",")
          .map((value) => Number(value.trim()))
          .filter((value) => Number.isInteger(value) && value > 0);
        break;
      case "--league":
        args.league = Number(next());
        break;
      case "--season":
        args.season = Number(next());
        break;
      case "--max-requests":
        args.maxRequests = Number(next());
        break;
      case "--per-team":
        args.perTeam = Number(next());
        break;
      case "--data-dir":
        args.dataDir = next();
        break;
      default:
        throw new Error(`Argumento no reconocido: ${token}`);
    }
  }
  return args;
}

function resolveDataDir(candidate) {
  const dir = path.resolve(candidate || process.env.AXIOM_DATA_DIR || path.join(REPO_ROOT, "..", "axiom-data"));
  const relative = path.relative(REPO_ROOT, dir);
  if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
    throw new Error("El directorio de datos debe estar fuera del repositorio.");
  }
  return dir;
}

function stores(dataDir) {
  return {
    records: createFileCheckpointStore({ baseDir: path.join(dataDir, "records") }),
    manifests: createFileCheckpointStore({ baseDir: path.join(dataDir, "manifests") }),
    ledger: createFileCheckpointStore({ baseDir: path.join(dataDir, "ledger") })
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  const leagueId = Number(args.league);
  const season = Number(args.season);
  const maxRequests = Number.isInteger(args.maxRequests) && args.maxRequests > 0 ? args.maxRequests : DEFAULT_MAX_REQUESTS;
  const perTeam = Number.isInteger(args.perTeam) && args.perTeam > 0 ? args.perTeam : DEFAULT_PER_TEAM;

  if (!args.teams.length) throw new Error("--teams es obligatorio (IDs separados por coma).");
  if (!Number.isInteger(leagueId) || leagueId <= 0) throw new Error("--league es obligatorio.");
  if (!Number.isInteger(season) || season < 2000 || season > 2100) throw new Error("--season es obligatorio.");

  const dataDir = resolveDataDir(args.dataDir);
  const estimatedRequests = estimateTeamHistoryRequests({ teams: args.teams.length, fixturesPerTeam: perTeam });
  const key = `${leagueId}-${season}-teams`;

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          leagueId,
          season,
          teams: args.teams,
          perTeam,
          maxRequests,
          dataDir,
          estimatedRequests,
          withinBudget: estimatedRequests <= maxRequests,
          steps: args.teams.map((teamId) => ({
            teamId,
            requests: 1 + perTeam,
            endpoints: [
              `/fixtures?team=${teamId}&league=${leagueId}&season=${season}`,
              `/fixtures/statistics?fixture=<id>`
            ]
          })),
          note: "Sin red y sin clave: este modo no consume API-Football."
        },
        null,
        2
      )
    );
    return 0;
  }

  const apiKey = process.env.API_FOOTBALL_KEY;
  if (!apiKey) {
    console.error("Falta API_FOOTBALL_KEY en el entorno. No se realizó ninguna solicitud.");
    return 2;
  }

  const dirs = stores(dataDir);
  const today = utcDayKey();
  const ledgerKey = `budget-${today}`;
  const storedLedger = await dirs.ledger.load(ledgerKey);
  const ledger = rollover(
    storedLedger ? createLedger(storedLedger) : createLedger({ dailyLimit: maxRequests, day: today }),
    new Date()
  );

  const existing = (await dirs.records.load(key)) || [];
  const knownFixtureIds = existing.map((record) => record.fixtureId);
  const fetchedAt = new Date().toISOString();

  let records = [];
  let requestsUsed = 0;
  let skippedKnown = 0;
  let listRequests = 0;
  let statsRequests = 0;
  let missingStats = [];
  let interruptedReason = null;
  let apiError = null;
  let currentLedger = ledger;

  for (const teamId of args.teams) {
    const remaining = maxRequests - requestsUsed;
    if (remaining <= 0) {
      interruptedReason = TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED;
      break;
    }
    const result = await fetchTeamHistory({
      teamId,
      leagueId,
      season,
      fetchFn: globalThis.fetch,
      apiKey,
      ledger: currentLedger,
      knownFixtureIds: [...knownFixtureIds, ...records.map((record) => record.fixtureId)],
      maxFixtures: perTeam,
      fetchedAt
    });
    currentLedger = result.ledger || currentLedger;
    requestsUsed += result.requestsUsed;
    skippedKnown += result.skippedKnown;
    listRequests += result.listRequests || 0;
    statsRequests += result.statsRequests || 0;
    missingStats = [...missingStats, ...result.missingStats];
    records = [...records, ...result.records];
    // Se guarda tras cada equipo: una interrupción no pierde solicitudes ya pagadas.
    await dirs.records.save(key, mergeSeasonRecords(existing, records).records);
    await dirs.ledger.save(ledgerKey, currentLedger);
    if (result.interruptedReason) {
      interruptedReason = result.interruptedReason;
      apiError = result.apiError;
      break;
    }
  }

  await dirs.ledger.save(ledgerKey, currentLedger);

  const validated = validateHistoricalDataset(records);
  const merged = mergeSeasonRecords(existing, validated.real);
  const coverage = statsCoverageOf(merged.records);
  const manifest = await buildManifest({
    leagueId,
    season,
    records: merged.records,
    pages: args.teams.length,
    requestsUsed,
    integrity: {
      ok: validated.integrity.ok,
      incompleteCount: validated.summary.incompleteCount,
      duplicateCount: validated.summary.duplicateCount,
      duplicateMatches: validated.integrity.duplicateMatches,
      teamConflicts: validated.integrity.teamConflicts
    }
  });
  const check = await verifyManifest(merged.records, manifest);

  await dirs.records.save(key, merged.records);
  await dirs.manifests.save(key, manifest);

  // Archivo listo para el importador manual de la PWA («Registros AXIOM»).
  const exportDir = path.join(dataDir, "exports");
  await fs.mkdir(exportDir, { recursive: true });
  const exportPath = path.join(exportDir, `axiom-${leagueId}-${season}-teams.json`);
  await fs.writeFile(
    exportPath,
    JSON.stringify({ app: "AXIOM FOOTBALL", leagueId, season, teams: args.teams, fetchedAt, records: merged.records }, null, 2),
    "utf8"
  );

  // El archivo exportado se vuelve a leer: fixtureId entero y procedencia REAL
  // en cada registro, o el resultado no es apto para el informe.
  const written = JSON.parse(await fs.readFile(exportPath, "utf8"));
  const exportIssues = [];
  for (const record of written.records || []) {
    if (!Number.isInteger(record.fixtureId)) exportIssues.push(`fixtureId no entero: ${record.fixtureId}`);
    if (record.dataSource !== "REAL") exportIssues.push(`procedencia ${record.dataSource} en ${record.fixtureId}`);
    if (!record.fetchedAt) exportIssues.push(`sin fetchedAt en ${record.fixtureId}`);
  }

  console.log(
    JSON.stringify(
      {
        mode: "run",
        leagueId,
        season,
        teams: args.teams,
        status: interruptedReason || (check.ok ? "OK" : "INTEGRITY_FAILED"),
        apiError,
        fixtures: merged.records.length,
        added: merged.added,
        updated: merged.updated,
        skippedKnown,
        missingStats: missingStats.length,
        requestsUsed,
        listRequests,
        statsRequests,
        maxRequests,
        exportRecords: written.records.length,
        exportIssues,
        coverage,
        checksum: manifest.checksum,
        issues: check.issues,
        exportPath,
        quota: summarizeLedger(currentLedger)
      },
      null,
      2
    )
  );

  if (interruptedReason) return interruptedReason === TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED ? 4 : 1;
  if (exportIssues.length) return 3;
  return check.ok ? 0 : 3;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`Error: ${error?.message || "desconocido"}`);
    process.exit(1);
  });
