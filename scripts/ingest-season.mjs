#!/usr/bin/env node
/**
 * AXIOM FOOTBALL — CLI de ingesta de una temporada.
 *
 * Uso:
 *   node scripts/ingest-season.mjs --league 39 --season 2024 --dry-run
 *   API_FOOTBALL_KEY=... node scripts/ingest-season.mjs --league 39 --season 2024
 *
 * Reglas:
 * - La clave se lee SOLO de la variable de entorno API_FOOTBALL_KEY y nunca se
 *   imprime ni se escribe en disco.
 * - `--dry-run` no hace red y no necesita clave.
 * - Los datos se guardan fuera del repositorio (por defecto ../axiom-data).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildIngestionPlan } from "../engine/ingestion-plan.js";
import { createFileCheckpointStore } from "../engine/checkpoint-store.js";
import { createLedger, rollover, summarizeLedger, utcDayKey } from "../engine/budget-ledger.js";
import { buildManifest, manifestKey, mergeSeasonRecords, verifyManifest } from "../engine/ingestion-manifest.js";
import { fetchHistoricalSeason, INTERRUPT_REASONS } from "../engine/historical-ingestion.js";
import { validateHistoricalDataset } from "../engine/validate-historical-data.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_REQUESTS_PER_SEASON = 20;

const USAGE = `Uso: node scripts/ingest-season.mjs --league <id> --season <anio> [opciones]

Opciones:
  --dry-run              Calcula el plan sin hacer ninguna solicitud (no requiere clave).
  --data-dir <ruta>      Directorio de datos (por defecto AXIOM_DATA_DIR o ../axiom-data).
  --daily-limit <n>      Limite diario de solicitudes (por defecto 100).
  --used <n>             Solicitudes ya consumidas hoy.
  --requests-per-season  Estimacion de solicitudes por temporada (por defecto 20).
  --help                 Muestra esta ayuda.`;

function parseArgs(argv) {
  const args = { dryRun: false, help: false };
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
      case "--league":
        args.league = Number(next());
        break;
      case "--season":
        args.season = Number(next());
        break;
      case "--data-dir":
        args.dataDir = next();
        break;
      case "--daily-limit":
        args.dailyLimit = Number(next());
        break;
      case "--used":
        args.used = Number(next());
        break;
      case "--requests-per-season":
        args.requestsPerSeason = Number(next());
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

function makeStores(dataDir) {
  return {
    checkpoint: createFileCheckpointStore({ baseDir: path.join(dataDir, "checkpoints") }),
    manifests: createFileCheckpointStore({ baseDir: path.join(dataDir, "manifests") }),
    records: createFileCheckpointStore({ baseDir: path.join(dataDir, "records") }),
    ledger: createFileCheckpointStore({ baseDir: path.join(dataDir, "ledger") })
  };
}

async function storedSeasons(manifests) {
  const keys = await manifests.list();
  const loaded = [];
  for (const key of keys) {
    const manifest = await manifests.load(key);
    if (manifest) loaded.push({ key, manifest });
  }
  return loaded;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  const leagueId = Number(args.league);
  const season = Number(args.season);
  if (!Number.isInteger(leagueId) || leagueId <= 0) throw new Error("--league es obligatorio.");
  if (!Number.isInteger(season) || season < 2000 || season > 2100) throw new Error("--season es obligatorio.");

  const dataDir = resolveDataDir(args.dataDir);
  const dailyLimit = Number.isInteger(args.dailyLimit) ? args.dailyLimit : 100;
  const used = Number.isFinite(args.used) ? args.used : 0;
  const requestsPerSeason = Number.isInteger(args.requestsPerSeason)
    ? args.requestsPerSeason
    : DEFAULT_REQUESTS_PER_SEASON;

  const stores = makeStores(dataDir);
  const manifests = await storedSeasons(stores.manifests);
  const storedKeys = manifests.map((entry) => manifestKey(entry.manifest.leagueId, entry.manifest.season));

  const plan = buildIngestionPlan({
    leagues: [leagueId],
    seasons: [season],
    stored: storedKeys,
    dailyLimit,
    used,
    requestsPerSeason
  });

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          leagueId,
          season,
          dataDir,
          quota: plan.quota,
          storedSeasons: storedKeys,
          steps: plan.steps,
          deferred: plan.deferred,
          estimatedRequests: plan.estimatedRequests,
          note: "Sin red: este modo no consume API-Football."
        },
        null,
        2
      )
    );
    return 0;
  }

  const apiKey = process.env.API_FOOTBALL_KEY;
  if (!apiKey) {
    console.error("Falta API_FOOTBALL_KEY en el entorno. No se realizo ninguna solicitud.");
    return 2;
  }
  if (typeof globalThis.fetch !== "function") {
    throw new Error("fetch no esta disponible en este runtime.");
  }

  const today = utcDayKey();
  const ledgerKey = `budget-${today}`;
  const stored = await stores.ledger.load(ledgerKey);
  const ledger = rollover(stored ? createLedger(stored) : createLedger({ dailyLimit, day: today }), new Date());

  if (plan.steps.length === 0) {
    console.log(JSON.stringify({ mode: "run", leagueId, season, status: "NOTHING_TO_DO", quota: summarizeLedger(ledger) }, null, 2));
    return 0;
  }

  const checkpointKey = `season-${leagueId}-${season}`;
  const result = await fetchHistoricalSeason({
    leagueId,
    season,
    fetchFn: globalThis.fetch,
    apiKey,
    ledger,
    checkpointStore: stores.checkpoint,
    checkpointKey
  });

  await stores.ledger.save(ledgerKey, result.ledger || ledger);

  if (!result.completed) {
    console.log(
      JSON.stringify(
        {
          mode: "run",
          leagueId,
          season,
          status: result.interruptedReason || "INTERRUPTED",
          requestsUsed: result.requestsUsed,
          quota: summarizeLedger(result.ledger || ledger)
        },
        null,
        2
      )
    );
    return result.interruptedReason === INTERRUPT_REASONS.QUOTA_EXHAUSTED ? 4 : 1;
  }

  const validated = validateHistoricalDataset(result.checkpoint.rawRecords);
  const existing = (await stores.records.load(`${leagueId}-${season}`)) || [];
  const merged = mergeSeasonRecords(existing, validated.real);
  const manifest = await buildManifest({
    leagueId,
    season,
    records: merged.records,
    pages: result.pagesFetched,
    requestsUsed: result.requestsUsed,
    integrity: {
      ok: validated.integrity.ok,
      incompleteCount: validated.summary.incompleteCount,
      duplicateCount: validated.summary.duplicateCount,
      duplicateMatches: validated.integrity.duplicateMatches,
      teamConflicts: validated.integrity.teamConflicts
    }
  });
  const check = await verifyManifest(merged.records, manifest);

  await stores.records.save(`${leagueId}-${season}`, merged.records);
  await stores.manifests.save(`${leagueId}-${season}`, manifest);

  console.log(
    JSON.stringify(
      {
        mode: "run",
        leagueId,
        season,
        status: check.ok ? "OK" : "INTEGRITY_FAILED",
        fixtures: merged.records.length,
        added: merged.added,
        updated: merged.updated,
        requestsUsed: result.requestsUsed,
        checksum: manifest.checksum,
        issues: check.issues,
        quota: summarizeLedger(result.ledger || ledger)
      },
      null,
      2
    )
  );

  return check.ok ? 0 : 3;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`Error: ${error?.message || "desconocido"}`);
    process.exit(1);
  });
