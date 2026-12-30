#!/usr/bin/env node
/**
 * AXIOM FOOTBALL — Colector de históricos reales desde football-data.co.uk.
 *
 * Uso:
 *   node scripts/collect-football-data.mjs --competitions E0,SP1 --seasons 2425,2324
 *   node scripts/collect-football-data.mjs --dry-run
 *
 * Reglas:
 * - No usa API-Football ni ninguna clave: descarga CSV públicos de resultados.
 * - Escribe SIEMPRE fuera del repositorio (por defecto ../axiom-data, o
 *   AXIOM_DATA_DIR / --data-dir). Nada de esto se versiona.
 * - No inventa datos: si una columna no viene, el campo queda en null y el
 *   mercado correspondiente se abstendrá al analizar.
 * - Los IDs de equipo son propios de AXIOM (`teamIdSource: "AXIOM_HASH"`),
 *   estables entre ejecuciones gracias a `team-registry.json`, y no deben
 *   confundirse con los IDs de API-Football.
 * - Reanudable: un paquete ya generado con el mismo CSV no se vuelve a bajar
 *   salvo `--force`.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DATA_DIR = process.env.AXIOM_DATA_DIR || path.resolve(REPO_ROOT, "..", "axiom-data");
const SOURCE_BASE = "https://www.football-data.co.uk/mmz4281";
const PROVIDER = "football-data.co.uk";

/** Código de división de la fuente → id y nombre de competición en AXIOM. */
const COMPETITIONS = Object.freeze({
  E0: { leagueId: 39, name: "Premier League" },
  E1: { leagueId: 40, name: "Championship" },
  SP1: { leagueId: 140, name: "LaLiga" },
  SP2: { leagueId: 141, name: "LaLiga 2" },
  I1: { leagueId: 135, name: "Serie A" },
  I2: { leagueId: 136, name: "Serie B" },
  D1: { leagueId: 78, name: "Bundesliga" },
  D2: { leagueId: 79, name: "2. Bundesliga" },
  F1: { leagueId: 61, name: "Ligue 1" },
  F2: { leagueId: 62, name: "Ligue 2" },
  N1: { leagueId: 88, name: "Eredivisie" },
  P1: { leagueId: 94, name: "Primeira Liga" },
  B1: { leagueId: 144, name: "Jupiler Pro League" },
  T1: { leagueId: 203, name: "Super Lig" },
  G1: { leagueId: 197, name: "Super League Greece" },
  SC0: { leagueId: 179, name: "Scottish Premiership" }
});

const DEFAULT_COMPETITIONS = ["E0", "SP1", "I1", "D1", "F1"];
const DEFAULT_SEASONS = ["2425"];

const USAGE = `Uso: node scripts/collect-football-data.mjs [opciones]

Opciones:
  --competitions <a,b>   Códigos de división (por defecto ${DEFAULT_COMPETITIONS.join(",")}).
  --seasons <a,b>        Temporadas como 2425 (por defecto ${DEFAULT_SEASONS.join(",")}).
  --data-dir <ruta>      Directorio de salida (por defecto AXIOM_DATA_DIR o ../axiom-data).
  --limit <n>            Máximo de partidos por archivo (pruebas rápidas).
  --force                Vuelve a descargar aunque el paquete ya exista.
  --dry-run              Muestra el plan sin hacer red ni escribir archivos.
  --delay <ms>           Espera entre descargas (por defecto 1200).
  --timeout <ms>         Tiempo máximo por descarga (por defecto 30000).
  --retries <n>          Reintentos por descarga (por defecto 3).
  --help                 Muestra esta ayuda.`;

