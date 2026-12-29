/**
 * AXIOM FOOTBALL — Validador de datos históricos (Fase 4).
 *
 * Valida esquema, estado finalizado, consistencia de equipos/goles,
 * detecta duplicados por fixtureId y separa estrictamente datos reales,
 * sintéticos e incompletos.
 */

export const FINISHED_STATUSES = new Set(["FT", "AET", "PEN"]);

export const SUPPORTED_LEAGUES = new Set([2, 39, 140, 135, 78, 239, 61, 13, 11]);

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

  const status = String(record.status || "").toUpperCase();
  if (!FINISHED_STATUSES.has(status)) {
    errors.push("status no finalizado");
  }

  if (record.homeTeamId === undefined || record.homeTeamId === null || String(record.homeTeamId).trim() === "") {
    errors.push("homeTeamId faltante");
  }
  if (record.awayTeamId === undefined || record.awayTeamId === null || String(record.awayTeamId).trim() === "") {
    errors.push("awayTeamId faltante");
  }
  if (
    record.homeTeamId != null &&
    record.awayTeamId != null &&
    String(record.homeTeamId) === String(record.awayTeamId)
  ) {
    errors.push("homeTeamId y awayTeamId son iguales");
  }

  if (!Number.isInteger(record.homeGoals) || record.homeGoals < 0) {
    errors.push("homeGoals inválido");
  }
  if (!Number.isInteger(record.awayGoals) || record.awayGoals < 0) {
    errors.push("awayGoals inválido");
  }

  const fetchedMs = record.fetchedAt ? new Date(record.fetchedAt).getTime() : NaN;
  if (!Number.isFinite(fetchedMs)) {
    errors.push("fetchedAt inválido");
  }

  const dataSource = record.dataSource;
  if (dataSource !== "REAL" && dataSource !== "SYNTHETIC_TEST_FIXTURE") {
    errors.push("dataSource inválido (debe ser REAL o SYNTHETIC_TEST_FIXTURE)");
  }

  return { valid: errors.length === 0, errors };
}

export function validateHistoricalDataset(records) {
  const list = Array.isArray(records) ? records : [];
  const seenIds = new Set();

  const real = [];
  const synthetic = [];
  const incomplete = [];
  const duplicates = [];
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
    seenIds.add(idKey);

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
    coverage: Object.values(coverage)
  };
}
