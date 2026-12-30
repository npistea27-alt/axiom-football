/**
 * Fixtures deterministas para el backtest.
 *
 * Genera una mini-liga con estadísticas completas para que el motor de
 * producción produzca mercados. Son datos de prueba: los tests que necesitan
 * recorrer la ruta `REAL` los etiquetan como tal de forma explícita.
 */

function addDays(day, offset) {
  const ms = new Date(`${day}T00:00:00.000Z`).getTime() + offset * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Emparejamientos de una jornada por rotación: garantiza que cada equipo juega
 * una vez por ronda y que la lista es estable entre ejecuciones.
 */
function roundPairs(teams, round) {
  const n = teams.length;
  const rotation = [teams[0], ...teams.slice(1).slice(round % (n - 1)).concat(teams.slice(1).slice(0, round % (n - 1)))];
  const pairs = [];
  for (let index = 0; index < n / 2; index += 1) {
    const home = rotation[index];
    const away = rotation[n - 1 - index];
    pairs.push(round % 2 === 0 ? [home, away] : [away, home]);
  }
  return pairs;
}

/**
 * @param {{
 *   teams?: number, rounds?: number, startDay?: string, daysBetween?: number,
 *   leagueId?: number, season?: number, withStats?: boolean
 * }} options
 */
export function makeLeagueSchedule({
  teams = 4,
  rounds = 14,
  startDay = "2024-01-06",
  daysBetween = 7,
  leagueId = 39,
  season = 2023,
  withStats = true
} = {}) {
  const teamIds = Array.from({ length: teams }, (_, index) => 100 + index);
  const records = [];
  let fixtureId = 1;
  for (let round = 0; round < rounds; round += 1) {
    const day = addDays(startDay, round * daysBetween);
    for (const [home, away] of roundPairs(teamIds, round)) {
      const homeGoals = (home + round) % 4;
      const awayGoals = (away + round * 2) % 3;
      const record = {
        fixtureId: fixtureId,
        leagueId,
        season,
        date: `${day}T12:00:00.000Z`,
        status: "FT",
        homeTeamId: home,
        homeTeamName: `Equipo ${home}`,
        awayTeamId: away,
        awayTeamName: `Equipo ${away}`,
        homeGoals,
        awayGoals,
        homeGoalsHT: Math.max(0, homeGoals - 1),
        awayGoalsHT: Math.max(0, awayGoals - 1),
        dataSource: "REAL",
        fetchedAt: "2025-01-01T00:00:00.000Z"
      };
      if (withStats) {
        record.stats = {
          home: {
            shotsTotal: 6 + ((home + round) % 10),
            shotsOnTarget: 2 + ((home + round) % 5),
            corners: 2 + ((home + round) % 8),
            fouls: 8 + ((home + round) % 10),
            yellowCards: (home + round) % 4,
            redCards: 0,
            offsides: null
          },
          away: {
            shotsTotal: 5 + ((away + round) % 10),
            shotsOnTarget: 1 + ((away + round) % 5),
            corners: 1 + ((away + round * 2) % 8),
            fouls: 7 + ((away + round * 2) % 10),
            yellowCards: (away + round) % 3,
            redCards: 0,
            offsides: null
          },
          halves: null
        };
      }
      records.push(record);
      fixtureId += 1;
    }
  }
  return records;
}

export function makeTestConfig(overrides = {}) {
  return {
    version: "test",
    evaluation: { from: "2024-03-01", to: "2024-04-30", blockDays: 30 },
    scope: { season: "all" },
    cardSettlement: "STANDARD",
    formSize: 5,
    baselines: { minObservations: 3 },
    bootstrap: { iterations: 50, seed: 7, confidence: 0.95 },
    criteria: { minObservations: 10 },
    ...overrides
  };
}