function parseArgs(argv) {
  const args = {
    competitions: DEFAULT_COMPETITIONS,
    seasons: DEFAULT_SEASONS,
    dataDir: DEFAULT_DATA_DIR,
    limit: null,
    force: false,
    dryRun: false,
    delay: 1200,
    timeout: 30000,
    retries: 3,
    help: false
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => argv[++index];
    if (flag === "--help" || flag === "-h") args.help = true;
    else if (flag === "--competitions") args.competitions = String(next()).split(",").map((v) => v.trim()).filter(Boolean);
    else if (flag === "--seasons") args.seasons = String(next()).split(",").map((v) => v.trim()).filter(Boolean);
    else if (flag === "--data-dir") args.dataDir = path.resolve(next());
    else if (flag === "--limit") args.limit = Number(next());
    else if (flag === "--delay") args.delay = Number(next());
    else if (flag === "--timeout") args.timeout = Number(next());
    else if (flag === "--retries") args.retries = Number(next());
    else if (flag === "--force") args.force = true;
    else if (flag === "--dry-run") args.dryRun = true;
    else throw new Error(`Opción desconocida: ${flag}`);
  }
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** FNV-1a de 32 bits: hash estable y barato para IDs derivados. */
function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

async function fetchText(url, { timeout, retries }) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { "user-agent": "AXIOM-FOOTBALL/1.0 (collector; +https://github.com/npistea27-alt/axiom-football)" }
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return { text: await response.text(), status: response.status };
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(500 * 2 ** attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(`No se pudo descargar ${url}: ${lastError?.message ?? "error desconocido"}`);
}

/** CSV con comillas, comas internas, BOM y finales de línea CRLF. */
export function parseCsv(text) {
  const clean = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (quoted) {
      if (char === '"') {
        if (clean[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") field += char;
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((cell) => String(cell).trim() !== ""));
}

/** `dd/mm/aa` o `dd/mm/aaaa` → ISO a mediodía UTC (la fuente no da hora fiable). */
export function toIsoDate(raw) {
  const match = String(raw ?? "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T12:00:00.000Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : iso;
}

function toNumber(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return null;
  const value = Number(text.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

/** Season de la fuente (`2425`) → año de inicio que usa el modelo. */
function seasonStart(seasonCode) {
  const code = String(seasonCode ?? "").trim();
  if (!/^\d{4}$/.test(code)) return null;
  return Number(code.slice(0, 2)) + 2000;
}

/** Registro de IDs de equipo: hash estable con sondeo ante colisión. */
function loadRegistry(file) {
  if (!existsSync(file)) return { teams: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return { teams: parsed?.teams && typeof parsed.teams === "object" ? parsed.teams : {} };
  } catch {
    return { teams: {} };
  }
}

function teamIdFor(registry, name) {
  const key = String(name ?? "").trim();
  if (!key) return null;
  const existing = registry.teams[key];
  if (existing) return existing.id;

  const taken = new Set(Object.values(registry.teams).map((entry) => entry.id));
  let candidate = 900000 + (fnv1a(key) % 99999);
  while (taken.has(candidate)) candidate = 900000 + ((candidate - 900000 + 1) % 99999);
  registry.teams[key] = { id: candidate, name: key, source: "AXIOM_HASH" };
  return candidate;
}

const STAT_COLUMNS = [
  ["HS", "shotsTotal"],
  ["AS", "shotsTotal"],
  ["HST", "shotsOnTarget"],
  ["AST", "shotsOnTarget"],
  ["HC", "corners"],
  ["AC", "corners"],
  ["HF", "fouls"],
  ["AF", "fouls"],
  ["HY", "yellowCards"],
  ["AY", "yellowCards"],
  ["HR", "redCards"],
  ["AR", "redCards"],
  ["HO", "offsides"],
  ["AO", "offsides"]
];

function buildTeamStats(get, side) {
  const prefix = side === "home" ? "H" : "A";
  const stats = {};
  for (const [column, field] of STAT_COLUMNS) {
    if (!column.startsWith(prefix)) continue;
    const value = toNumber(get(column));
    stats[field] = Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (Number.isFinite(stats.shotsOnTarget) && Number.isFinite(stats.shotsTotal) && stats.shotsOnTarget > stats.shotsTotal) {
    stats.shotsOnTarget = null;
  }
  return Object.values(stats).some((value) => value !== null) ? stats : null;
}

/**
 * Convierte el CSV en registros canónicos. Devuelve también los problemas
 * detectados: nunca corrige un resultado en silencio.
 */
export function buildRecords(csvText, { code, seasonCode, registry, fetchedAt, limit = null }) {
  const rows = parseCsv(csvText);
  if (!rows.length) return { records: [], problems: [{ type: "EMPTY_FILE", detail: "El CSV no tiene filas." }], header: [] };

  const header = rows[0].map((cell) => String(cell).trim());
  const headerIndex = new Map(header.map((name, index) => [name, index]));
  const get = (row) => (column) => (headerIndex.has(column) ? row[headerIndex.get(column)] : "");

  const competition = COMPETITIONS[code];
  const season = seasonStart(seasonCode);
  const records = [];
  const problems = [];
  const seenFixtures = new Map();
  const seenMatches = new Map();

  const dataRows = rows.slice(1);
  const usable = Number.isFinite(limit) && limit > 0 ? dataRows.slice(0, limit) : dataRows;

  for (const [offset, row] of usable.entries()) {
    const access = get(row);
    const homeTeamName = String(access("HomeTeam") ?? "").trim();
    const awayTeamName = String(access("AwayTeam") ?? "").trim();
    const date = toIsoDate(access("Date"));
    const homeGoals = toNumber(access("FTHG"));
    const awayGoals = toNumber(access("FTAG"));

    if (!homeTeamName || !awayTeamName || !date) {
      problems.push({ type: "ROW_INVALID", row: offset + 2, detail: "Faltan equipos o fecha válida." });
      continue;
    }
    if (!Number.isInteger(homeGoals) || !Number.isInteger(awayGoals)) {
      problems.push({ type: "ROW_WITHOUT_RESULT", row: offset + 2, detail: `${homeTeamName} vs ${awayTeamName}: sin resultado final.` });
      continue;
    }
    if (homeGoals < 0 || awayGoals < 0 || homeGoals > 15 || awayGoals > 15) {
      problems.push({ type: "ROW_OUT_OF_RANGE", row: offset + 2, detail: `Goles fuera de rango (${homeGoals}-${awayGoals}).` });
      continue;
    }
    if (homeTeamName.toLowerCase() === awayTeamName.toLowerCase()) {
      problems.push({ type: "ROW_SAME_TEAM", row: offset + 2, detail: `${homeTeamName} contra sí mismo.` });
      continue;
    }

    let homeGoalsHT = toNumber(access("HTHG"));
    let awayGoalsHT = toNumber(access("HTAG"));
    if (!Number.isInteger(homeGoalsHT) || !Number.isInteger(awayGoalsHT) || homeGoalsHT < 0 || awayGoalsHT < 0) {
      homeGoalsHT = null;
      awayGoalsHT = null;
    } else if (homeGoalsHT > homeGoals || awayGoalsHT > awayGoals) {
      problems.push({
        type: "HALFTIME_INCONSISTENT",
        row: offset + 2,
        detail: `${homeTeamName} vs ${awayTeamName}: descanso ${homeGoalsHT}-${awayGoalsHT} mayor que el final ${homeGoals}-${awayGoals}.`
      });
      homeGoalsHT = null;
      awayGoalsHT = null;
    }

    const fixtureId = 800000000 + (fnv1a(`${code}|${date}|${homeTeamName}|${awayTeamName}`) % 199999999);
    const matchKey = `${homeTeamName.toLowerCase()}|${awayTeamName.toLowerCase()}|${date.slice(0, 10)}`;

    const previous = seenMatches.get(matchKey);
    if (previous) {
      if (previous.homeGoals !== homeGoals || previous.awayGoals !== awayGoals) {
        problems.push({
          type: "DUPLICATE_CONFLICT",
          row: offset + 2,
          detail: `${homeTeamName} vs ${awayTeamName} (${date.slice(0, 10)}) aparece dos veces con resultados distintos.`
        });
      }
      continue;
    }
    if (seenFixtures.has(fixtureId)) {
      problems.push({ type: "DUPLICATE_FIXTURE_ID", row: offset + 2, detail: `fixtureId ${fixtureId} repetido.` });
      continue;
    }

    const homeStats = buildTeamStats(access, "home");
    const awayStats = buildTeamStats(access, "away");

    const record = {
      fixtureId,
      leagueId: competition?.leagueId ?? null,
      season,
      date,
      status: "FT",
      homeTeamId: teamIdFor(registry, homeTeamName),
      homeTeamName,
      awayTeamId: teamIdFor(registry, awayTeamName),
      awayTeamName,
      homeGoals,
      awayGoals,
      homeGoalsHT,
      awayGoalsHT,
      // La fuente solo publica el día: la hora es un relleno a mediodía UTC y
      // la interfaz debe decir «hora no disponible», no 12:00.
      kickoffPrecision: "date",
      dataSource: "REAL",
      fetchedAt,
      stats: homeStats || awayStats ? { home: homeStats, away: awayStats, halves: null } : null,
      players: []
    };

    seenFixtures.set(fixtureId, record);
    seenMatches.set(matchKey, record);
    records.push(record);
  }

  return { records, problems, header };
}

function coverageOf(records) {
  const fields = ["corners", "yellowCards", "redCards", "fouls", "shotsTotal", "shotsOnTarget", "offsides"];
  const coverage = { matches: records.length, halftime: 0, stats: {} };
  for (const field of fields) coverage.stats[field] = 0;
  for (const record of records) {
    if (Number.isFinite(record.homeGoalsHT) && Number.isFinite(record.awayGoalsHT)) coverage.halftime += 1;
    for (const field of fields) {
      if (Number.isFinite(record.stats?.home?.[field]) && Number.isFinite(record.stats?.away?.[field])) coverage.stats[field] += 1;
    }
  }
  return coverage;
}

function writeJson(file, payload) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(temporary, file);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }

  const unknown = args.competitions.filter((code) => !COMPETITIONS[code]);
  if (unknown.length) throw new Error(`Competición no soportada: ${unknown.join(", ")}. Válidas: ${Object.keys(COMPETITIONS).join(", ")}`);
  const badSeasons = args.seasons.filter((code) => seasonStart(code) === null);
  if (badSeasons.length) throw new Error(`Temporada con formato inválido: ${badSeasons.join(", ")} (se espera 2425).`);

  const rawDir = path.join(args.dataDir, "raw", "football-data");
  const packageDir = path.join(args.dataDir, "packages", "football-data");
  const registryFile = path.join(args.dataDir, "team-registry.json");

  console.log(`Fuente: ${PROVIDER} · salida: ${args.dataDir}`);
  console.log(`Competiciones: ${args.competitions.join(", ")} · temporadas: ${args.seasons.join(", ")}`);
  if (args.dryRun) console.log("Modo simulación: no se descarga ni se escribe nada.");

  const registry = loadRegistry(registryFile);
  const summary = { generatedAt: new Date().toISOString(), source: PROVIDER, packages: [], problems: [] };

  for (const code of args.competitions) {
    for (const seasonCode of args.seasons) {
      const competition = COMPETITIONS[code];
      const name = `${code}-${seasonCode}`;
      const url = `${SOURCE_BASE}/${seasonCode}/${code}.csv`;
      const rawFile = path.join(rawDir, `${name}.csv`);
      const packageFile = path.join(packageDir, `${name}.json`);

      if (!args.force && existsSync(packageFile) && existsSync(rawFile)) {
        console.log(`· ${name}: ya existe, se omite (usa --force para regenerar).`);
        try {
          const existing = JSON.parse(readFileSync(packageFile, "utf8"));
          summary.packages.push({
            id: name,
            leagueId: competition.leagueId,
            competition: competition.name,
            season: seasonStart(seasonCode),
            records: existing.counts?.records ?? existing.records?.length ?? 0,
            file: packageFile,
            skipped: true
          });
        } catch {
          console.log(`  aviso: ${name} tiene un paquete ilegible; se regenerará con --force.`);
        }
        continue;
      }

      if (args.dryRun) {
        console.log(`· ${name}: descargaría ${url} → ${packageFile}`);
        continue;
      }

      console.log(`· ${name}: descargando ${url}`);
      let text;
      try {
        ({ text } = await fetchText(url, { timeout: args.timeout, retries: args.retries }));
      } catch (error) {
        console.error(`  error: ${error.message}`);
        summary.problems.push({ package: name, type: "DOWNLOAD_FAILED", detail: error.message });
        continue;
      }
      await sleep(args.delay);

      const fetchedAt = new Date().toISOString();
      const { records, problems, header } = buildRecords(text, {
        code,
        seasonCode,
        registry,
        fetchedAt,
        limit: args.limit
      });

      mkdirSync(rawDir, { recursive: true });
      writeFileSync(rawFile, text, "utf8");

      const coverage = coverageOf(records);
      const payload = {
        packageVersion: 1,
        generatedAt: fetchedAt,
        competition: {
          code,
          leagueId: competition.leagueId,
          name: competition.name,
          season: seasonStart(seasonCode),
          seasonCode
        },
        source: {
          provider: PROVIDER,
          url,
          retrievedAt: fetchedAt,
          notes: "Resultados y estadísticas publicadas por football-data.co.uk. Revisa sus condiciones antes de redistribuir."
        },
        teamIdSource: "AXIOM_HASH",
        checksums: {
          rawCsv: sha256(text),
          records: sha256(JSON.stringify(records))
        },
        columns: header,
        counts: {
          records: records.length,
          withStats: records.filter((record) => record.stats).length,
          withHalftime: coverage.halftime
        },
        coverage,
        problems,
        records
      };

      writeJson(packageFile, payload);
      writeJson(registryFile, { generatedAt: fetchedAt, teams: registry.teams });

      summary.packages.push({
        id: name,
        leagueId: competition.leagueId,
        competition: competition.name,
        season: seasonStart(seasonCode),
        records: records.length,
        withStats: payload.counts.withStats,
        withHalftime: payload.counts.withHalftime,
        file: packageFile,
        raw: rawFile
      });
      summary.problems.push(...problems.map((problem) => ({ package: name, ...problem })));

      console.log(`  ${records.length} partidos · ${payload.counts.withStats} con estadísticas · ${coverage.halftime} con descanso · ${problems.length} incidencias`);
    }
  }

  if (!args.dryRun) {
    writeJson(path.join(args.dataDir, "manifest.json"), summary);
    const totals = summary.packages.reduce(
      (acc, entry) => ({ records: acc.records + (entry.records || 0), withStats: acc.withStats + (entry.withStats || 0) }),
      { records: 0, withStats: 0 }
    );
    console.log(`\nTotal: ${summary.packages.length} paquetes · ${totals.records} partidos · ${totals.withStats} con estadísticas.`);
    console.log(`Manifiesto: ${path.join(args.dataDir, "manifest.json")}`);
    if (summary.problems.length) console.log(`Incidencias registradas: ${summary.problems.length}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
