/**
 * Puente entre un partido (del Worker o de los históricos locales) y el
 * formulario de informe. Sin DOM: se prueba en Node.
 */

import { DEFAULT_TIME_ZONE, isValidTimeZone } from "./time-zone.js";

const SOURCE_REAL = "REAL";

function sourceOf(record) {
  return String(record?.dataSource ?? record?.source ?? "").toUpperCase();
}

function instantOf(record) {
  const raw = record?.kickoff ?? record?.date ?? record?.fixtureDate;
  const ms = new Date(raw ?? NaN).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Fecha y hora de un instante en una zona, con el formato de los inputs
 * `date` y `time`. Devuelve `null` si el instante o la zona no son válidos.
 */
export function kickoffPartsInZone(iso, timeZone = DEFAULT_TIME_ZONE) {
  const ms = new Date(iso ?? NaN).getTime();
  if (!Number.isFinite(ms) || !isValidTimeZone(timeZone)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(new Date(ms));
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
  const date = `${pick("year")}-${pick("month")}-${pick("day")}`;
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  const time = `${hour}:${pick("minute")}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  return { date, time };
}

/**
 * Un candidato por liga y temporada: el partido real más reciente. Sirve para
 * ofrecer «Analizar partido» cuando no hay calendario conectado, sin inventar
 * emparejamientos ni fechas de calendario.
 */
export function localFixtureCandidates(records, { limit = 6 } = {}) {
  const latest = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (sourceOf(record) !== SOURCE_REAL) continue;
    const homeTeamId = record?.homeTeamId;
    const awayTeamId = record?.awayTeamId;
    const instant = instantOf(record);
    if (homeTeamId == null || awayTeamId == null || instant === null) continue;
    const leagueId = record?.leagueId == null ? null : Number(record.leagueId);
    const season = record?.season == null ? null : Number(record.season);
    const key = `${leagueId}:${season}`;
    const current = latest.get(key);
    if (current && current.instant >= instant) continue;
    latest.set(key, {
      instant,
      fixture: {
        id: `local-${record.fixtureId ?? `${key}-${instant}`}`,
        origin: "LOCAL",
        leagueId,
        season,
        league: "",
        status: "FT",
        date: new Date(instant).toISOString(),
        historyDate: new Date(instant).toISOString(),
        kickoffPrecision: record?.kickoffPrecision === "time" ? "time" : "date",
        goals: {
          home: Number.isFinite(record?.homeGoals) ? record.homeGoals : null,
          away: Number.isFinite(record?.awayGoals) ? record.awayGoals : null
        },
        home: { id: Number(homeTeamId), name: record?.homeTeamName || `Equipo ${homeTeamId}` },
        away: { id: Number(awayTeamId), name: record?.awayTeamName || `Equipo ${awayTeamId}` }
      }
    });
  }
  return [...latest.values()]
    .sort((a, b) => b.instant - a.instant)
    .slice(0, limit)
    .map((entry) => entry.fixture);
}

/**
 * Qué falta para poder generar un informe. Devuelve mensajes en castellano
 * ordenados por campo, para que la interfaz diga exactamente qué información
 * falta en vez de fallar en silencio.
 */
export function reportRequestProblems({ datasetSize = 0, home = {}, away = {}, kickoff = null } = {}) {
  // Sin históricos no tiene sentido culpar a los equipos: son tres avisos por
  // una sola causa. Se devuelve un único problema con la ruta de importación.
  if (!datasetSize) {
    return [
      {
        field: "dataset",
        message:
          "No hay históricos guardados: importa partidos en Historial → «Importación manual de históricos» " +
          "(o pulsa «Cargar paquetes incluidos» si están junto a la aplicación) y vuelve a analizar."
      }
    ];
  }

  const problems = [];
  const teamProblem = (field, label, resolution) => {
    const reason = resolution?.reason;
    const candidates = resolution?.candidates || [];
    if (reason === "ambiguous") {
      const options = candidates.map((candidate) => `${candidate.name} (ID ${candidate.id})`).join(", ");
      problems.push({
        field,
        message: `El ${label} coincide con varios equipos: ${options}. Escribe el ID numérico para desambiguar.`
      });
      return;
    }
    if (reason === "empty" || reason == null) {
      problems.push({ field, message: `Falta el ${label}: escribe el equipo que quieres analizar.` });
      return;
    }
    if (reason === "unknown-id") {
      problems.push({
        field,
        message: `El ID ${resolution.id} del ${label} no aparece en tus históricos: revisa el número o importa sus partidos.`
      });
      return;
    }
    if (reason === "engine-missing") {
      problems.push({
        field,
        message: `El motor de análisis no está cargado: recarga la página para buscar el ${label} por nombre.`
      });
      return;
    }
    if (reason === "not-found" || resolution?.id == null) {
      const suggestions = (resolution?.suggestions || []).map((candidate) => candidate.name);
      problems.push({
        field,
        message: suggestions.length
          ? `No se encontró el ${label} en los históricos. ¿Quisiste decir: ${suggestions.join(", ")}?`
          : `No se encontró el ${label} en los históricos (usa un nombre de la lista o su ID).`
      });
    }
  };
  teamProblem("home", "equipo local", home);
  teamProblem("away", "equipo visitante", away);
  if (!problems.length && home.id != null && away.id != null && Number(home.id) === Number(away.id)) {
    problems.push({ field: "away", message: "Elige dos equipos distintos." });
  }
  if (!kickoff) {
    problems.push({
      field: "kickoff",
      message: "Revisa fecha, hora y zona horaria: no se pudo calcular el kickoff."
    });
  }
  return problems;
}

export function summarizeReportProblems(problems) {
  return (problems || []).map((problem) => problem.message).join(" ");
}
