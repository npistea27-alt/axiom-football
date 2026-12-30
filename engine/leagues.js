/**
 * AXIOM FOOTBALL — Nombres de competición.
 *
 * Módulo sin dependencias: la interfaz lo importa directamente para etiquetar
 * competiciones aunque el arranque completo del motor falle. La validación lo
 * reexporta para no duplicar el mapa.
 */

/** Nombres de las competiciones soportadas (mismos IDs que API-Football). */
export const LEAGUE_NAMES = Object.freeze({
  2: "Champions League",
  39: "Premier League",
  140: "LaLiga",
  135: "Serie A",
  78: "Bundesliga",
  239: "Liga colombiana",
  61: "Ligue 1",
  13: "Copa Libertadores",
  11: "Copa Sudamericana"
});

/** Etiqueta legible de una competición; nunca inventa un nombre. */
export function leagueLabel(leagueId) {
  const id = Number(leagueId);
  if (!Number.isInteger(id) || id <= 0) return "Sin competición";
  return LEAGUE_NAMES[id] ?? `Liga ${id}`;
}
