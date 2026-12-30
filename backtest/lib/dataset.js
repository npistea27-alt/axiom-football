/**
 * Carga y auditoría del conjunto de datos históricos para el backtest.
 *
 * Solo lectura: no escribe ni normaliza los archivos originales. Devuelve
 * registros canónicos, inventario verificable y checksums reproducibles.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const REQUIRED_FIELDS = Object.freeze([
  "fixtureId",
  "leagueId",
  "season",
  "date",
  "homeTeamId",
  "awayTeamId",
  "homeGoals",
  "awayGoals"
]);

const STAT_FIELDS = Object.freeze([
  "corners",
  "yellowCards",
  "redCards",
  "shotsTotal",
  "shotsOnTarget",
  "fouls",
  "offsides"
]);

const MIDDAY_UTC = "T12:00:00.000Z";

/**
 * Precisión temporal declarada por la fuente.
 * `time` solo si el archivo lo declara explícitamente; si el campo no existe se
 * trata como desconocida y se ordena de forma conservadora (nunca intra-día).
 */
export function kickoffPrecision(record) {
  const declared = record?.kickoffPrecision;
  if (declared === "time" || declared === "date") return declared;
  return String(record?.date ?? "").endsWith(MIDDAY_UTC) ? "date" : "unknown";
}

/** Día UTC (YYYY-MM-DD) del registro, o null si la fecha no es válida. */
export function dayOf(record) {
  const ms = new Date(record?.date ?? NaN).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

export function dayStartMs(day) {
  const ms = new Date(`${day}T00:00:00.000Z`).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/** Checksum estable de los registros: ordena claves y serializa sin espacios. */
export function recordsChecksum(records) {
  const canonical = JSON.stringify(
    (Array.isArray(records) ? records : []).map((record) =>
      Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]))
    )
  );
  return sha256(Buffer.from(canonical, "utf8"));
}

function validateRecord(record, source) {
  const problems = [];
  for (const field of REQUIRED_FIELDS) {
    if (record?.[field] === undefined || record?.[field] === null) problems.push(`falta ${field}`);
  }
  if (!Number.isFinite(new Date(record?.date ?? NaN).getTime())) problems.push("fecha inválida");
  const home = Number(record?.homeGoals);
  const away = Number(record?.awayGoals);
  if (!Number.isFinite(home) || home < 0) problems.push("goles locales inválidos");
  if (!Number.isFinite(away) || away < 0) problems.push("goles visitantes inválidos");
  if (String(record?.homeTeamId) === String(record?.awayTeamId)) problems.push("mismo equipo en ambos lados");
  return problems.map((problem) => ({ source, fixtureId: record?.fixtureId ?? null, problem }));
}

/**
 * Lee todos los paquetes `*.json` de un directorio.
 * Devuelve registros, inventario por archivo y problemas de esquema.
 */
export function loadDataset(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .sort();

  const records = [];
  const packages = [];
  const problems = [];

  for (const file of files) {
    const full = path.join(dir, file);
    const raw = fs.readFileSync(full);
    const pkg = JSON.parse(raw.toString("utf8"));
    const list = Array.isArray(pkg.records) ? pkg.records : [];
    for (const record of list) {
      problems.push(...validateRecord(record, file));
      records.push(record);
    }
    packages.push({
      file,
      sha256: sha256(raw),
      records: list.length,
      competition: pkg.competition ?? null,
      source: pkg.source ?? null,
      generatedAt: pkg.generatedAt ?? null,
      packageChecksums: pkg.checksums ?? null,
      coverage: pkg.coverage ?? null,
      problems: Array.isArray(pkg.problems) ? pkg.problems.length : 0
    });
  }

  return { records, packages, problems, directory: dir, checksum: recordsChecksum(records) };
}

/** Separación estricta de procedencia: el backtest principal usa solo REAL. */
export function partitionByProvenance(records) {
  const list = Array.isArray(records) ? records : [];
  const real = list.filter((record) => record?.dataSource === "REAL");
  const synthetic = list.filter(
    (record) => record?.dataSource === "SYNTHETIC_TEST_FIXTURE" || record?.dataSource === "SYNTHETIC"
  );
  const unlabelled = list.filter(
    (record) => record?.dataSource !== "REAL" && record?.dataSource !== "SYNTHETIC_TEST_FIXTURE" && record?.dataSource !== "SYNTHETIC"
  );
  return { real, synthetic, unlabelled, total: list.length };
}

/** Duplicados por `fixtureId`. Devuelve el conjunto de ids repetidos y sus registros. */
export function findDuplicates(records) {
  const byId = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const key = String(record?.fixtureId);
    const list = byId.get(key) ?? [];
    list.push(record);
    byId.set(key, list);
  }
  const duplicated = [...byId.entries()].filter(([, list]) => list.length > 1);
  return {
    count: duplicated.reduce((acc, [, list]) => acc + list.length - 1, 0),
    ids: duplicated.map(([id]) => id),
    records: duplicated
  };
}

