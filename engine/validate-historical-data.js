/**
 * AXIOM FOOTBALL — Validador de datos históricos (Fase 4).
 *
 * Valida esquema, estado finalizado, consistencia de equipos/goles,
 * detecta duplicados por fixtureId y separa estrictamente datos reales,
 * sintéticos e incompletos.
 */

export const FINISHED_STATUSES = new Set(["FT", "AET", "PEN"]);

export const SUPPORTED_LEAGUES = new Set([2, 39, 140, 135, 78, 239, 61, 13, 11]);

export { LEAGUE_NAMES, leagueLabel } from "./leagues.js";

/** Tope de cordura: un partido con más goles que esto es un dato corrupto. */
export const MAX_GOALS = 15;

/** Tolerancia entre el kickoff y la ingesta (husos horarios y reprogramaciones). */
const FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/**
 * Ventana en la que puede caer un partido de una temporada: del 1 de julio del
 * año anterior al 31 de julio del año siguiente. Cubre ligas europeas
 * (agosto-mayo) y de año natural (enero-diciembre).
 */
export function seasonWindow(season) {
  return {
    startMs: Date.UTC(season - 1, 6, 1),
    endMs: Date.UTC(season + 1, 6, 31, 23, 59, 59, 999)
  };
}

/**
 * Un ID de equipo válido es un entero positivo. Se aceptan IDs numéricos en
 * texto («123»), pero nunca nombres: un nombre en el campo del ID rompe la
 * consulta por equipo y hacía que el análisis no encontrara a nadie.
 */
export function isTeamId(value) {
  if (value === null || value === undefined) return false;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return false;
  return Number(text) > 0;
}

export function validateHistoricalMatch(record) {
  const errors = [];
  if (!record || typeof record !== "object") {
    return { valid: false, errors: ["Registro nulo o no es objeto"] };
  }

  if (record.fixtureId === undefined || record.fixtureId === null || String(record.fixtureId).trim() === "") {
    errors.push("fixtureId faltante");
  }

  const leagueId = Number(record.leagueId);
  if (!Number.isInteger(leagueId) || !SUPPORTED_LEAGUES.has(leagueId)) {
    errors.push("leagueId inválido o no soportado");
  }

  const season = Number(record.season);
  if (!Number.isInteger(season) || season < 2000 || season > 2100) {
    errors.push("season inválida");
  }

  const dateMs = record.date ? new Date(record.date).getTime() : NaN;
  if (!Number.isFinite(dateMs)) {
    errors.push("date inválida");
  }

  if (Number.isInteger(season) && Number.isFinite(dateMs)) {
    const window = seasonWindow(season);
    if (dateMs < window.startMs || dateMs > window.endMs) {
      errors.push("date fuera de la ventana de la temporada");
    }
  }

  const status = String(record.status || "").toUpperCase();
  if (!FINISHED_STATUSES.has(status)) {
    errors.push("status no finalizado");
  }

  if (record.homeTeamId === undefined || record.homeTeamId === null || String(record.homeTeamId).trim() === "") {
    errors.push("homeTeamId faltante");
  } else if (!isTeamId(record.homeTeamId)) {
    errors.push(`homeTeamId no es un ID de equipo numérico («${String(record.homeTeamId).slice(0, 40)}»)`);
  }
  if (record.awayTeamId === undefined || record.awayTeamId === null || String(record.awayTeamId).trim() === "") {
    errors.push("awayTeamId faltante");
  } else if (!isTeamId(record.awayTeamId)) {
    errors.push(`awayTeamId no es un ID de equipo numérico («${String(record.awayTeamId).slice(0, 40)}»)`);
  }
  if (
    record.homeTeamId != null &&
    record.awayTeamId != null &&
    String(record.homeTeamId) === String(record.awayTeamId)
  ) {
    errors.push("homeTeamId y awayTeamId son iguales");
  }

  if (!Number.isInteger(record.homeGoals) || record.homeGoals < 0 || record.homeGoals > MAX_GOALS) {
    errors.push("homeGoals inválido");
  }
  if (!Number.isInteger(record.awayGoals) || record.awayGoals < 0 || record.awayGoals > MAX_GOALS) {
    errors.push("awayGoals inválido");
  }

  const fetchedMs = record.fetchedAt ? new Date(record.fetchedAt).getTime() : NaN;
  if (!Number.isFinite(fetchedMs)) {
    errors.push("fetchedAt inválido");
  }

  if (Number.isFinite(fetchedMs) && Number.isFinite(dateMs) && dateMs > fetchedMs + FUTURE_TOLERANCE_MS) {
    errors.push("date futura respecto a la ingesta");
  }

  const dataSource = record.dataSource;
  if (dataSource !== "REAL" && dataSource !== "SYNTHETIC_TEST_FIXTURE") {
    errors.push("dataSource inválido (debe ser REAL o SYNTHETIC_TEST_FIXTURE)");
  }

  return { valid: errors.length === 0, errors };
}

