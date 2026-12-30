/**
 * AXIOM FOOTBALL — Importación manual de históricos.
 *
 * Acepta tres formatos, siempre desde un archivo local:
 *   1. Exportación de API-Football con estructura `{ response: [...] }`.
 *   2. Registros canónicos AXIOM (`[...]` o `{ records: [...] }`).
 *   3. CSV con cabeceras configurables.
 *
 * El resultado es una vista previa: aceptados, rechazados, duplicados y estado
 * de integridad. Nada se guarda hasta que el llamador aplique la importación.
 *
 * Ningún registro se presenta como histórico autenticado: la procedencia se
 * marca siempre como declarada por el usuario (`UNVERIFIED`).
 */

import { normalizeApiFixture } from "./historical-ingestion.js";
import { validateHistoricalMatch, validateHistoricalDataset } from "./validate-historical-data.js";
import { buildManifest, computeDatasetChecksum, mergeSeasonRecords, recordFingerprint } from "./ingestion-manifest.js";
import { detectTeamConflicts } from "./historical-store.js";
import { normalizeMatchStats, normalizePlayerStats, normalizeTeamStats, statsCoverage } from "./match-stats-schema.js";

export const IMPORT_FORMATS = Object.freeze({
  AUTO: "AUTO",
  API_FOOTBALL: "API_FOOTBALL",
  CANONICAL: "CANONICAL",
  CSV: "CSV"
});

export const VERIFICATION_LEVELS = Object.freeze({
  UNVERIFIED: "UNVERIFIED",
  CHECKSUM_MATCHED: "CHECKSUM_MATCHED"
});

export const REQUIRED_FIELDS = Object.freeze([
  "fixtureId",
  "leagueId",
  "season",
  "date",
  "homeTeamId",
  "awayTeamId",
  "homeGoals",
  "awayGoals",
  "status"
]);

/** Alias de cabeceras CSV aceptados (sin acentos y en minúsculas). */
export const CSV_FIELD_ALIASES = Object.freeze({
  fixtureId: ["fixtureid", "matchid", "id", "partido", "fixture"],
  leagueId: ["leagueid", "liga", "league", "competicion", "league_id"],
  season: ["season", "temporada", "year", "anio", "temporada_ano"],
  date: ["date", "fecha", "kickoff", "fecha_partido", "fecha_hora"],
  homeTeamId: ["hometeamid", "homeid", "home_id", "localid", "idlocal", "local"],
  awayTeamId: ["awayteamid", "awayid", "away_id", "visitanteid", "idvisitante", "visitante"],
  homeGoals: ["homegoals", "goleslocal", "goles_local", "home_goals", "gl"],
  awayGoals: ["awaygoals", "golesvisitante", "goles_visitante", "away_goals", "gv"],
  status: ["status", "estado", "resultado_estado"],
  homeTeamName: ["hometeamname", "nombrelocal", "local_nombre", "home_name"],
  awayTeamName: ["awayteamname", "nombrevisitante", "visitante_nombre", "away_name"]
});

/**
 * Cabeceras genéricas que pueden llevar el nombre del equipo. Solo se usan si
 * la columna no quedó asignada a un ID: «Local» puede ser un ID o un nombre
 * según el archivo, y elegir la interpretación incorrecta rompía el análisis.
 */
const GENERIC_TEAM_NAME_ALIASES = Object.freeze({
  homeTeamName: ["local", "equipolocal", "casalocal", "home"],
  awayTeamName: ["visitante", "equipovisitante", "casavisitante", "away"]
});

const DELIMITERS = [",", ";", "\t", "|"];

export function normalizeHeader(name) {
  return String(name ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

function detectDelimiter(line) {
  let best = ",";
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = line.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

/** Parser CSV mínimo con soporte de comillas dobles y comillas escapadas. */
export function parseDelimited(text, delimiter) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ""));
}