/**
 * Elimina duplicados conservando el primer registro de cada `fixtureId` y
 * descartando los que no coinciden exactamente (marcador distinto = conflicto).
 */
export function dedupeByFixtureId(records) {
  const seen = new Map();
  const kept = [];
  const conflicts = [];
  for (const record of Array.isArray(records) ? records : []) {
    const key = String(record?.fixtureId);
    if (!seen.has(key)) {
      seen.set(key, record);
      kept.push(record);
      continue;
    }
    const first = seen.get(key);
    const sameScore = Number(first.homeGoals) === Number(record.homeGoals) && Number(first.awayGoals) === Number(record.awayGoals);
    conflicts.push({ fixtureId: record.fixtureId, sameScore, kept: sameScore, dropped: record });
  }
  return { records: kept, conflicts };
}

/** Inventario verificable del conjunto (fuentes, ligas, temporadas, cobertura). */
export function buildInventory(dataset) {
  const records = Array.isArray(dataset.records) ? dataset.records : [];
  const byLeagueSeason = new Map();
  const stats = Object.fromEntries(STAT_FIELDS.map((field) => [field, 0]));
  let halftime = 0;
  let players = 0;
  let halvesStats = 0;
  const days = [];
  const precisions = {};
  const teamIds = new Set();
  const teamDay = new Set();
  let sameDayTeamConflicts = 0;

  for (const record of records) {
    const key = `${record.leagueId}:${record.season}`;
    const entry = byLeagueSeason.get(key) ?? {
      leagueId: record.leagueId,
      season: record.season,
      matches: 0,
      firstDay: null,
      lastDay: null
    };
    entry.matches += 1;
    const day = dayOf(record);
    if (day) {
      entry.firstDay = entry.firstDay === null || day < entry.firstDay ? day : entry.firstDay;
      entry.lastDay = entry.lastDay === null || day > entry.lastDay ? day : entry.lastDay;
      days.push(day);
    }
    byLeagueSeason.set(key, entry);

    if (Number.isFinite(record.homeGoalsHT) && Number.isFinite(record.awayGoalsHT)) halftime += 1;
    if (Array.isArray(record.players) && record.players.length > 0) players += 1;
    if (record.stats?.halves) halvesStats += 1;
    for (const field of STAT_FIELDS) {
      if (Number.isFinite(record.stats?.home?.[field]) && Number.isFinite(record.stats?.away?.[field])) stats[field] += 1;
    }

    const precision = kickoffPrecision(record);
    precisions[precision] = (precisions[precision] ?? 0) + 1;

    for (const teamId of [record.homeTeamId, record.awayTeamId]) {
      teamIds.add(String(teamId));
      const key2 = `${record.leagueId}:${teamId}@${day}`;
      if (teamDay.has(key2)) sameDayTeamConflicts += 1;
      else teamDay.add(key2);
    }
  }

  const duplicates = findDuplicates(records);

  return {
    datasetChecksum: dataset.checksum,
    records: records.length,
    packages: dataset.packages,
    leagues: [...byLeagueSeason.values()].sort((a, b) => (a.leagueId - b.leagueId) || (a.season - b.season)),
    teams: teamIds.size,
    firstDay: days.length ? days.reduce((min, day) => (day < min ? day : min)) : null,
    lastDay: days.length ? days.reduce((max, day) => (day > max ? day : max)) : null,
    kickoffPrecision: precisions,
    coverage: {
      halftime,
      stats,
      players,
      halvesStats
    },
    quality: {
      duplicates: duplicates.count,
      duplicateIds: duplicates.ids.slice(0, 20),
      sameDayTeamConflicts,
      schemaProblems: dataset.problems.length,
      schemaProblemsSample: dataset.problems.slice(0, 10)
    }
  };
}

/**
 * Orden cronológico determinista y conservador:
 * por día, luego por `fixtureId`. Nunca asume orden intra-día.
 */
export function sortChronologically(records) {
  return [...(Array.isArray(records) ? records : [])].sort((a, b) => {
    const dayA = dayOf(a) ?? "9999-12-31";
    const dayB = dayOf(b) ?? "9999-12-31";
    if (dayA !== dayB) return dayA < dayB ? -1 : 1;
    return String(a.fixtureId) < String(b.fixtureId) ? -1 : String(a.fixtureId) > String(b.fixtureId) ? 1 : 0;
  });
}

/**
 * Historia válida para predecir un partido: estrictamente anterior al día del
 * partido. Se excluye el mismo día completo porque con fecha sin hora no puede
 * demostrarse el orden intra-día.
 */
export function historyBeforeDay(records, day) {
  const limit = dayStartMs(day);
  if (!Number.isFinite(limit)) return [];
  return (Array.isArray(records) ? records : []).filter((record) => {
    const recordDay = dayOf(record);
    if (!recordDay) return false;
    return dayStartMs(recordDay) < limit;
  });
}