function matchKey(record) {
  const day = new Date(record.date).toISOString().slice(0, 10);
  return `${record.leagueId}:${record.season}:${record.homeTeamId}:${record.awayTeamId}:${day}`;
}

function teamDayKey(record, teamId) {
  const day = new Date(record.date).toISOString().slice(0, 10);
  return `${record.leagueId}:${teamId}:${day}`;
}

export function validateHistoricalDataset(records) {
  const list = Array.isArray(records) ? records : [];
  const seenIds = new Set();
  const seenMatches = new Map();
  const teamDays = new Map();
  const teamNames = new Map();

  const real = [];
  const synthetic = [];
  const incomplete = [];
  const duplicates = [];
  const duplicateMatches = [];
  const teamConflicts = [];
  const coverage = {};

  for (const item of list) {
    const check = validateHistoricalMatch(item);
    if (!check.valid) {
      incomplete.push({ record: item, errors: check.errors });
      continue;
    }

    const idKey = String(item.fixtureId);
    if (seenIds.has(idKey)) {
      duplicates.push({ fixtureId: item.fixtureId, record: item });
      continue;
    }

    const key = matchKey(item);
    if (seenMatches.has(key)) {
      duplicateMatches.push({ key, fixtureId: item.fixtureId, firstFixtureId: seenMatches.get(key), record: item });
      continue;
    }

    const identityErrors = [];
    for (const [teamId, name] of [
      [item.homeTeamId, item.homeTeamName],
      [item.awayTeamId, item.awayTeamName]
    ]) {
      if (teamId == null || !name) continue;
      const teamKey = `${item.leagueId}:${teamId}`;
      const known = teamNames.get(teamKey);
      if (known && known !== name) {
        teamConflicts.push({ teamId, leagueId: item.leagueId, names: [known, name], fixtureId: item.fixtureId });
        identityErrors.push(`nombre inconsistente para el equipo ${teamId}`);
      } else {
        teamNames.set(teamKey, name);
      }
    }

    for (const teamId of [item.homeTeamId, item.awayTeamId]) {
      const key = teamDayKey(item, teamId);
      const previous = teamDays.get(key);
      if (previous) {
        teamConflicts.push({ teamId, fixtureId: item.fixtureId, firstFixtureId: previous, reason: "dos partidos el mismo día" });
        identityErrors.push(`el equipo ${teamId} juega dos veces el mismo día`);
      } else {
        teamDays.set(key, item.fixtureId);
      }
    }

    if (identityErrors.length > 0) {
      incomplete.push({ record: item, errors: identityErrors });
      continue;
    }

    seenIds.add(idKey);
    seenMatches.set(key, item.fixtureId);

    if (item.dataSource === "REAL") {
      real.push(item);
    } else {
      synthetic.push(item);
    }

    const covKey = `${item.leagueId}:${item.season}`;
    if (!coverage[covKey]) {
      coverage[covKey] = { leagueId: item.leagueId, season: item.season, real: 0, synthetic: 0 };
    }
    if (item.dataSource === "REAL") coverage[covKey].real += 1;
    else coverage[covKey].synthetic += 1;
  }

  return {
    summary: {
      totalInput: list.length,
      realCount: real.length,
      syntheticCount: synthetic.length,
      incompleteCount: incomplete.length,
      duplicateCount: duplicates.length
    },
    real,
    synthetic,
    incomplete,
    duplicates,
    coverage: Object.values(coverage),
    integrity: {
      duplicateMatches,
      teamConflicts,
      mixedSources: real.length > 0 && synthetic.length > 0,
      ok: incomplete.length === 0 && duplicates.length === 0 && duplicateMatches.length === 0
    }
  };
}