function normalizeDate(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const text = String(value).trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00.000Z` : text;
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : text;
}

function normalizeNumber(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(String(value).trim().replace(",", "."));
  return Number.isFinite(number) ? number : value;
}

/**
 * Marcas explícitas de dato de prueba. Una marca sintética gana siempre: ningún
 * archivo puede convertir un fixture de prueba en `REAL`, ni aunque se declare
 * lo contrario en el mismo objeto.
 */
const SYNTHETIC_FLAGS = ["synthetic", "isSynthetic", "syntheticFixture", "testFixture", "isTestFixture", "test"];

export function hasSyntheticMarker(item) {
  if (!item || typeof item !== "object") return false;
  if (SYNTHETIC_FLAGS.some((flag) => item[flag] === true || item[flag] === "true")) return true;
  if (item.provenance?.verification === "SYNTHETIC") return true;
  const source = String(item.dataSource ?? item.source ?? "").trim().toUpperCase();
  return source === "SYNTHETIC" || source === "SYNTHETIC_TEST_FIXTURE" || source === "TEST";
}

function normalizeSource(value, item = null) {
  if (hasSyntheticMarker(item)) return "SYNTHETIC_TEST_FIXTURE";
  const text = String(value ?? "").trim().toUpperCase();
  if (text === "SYNTHETIC" || text === "SYNTHETIC_TEST_FIXTURE" || text === "TEST") return "SYNTHETIC_TEST_FIXTURE";
  return "REAL";
}

/** Convierte una fila (objeto) al esquema canónico AXIOM con procedencia. */
export function toCanonicalRecord(item, { importedAt, fileName = null, format = "CANONICAL" } = {}) {
  if (!item || typeof item !== "object") return null;
  const source = normalizeSource(item.dataSource ?? item.source, item);
  return {
    fixtureId: normalizeNumber(item.fixtureId ?? item.matchId ?? item.id),
    leagueId: normalizeNumber(item.leagueId ?? item.liga),
    season: normalizeNumber(item.season ?? item.temporada),
    date: normalizeDate(item.date ?? item.fecha),
    status: String(item.status ?? item.estado ?? "").trim().toUpperCase(),
    homeTeamId: normalizeNumber(item.homeTeamId),
    homeTeamName: item.homeTeamName ?? "",
    awayTeamId: normalizeNumber(item.awayTeamId),
    awayTeamName: item.awayTeamName ?? "",
    homeGoals: normalizeNumber(item.homeGoals),
    awayGoals: normalizeNumber(item.awayGoals),
    homeGoalsHT: normalizeNumber(item.homeGoalsHT ?? item.htHomeGoals ?? item.halftimeHomeGoals),
    awayGoalsHT: normalizeNumber(item.awayGoalsHT ?? item.htAwayGoals ?? item.halftimeAwayGoals),
    kickoffPrecision: item.kickoffPrecision === "time" || item.kickoffPrecision === "date" ? item.kickoffPrecision : null,
    dataSource: source,
    fetchedAt: item.fetchedAt ?? item.ingestionTimestamp ?? importedAt,
    provenance: {
      type: "MANUAL_IMPORT",
      verification: source === "REAL" ? VERIFICATION_LEVELS.UNVERIFIED : "SYNTHETIC",
      fileName,
      format,
      importedAt
    },
    stats: normalizeMatchStats(item.stats ?? null, {
      homeTeamId: item.homeTeamId,
      awayTeamId: item.awayTeamId
    }),
    players: Array.isArray(item.players)
      ? item.players.map(normalizePlayerStats).filter(Boolean)
      : []
  };
}

export function detectFormat(content) {
  if (content && typeof content === "object") {
    return Array.isArray(content?.response) ? IMPORT_FORMATS.API_FOOTBALL : IMPORT_FORMATS.CANONICAL;
  }
  const text = String(content ?? "").trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed?.response) ? IMPORT_FORMATS.API_FOOTBALL : IMPORT_FORMATS.CANONICAL;
    } catch {
      return IMPORT_FORMATS.CANONICAL;
    }
  }
  return IMPORT_FORMATS.CSV;
}

function resolveColumns(headers, headerMap = null) {
  const normalized = headers.map(normalizeHeader);
  const columns = {};

  if (headerMap && typeof headerMap === "object") {
    for (const field of Object.keys(CSV_FIELD_ALIASES)) {
      const wanted = headerMap[field];
      if (wanted === undefined || wanted === null) continue;
      const index = normalized.indexOf(normalizeHeader(wanted));
      if (index >= 0) columns[field] = index;
    }
    return columns;
  }

  for (const [field, aliases] of Object.entries(CSV_FIELD_ALIASES)) {
    // Prioridad del alias: si el archivo trae "Local" y "LocalId", gana "LocalId".
    const alias = aliases.find((candidate) => normalized.includes(candidate));
    if (alias) columns[field] = normalized.indexOf(alias);
  }

  // Una cabecera libre («Local» sin «LocalId») es el nombre del equipo, nunca el ID.
  const used = new Set(Object.values(columns));
  for (const [field, aliases] of Object.entries(GENERIC_TEAM_NAME_ALIASES)) {
    if (columns[field] !== undefined) continue;
    const alias = aliases.find((candidate) => normalized.includes(candidate) && !used.has(normalized.indexOf(candidate)));
    if (alias) {
      const index = normalized.indexOf(alias);
      columns[field] = index;
      used.add(index);
    }
  }
  return columns;
}

export function csvToRecords(text, { delimiter = null, headerMap = null } = {}) {
  const clean = String(text ?? "").replace(/^\uFEFF/, "");
  const lines = clean.split("\n");
  const firstLine = lines.find((line) => line.trim() !== "") || "";
  const separator = delimiter || detectDelimiter(firstLine);
  const rows = parseDelimited(clean, separator);

  if (rows.length === 0) {
    return { records: [], columns: {}, delimiter: separator, errors: ["El CSV está vacío."] };
  }

  const headers = rows[0].map((cell) => String(cell).trim());
  const columns = resolveColumns(headers, headerMap);
  const missing = REQUIRED_FIELDS.filter((field) => columns[field] === undefined);
  if (missing.length > 0) {
    return {
      records: [],
      columns,
      delimiter: separator,
      errors: [`Faltan columnas obligatorias: ${missing.join(", ")}.`]
    };
  }

  const errors = [];
  const records = [];
  for (let index = 1; index < rows.length; index += 1) {
    const cells = rows[index];
    if (cells.length !== headers.length) {
      errors.push(`Fila ${index + 1}: ${cells.length} columnas, se esperaban ${headers.length}.`);
      continue;
    }
    const item = {};
    for (const [field, columnIndex] of Object.entries(columns)) {
      item[field] = cells[columnIndex];
    }
    records.push(item);
  }

  return { records, columns, delimiter: separator, errors };
}

function parseJsonContent(content) {
  if (content && typeof content === "object") return content;
  try {
    return JSON.parse(String(content));
  } catch (error) {
    throw new Error(`JSON inválido: ${error?.message || "no se pudo leer el archivo"}.`);
  }
}

function extractRawRecords(payload, format) {
  if (format === IMPORT_FORMATS.API_FOOTBALL) {
    if (!Array.isArray(payload?.response)) {
      throw new Error("El JSON no contiene una lista `response` de API-Football.");
    }
    return payload.response;
  }
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.records)) return payload.records;
  throw new Error("Formato no reconocido: se espera un array, { records: [...] } o { response: [...] }.");
}

/**
 * Construye la vista previa de importación. No escribe nada.
 * `ok` indica si la importación puede confirmarse.
 */
export async function buildImportPreview({
  content,
  format = IMPORT_FORMATS.AUTO,
  fileName = null,
  importedAt = new Date().toISOString(),
  existingRecords = [],
  csv = {}
} = {}) {
  const resolvedFormat = format === IMPORT_FORMATS.AUTO ? detectFormat(content) : format;
  const context = { importedAt, fileName, format: resolvedFormat };
  const existing = Array.isArray(existingRecords) ? existingRecords : [];

  let raw = [];
  const parseErrors = [];

  if (resolvedFormat === IMPORT_FORMATS.CSV) {
    const parsed = csvToRecords(content, csv);
    raw = parsed.records;
    parseErrors.push(...parsed.errors);
  } else {
    const payload = parseJsonContent(content);
    const isApi = resolvedFormat === IMPORT_FORMATS.API_FOOTBALL;
    const items = extractRawRecords(payload, isApi ? IMPORT_FORMATS.API_FOOTBALL : IMPORT_FORMATS.CANONICAL);
    // Un archivo marcado como prueba no puede entrar como REAL por la puerta de
    // API-Football: la marca del archivo o del fixture manda sobre el formato.
    const fileIsSynthetic = hasSyntheticMarker(payload);
    raw = items.map((item) =>
      isApi
        ? normalizeApiFixture(item, {
            fetchedAt: importedAt,
            dataSource: fileIsSynthetic || hasSyntheticMarker(item) ? "SYNTHETIC_TEST_FIXTURE" : "REAL"
          })
        : item
    );
  }

  const existingById = new Map();
  for (const record of existing) {
    existingById.set(String(record.fixtureId ?? record.matchId), record);
  }

  const accepted = [];
  const rejected = [];
  const duplicates = [];
  const seenInFile = new Map();
  let conflictingDuplicates = false;

  raw.forEach((item, index) => {
    const row = index + 1;
    if (!item) {
      rejected.push({ row, record: null, errors: ["Registro vacío."] });
      return;
    }
    const record = toCanonicalRecord(item, context);
    const check = validateHistoricalMatch(record);
    if (!check.valid) {
      rejected.push({ row, record, errors: check.errors });
      return;
    }

    const id = String(record.fixtureId);
    if (seenInFile.has(id)) {
      const previousInFile = seenInFile.get(id);
      if (recordFingerprint(previousInFile) === recordFingerprint(record)) {
        duplicates.push({ row, fixtureId: record.fixtureId, kind: "DUPLICADO_EN_ARCHIVO" });
      } else {
        conflictingDuplicates = true;
        rejected.push({ row, record, errors: ["duplicado en el archivo con contenido distinto"] });
      }
      return;
    }
    seenInFile.set(id, record);

    const previous = existingById.get(id);
    if (previous) {
      const identical = recordFingerprint(previous) === recordFingerprint(record);
      duplicates.push({ row, fixtureId: record.fixtureId, kind: identical ? "YA_IMPORTADO" : "ACTUALIZA" });
      if (identical) return;
    }

    accepted.push(record);
  });

  const datasetCheck = validateHistoricalDataset(accepted);
  const acceptedIds = new Set(accepted.map((record) => String(record.fixtureId)));
  const calendarConflicts = detectTeamConflicts([...existing, ...accepted]).filter((conflict) =>
    conflict.matchIds.some((id) => acceptedIds.has(String(id)))
  );

  const blockers = [];
  if (parseErrors.length > 0) blockers.push(...parseErrors);
  // Un nombre de equipo en la columna del ID no se puede analizar: se explica
  // qué columna añadir en vez de aceptar filas que luego no encuentran equipos.
  const nameInIdColumn = rejected.filter((entry) =>
    (entry.errors || []).some((message) => /no es un ID de equipo numérico/.test(message))
  );
  if (nameInIdColumn.length > 0) {
    blockers.push(
      `La columna de equipo contiene nombres, no IDs (${nameInIdColumn.length} fila(s)). ` +
        "AXIOM necesita el ID numérico de cada equipo: añade columnas localId/visitanteId o importa una exportación de API-Football."
    );
  }
  if (conflictingDuplicates) blockers.push("Hay fixtureId repetidos con contenido distinto en el archivo.");
  if (accepted.length === 0 && (rejected.length > 0 || raw.length === 0)) {
    blockers.push("No hay registros aceptados para importar.");
  }
  if (datasetCheck.integrity.duplicateMatches.length > 0) {
    blockers.push("Hay partidos duplicados por equipos y día dentro del archivo.");
  }
  if (datasetCheck.integrity.teamConflicts.length > 0) {
    blockers.push("Hay equipos con dos partidos el mismo día o nombres inconsistentes.");
  }
  if (calendarConflicts.length > 0) {
    blockers.push("El archivo entra en conflicto de calendario con los históricos ya guardados.");
  }
  if (datasetCheck.integrity.mixedSources) {
    blockers.push("El archivo mezcla datos reales y sintéticos; sepáralos antes de importar.");
  }

  const byLeagueSeason = new Map();
  for (const record of accepted) {
    const key = `${record.leagueId}:${record.season}`;
    const entry = byLeagueSeason.get(key) || { leagueId: Number(record.leagueId), season: Number(record.season), accepted: 0 };
    entry.accepted += 1;
    byLeagueSeason.set(key, entry);
  }

  const sources = { real: 0, synthetic: 0 };
  for (const record of accepted) {
    if (record.dataSource === "REAL") sources.real += 1;
    else sources.synthetic += 1;
  }

  return {
    format: resolvedFormat,
    fileName,
    importedAt,
    totalInput: raw.length,
    accepted,
    rejected,
    duplicates,
    summary: {
      accepted: accepted.length,
      rejected: rejected.length,
      duplicates: duplicates.length,
      updates: duplicates.filter((entry) => entry.kind === "ACTUALIZA").length,
      byLeagueSeason: [...byLeagueSeason.values()].sort(
        (a, b) => a.leagueId - b.leagueId || a.season - b.season
      ),
      leagues: [...new Set(accepted.map((record) => Number(record.leagueId)))].sort((a, b) => a - b),
      seasons: [...new Set(accepted.map((record) => Number(record.season)))].sort((a, b) => a - b),
      sources,
      provenance: summarizeProvenance(accepted)
    },
    integrity: {
      ok: datasetCheck.integrity.ok && calendarConflicts.length === 0 && !datasetCheck.integrity.mixedSources,
      incomplete: datasetCheck.summary.incompleteCount,
      duplicateMatches: datasetCheck.integrity.duplicateMatches,
      teamConflicts: datasetCheck.integrity.teamConflicts,
      calendarConflicts,
      mixedSources: datasetCheck.integrity.mixedSources
    },
    checksum: accepted.length > 0 ? await computeDatasetChecksum(accepted) : null,
    noop: raw.length > 0 && accepted.length === 0 && rejected.length === 0,
    blockers,
    ok: blockers.length === 0
  };
}

/** Aplica la vista previa de forma idempotente: por fixtureId, no por posición. */
export function applyImport(preview, existingRecords = []) {
  if (!preview || preview.ok !== true) {
    const reason = preview?.blockers?.length ? preview.blockers.join(" ") : "La vista previa no está lista.";
    throw new Error(`Importación bloqueada: ${reason}`);
  }
  return mergeSeasonRecords(existingRecords, preview.accepted);
}

export function summarizeProvenance(records) {
  const list = Array.isArray(records) ? records : [];
  let real = 0;
  let synthetic = 0;
  let unverified = 0;
  let checksumMatched = 0;
  const files = new Set();

  for (const record of list) {
    if (record?.dataSource === "REAL") real += 1;
    else synthetic += 1;
    const verification = record?.provenance?.verification;
    if (verification === VERIFICATION_LEVELS.CHECKSUM_MATCHED) checksumMatched += 1;
    else if (verification === VERIFICATION_LEVELS.UNVERIFIED) unverified += 1;
    if (record?.provenance?.fileName) files.add(record.provenance.fileName);
  }

  return { total: list.length, real, synthetic, unverified, checksumMatched, files: [...files].sort() };
}

/** Manifiestos por liga y temporada para los registros indicados. */
export async function buildImportManifests(records, { now = new Date().toISOString() } = {}) {
  const groups = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    const key = `${record.leagueId}:${record.season}`;
    const list = groups.get(key) || [];
    list.push(record);
    groups.set(key, list);
  }

  const manifests = [];
  for (const [key, list] of groups) {
    const [leagueId, season] = key.split(":").map(Number);
    const check = validateHistoricalDataset(list);
    manifests.push(
      await buildManifest({
        leagueId,
        season,
        records: list,
        integrity: {
          ok: check.integrity.ok,
          incompleteCount: check.summary.incompleteCount,
          duplicateCount: check.summary.duplicateCount,
          duplicateMatches: check.integrity.duplicateMatches,
          teamConflicts: check.integrity.teamConflicts
        },
        now
      })
    );
  }
  return manifests.sort((a, b) => a.leagueId - b.leagueId || a.season - b.season);
}

/* ------------------------------------------------------------------ *
 * Estadísticas de partido (corners, tarjetas, tiros, faltas, jugadores)
 * ------------------------------------------------------------------ */

export const STATS_CSV_ALIASES = Object.freeze({
  fixtureId: ["fixtureid", "matchid", "partido", "id"],
  cornersHome: ["cornershome", "cornerslocal", "corners_local", "corners_l"],
  cornersAway: ["cornersaway", "cornersvisitante", "corners_visitante", "corners_v"],
  yellowHome: ["yellowhome", "amarillaslocal", "amarillas_local"],
  yellowAway: ["yellowaway", "amarillasvisitante", "amarillas_visitante"],
  redHome: ["redhome", "rojaslocal", "rojas_local"],
  redAway: ["redaway", "rojasvisitante", "rojas_visitante"],
  foulsHome: ["foulshome", "faltaslocal", "faltas_local"],
  foulsAway: ["foulsaway", "faltasvisitante", "faltas_visitante"],
  offsidesHome: ["offsideshome", "fueraslocal", "fueras_local"],
  offsidesAway: ["offsidesaway", "fuerasvisitante", "fueras_visitante"],
  shotsHome: ["shotshome", "tiroslocal", "tiros_local"],
  shotsAway: ["shotsaway", "tirosvisitante", "tiros_visitante"],
  sotHome: ["sothome", "tirosapuertalocal", "tiros_a_puerta_local"],
  sotAway: ["sotaway", "tirosapuertavisitante", "tiros_a_puerta_visitante"]
});

const STATS_COLUMN_TO_FIELD = Object.freeze({
  cornersHome: ["home", "corners"],
  cornersAway: ["away", "corners"],
  yellowHome: ["home", "yellowCards"],
  yellowAway: ["away", "yellowCards"],
  redHome: ["home", "redCards"],
  redAway: ["away", "redCards"],
  foulsHome: ["home", "fouls"],
  foulsAway: ["away", "fouls"],
  offsidesHome: ["home", "offsides"],
  offsidesAway: ["away", "offsides"],
  shotsHome: ["home", "shotsTotal"],
  shotsAway: ["away", "shotsTotal"],
  sotHome: ["home", "shotsOnTarget"],
  sotAway: ["away", "shotsOnTarget"]
});

function resolveStatsColumns(headers, headerMap = null) {
  const normalized = headers.map(normalizeHeader);
  const columns = {};
  if (headerMap && typeof headerMap === "object") {
    for (const key of Object.keys(STATS_CSV_ALIASES)) {
      const wanted = headerMap[key];
      if (!wanted) continue;
      const index = normalized.indexOf(normalizeHeader(wanted));
      if (index >= 0) columns[key] = index;
    }
    return columns;
  }
  for (const [key, aliases] of Object.entries(STATS_CSV_ALIASES)) {
    const index = normalized.findIndex((header) => aliases.includes(header));
    if (index >= 0) columns[key] = index;
  }
  return columns;
}

export function csvToStats(text, { delimiter = null, headerMap = null } = {}) {
  const clean = String(text ?? "").replace(/^\uFEFF/, "");
  const lines = clean.split("\n");
  const firstLine = lines.find((line) => line.trim() !== "") || "";
  const separator = delimiter || detectDelimiter(firstLine);
  const rows = parseDelimited(clean, separator);

  if (rows.length < 2) return { entries: [], errors: ["El CSV de estadísticas está vacío."] };

  const headers = rows[0].map((cell) => String(cell).trim());
  const columns = resolveStatsColumns(headers, headerMap);
  if (columns.fixtureId === undefined) {
    return { entries: [], errors: ["Falta la columna fixtureId."] };
  }
  if (Object.keys(columns).length < 2) {
    return { entries: [], errors: ["No se reconoció ninguna columna de estadísticas."] };
  }

  const entries = [];
  const errors = [];
  for (let index = 1; index < rows.length; index += 1) {
    const cells = rows[index];
    if (cells.length !== headers.length) {
      errors.push(`Fila ${index + 1}: ${cells.length} columnas, se esperaban ${headers.length}.`);
      continue;
    }
    const fixtureId = normalizeNumber(cells[columns.fixtureId]);
    if (!Number.isFinite(Number(fixtureId))) {
      errors.push(`Fila ${index + 1}: fixtureId inválido.`);
      continue;
    }
    const home = {};
    const away = {};
    for (const [column, [side, field]] of Object.entries(STATS_COLUMN_TO_FIELD)) {
      const columnIndex = columns[column];
      if (columnIndex === undefined) continue;
      const value = normalizeNumber(cells[columnIndex]);
      if (value === null || value === "") continue;
      if (side === "home") home[field] = value;
      else away[field] = value;
    }
    entries.push({ fixtureId, home, away });
  }

  return { entries, errors };
}

/** Normaliza un payload de estadísticas (canónico o `statistics` de API). */
export function normalizeStatsPayload(payload) {
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.stats)
      ? payload.stats
      : Array.isArray(payload?.records)
        ? payload.records
        : Array.isArray(payload?.response)
          ? payload.response
          : null;
  if (!list) throw new Error("Formato no reconocido: se espera una lista de estadísticas por fixtureId.");

  return list
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const fixtureId = normalizeNumber(entry.fixtureId ?? entry.fixture?.id ?? entry.matchId);
      if (!Number.isFinite(Number(fixtureId))) return null;

      if (Array.isArray(entry.statistics)) {
        const stats = normalizeMatchStats(entry.statistics, {
          homeTeamId: entry.homeTeamId,
          awayTeamId: entry.awayTeamId
        });
        return stats ? { fixtureId, stats } : null;
      }

      const stats = normalizeMatchStats(
        {
          home: entry.home,
          away: entry.away,
          halves: entry.halves
        },
        { homeTeamId: entry.homeTeamId, awayTeamId: entry.awayTeamId }
      );
      return stats ? { fixtureId, stats } : null;
    })
    .filter(Boolean);
}

function statsFingerprint(stats) {
  return JSON.stringify(stats ?? null);
}

/**
 * Vista previa de enriquecimiento: solo empareja por fixtureId y nunca inventa
 * partidos. Si el partido ya tiene estadísticas distintas, se reporta conflicto
 * y no se sobrescribe.
 */
export async function buildStatsPreview({
  content,
  format = IMPORT_FORMATS.AUTO,
  fileName = null,
  importedAt = new Date().toISOString(),
  existingRecords = [],
  csv = {}
} = {}) {
  const resolvedFormat = format === IMPORT_FORMATS.AUTO ? detectFormat(content) : format;
  let entries = [];
  const parseErrors = [];

  if (resolvedFormat === IMPORT_FORMATS.CSV) {
    const parsed = csvToStats(content, csv);
    entries = parsed.entries
      .map((entry) => {
        const stats = normalizeMatchStats({ home: entry.home, away: entry.away });
        return stats ? { fixtureId: entry.fixtureId, stats } : null;
      })
      .filter(Boolean);
    parseErrors.push(...parsed.errors);
  } else {
    const payload = parseJsonContent(content);
    entries = normalizeStatsPayload(payload);
  }

  const existingById = new Map();
  for (const record of Array.isArray(existingRecords) ? existingRecords : []) {
    existingById.set(String(record.fixtureId), record);
  }

  const applicable = [];
  const unmatched = [];
  const conflicts = [];
  const duplicates = [];
  const seen = new Set();

  for (const entry of entries) {
    const id = String(entry.fixtureId);
    if (seen.has(id)) {
      duplicates.push(entry.fixtureId);
      continue;
    }
    seen.add(id);

    const record = existingById.get(id);
    if (!record) {
      unmatched.push(entry.fixtureId);
      continue;
    }
    if (record.stats && statsFingerprint(record.stats) !== statsFingerprint(entry.stats)) {
      conflicts.push(entry.fixtureId);
      continue;
    }
    if (record.stats) {
      duplicates.push(entry.fixtureId);
      continue;
    }
    applicable.push(entry);
  }

  const enriched = applicable.map((entry) => ({
    ...existingById.get(String(entry.fixtureId)),
    stats: entry.stats
  }));
  const coverage = statsCoverage(enriched, ["corners"]);

  const blockers = [...parseErrors];
  if (entries.length === 0) blockers.push("No se reconoció ninguna entrada de estadísticas.");
  if (applicable.length === 0 && blockers.length === 0) {
    blockers.push("Ninguna estadística aplicable: revisa los fixtureId o los conflictos.");
  }

  return {
    format: resolvedFormat,
    fileName,
    importedAt,
    totalInput: entries.length,
    applicable,
    unmatched,
    conflicts,
    duplicates,
    coverage,
    blockers,
    ok: blockers.length === 0
  };
}

/** Aplica la vista previa sin mutar la lista original. */
export function applyStatsImport(preview, existingRecords = []) {
  if (!preview || preview.ok !== true) {
    const reason = preview?.blockers?.length ? preview.blockers.join(" ") : "La vista previa no está lista.";
    throw new Error(`Importación de estadísticas bloqueada: ${reason}`);
  }
  const byId = new Map(preview.applicable.map((entry) => [String(entry.fixtureId), entry.stats]));
  return (Array.isArray(existingRecords) ? existingRecords : []).map((record) => {
    const stats = byId.get(String(record.fixtureId));
    return stats ? { ...record, stats } : record;
  });
}
