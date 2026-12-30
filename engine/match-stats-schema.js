/**
 * AXIOM FOOTBALL — Esquema canónico de estadísticas de partido.
 *
 * Los históricos pueden traer estadísticas de equipo (corners, tarjetas,
 * tiros, faltas, fueras de juego) y, opcionalmente, de jugador. Este módulo
 * normaliza y valida esas variables SIN inventar valores: un dato ausente
 * queda en `null` y el mercado correspondiente se marca como insuficiente.
 */

export const STAT_FIELDS = Object.freeze({
  corners: { min: 0, max: 40, integer: true },
  yellowCards: { min: 0, max: 15, integer: true },
  redCards: { min: 0, max: 5, integer: true },
  fouls: { min: 0, max: 60, integer: true },
  offsides: { min: 0, max: 20, integer: true },
  shotsTotal: { min: 0, max: 60, integer: true },
  shotsOnTarget: { min: 0, max: 40, integer: true },
  possession: { min: 0, max: 100, integer: false },
  saves: { min: 0, max: 30, integer: true },
  passes: { min: 0, max: 1200, integer: true }
});

export const PLAYER_STAT_FIELDS = Object.freeze({
  minutes: { min: 0, max: 130, integer: true },
  shotsTotal: { min: 0, max: 20, integer: true },
  shotsOnTarget: { min: 0, max: 15, integer: true },
  goals: { min: 0, max: 10, integer: true },
  assists: { min: 0, max: 10, integer: true },
  yellowCards: { min: 0, max: 2, integer: true },
  redCards: { min: 0, max: 1, integer: true },
  foulsCommitted: { min: 0, max: 15, integer: true },
  foulsDrawn: { min: 0, max: 15, integer: true },
  offsides: { min: 0, max: 10, integer: true }
});

/** Nombres de estadística de API-Football (`fixtures/statistics`) → campo canónico. */
export const API_STAT_TYPES = Object.freeze({
  "corner kicks": "corners",
  "yellow cards": "yellowCards",
  "red cards": "redCards",
  fouls: "fouls",
  offsides: "offsides",
  "total shots": "shotsTotal",
  "shots on goal": "shotsOnTarget",
  "shots off goal": null,
  "blocked shots": null,
  "shots insidebox": null,
  "shots outsidebox": null,
  "ball possession": "possession",
  "goalkeeper saves": "saves",
  "total passes": "passes",
  "passes accurate": null,
  "passes %": null
});

function coerceNumber(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value).trim().replace("%", "").replace(",", ".");
  if (text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function clampField(field, value, spec) {
  const number = coerceNumber(value);
  if (number === null) return null;
  if (spec.integer && !Number.isInteger(number)) return null;
  if (number < spec.min || number > spec.max) return null;
  return number;
}

/** Normaliza un bloque de estadísticas de un equipo. Campos desconocidos se ignoran. */
export function normalizeTeamStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = {};
  let present = 0;
  for (const [field, spec] of Object.entries(STAT_FIELDS)) {
    const value = clampField(field, raw[field], spec);
    out[field] = value;
    if (value !== null) present += 1;
  }
  return present === 0 ? null : out;
}

/** Convierte el array `statistics` de API-Football a un bloque canónico. */
export function normalizeApiStatistics(statistics) {
  if (!Array.isArray(statistics)) return null;
  const raw = {};
  for (const item of statistics) {
    const key = String(item?.type ?? "").trim().toLowerCase();
    const field = API_STAT_TYPES[key];
    if (field) raw[field] = item?.value;
  }
  return normalizeTeamStats(raw);
}

/**
 * Acepta:
 *   - `{ home, away, halves }` canónico.
 *   - `[{ team: { id }, statistics: [...] }, ...]` de API-Football con `homeTeamId`.
 */
export function normalizeMatchStats(input, { homeTeamId = null, awayTeamId = null } = {}) {
  if (!input || typeof input !== "object") return null;

  if (Array.isArray(input)) {
    const home = input.find((entry) => String(entry?.team?.id) === String(homeTeamId));
    const away = input.find((entry) => String(entry?.team?.id) === String(awayTeamId));
    if (!home && !away) return null;
    const normalized = {
      home: normalizeApiStatistics(home?.statistics),
      away: normalizeApiStatistics(away?.statistics),
      halves: null
    };
    return normalized.home || normalized.away ? normalized : null;
  }

  const halves = input.halves && typeof input.halves === "object"
    ? {
        first: {
          home: normalizeTeamStats(input.halves.first?.home),
          away: normalizeTeamStats(input.halves.first?.away)
        },
        second: {
          home: normalizeTeamStats(input.halves.second?.home),
          away: normalizeTeamStats(input.halves.second?.away)
        }
      }
    : null;

  const normalized = {
    home: normalizeTeamStats(input.home),
    away: normalizeTeamStats(input.away),
    halves: halves && (halves.first.home || halves.first.away || halves.second.home || halves.second.away) ? halves : null
  };

  return normalized.home || normalized.away ? normalized : null;
}

export function validateTeamStats(stats) {
  const errors = [];
  if (!stats || typeof stats !== "object") return { valid: false, errors: ["Estadísticas ausentes."] };

  for (const [field, spec] of Object.entries(STAT_FIELDS)) {
    const value = stats[field];
    if (value === null || value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push(`${field} no numérico.`);
      continue;
    }
    if (spec.integer && !Number.isInteger(value)) errors.push(`${field} no entero.`);
    if (value < spec.min || value > spec.max) errors.push(`${field} fuera de rango.`);
  }

  if (
    Number.isFinite(stats.shotsOnTarget) &&
    Number.isFinite(stats.shotsTotal) &&
    stats.shotsOnTarget > stats.shotsTotal
  ) {
    errors.push("shotsOnTarget mayor que shotsTotal.");
  }

  return { valid: errors.length === 0, errors };
}

/** Normaliza un bloque de estadísticas de jugador. */
export function normalizePlayerStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const playerId = raw.playerId ?? raw.player?.id ?? null;
  const teamId = raw.teamId ?? raw.team?.id ?? null;
  if (playerId === null || teamId === null) return null;

  const out = {
    playerId,
    teamId,
    name: raw.name ?? raw.player?.name ?? "",
    minutes: 0,
    shotsTotal: 0,
    shotsOnTarget: 0,
    goals: 0,
    assists: 0,
    yellowCards: 0,
    redCards: 0,
    foulsCommitted: 0,
    foulsDrawn: 0,
    offsides: 0
  };

  for (const [field, spec] of Object.entries(PLAYER_STAT_FIELDS)) {
    const value = clampField(field, raw[field], spec);
    out[field] = value === null ? 0 : value;
  }

  return out;
}

/** Cobertura de un campo por familia: cuántos partidos traen el dato. */
export function statsCoverage(records, fields) {
  const list = Array.isArray(records) ? records : [];
  const required = Array.isArray(fields) ? fields : [fields];
  let withStats = 0;
  let complete = 0;

  for (const record of list) {
    const home = record?.stats?.home;
    const away = record?.stats?.away;
    if (!home && !away) continue;
    withStats += 1;
    const hasAll = required.every(
      (field) =>
        home?.[field] !== null &&
        home?.[field] !== undefined &&
        away?.[field] !== null &&
        away?.[field] !== undefined
    );
    if (hasAll) complete += 1;
  }

  return { matches: list.length, withStats, complete };
}
