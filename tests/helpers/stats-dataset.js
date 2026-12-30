/**
 * Generador determinista de datasets con estadísticas para pruebas.
 * No representa datos reales: solo permite ejercitar los modelos.
 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gammaSample(random, shape) {
  if (shape < 1) {
    return gammaSample(random, shape + 1) * Math.pow(random(), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x;
    let v;
    do {
      x = (random() * 2 - 1) * 3;
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = random();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

/** Muestra binomial negativa con media `mean` y dispersión `r`. */
export function negativeBinomialSample(random, mean, dispersion) {
  const lambda = gammaSample(random, dispersion) * (mean / dispersion);
  let k = 0;
  const limit = Math.exp(-lambda);
  let p = 1;
  do {
    k += 1;
    p *= random();
  } while (p > limit && k < 100);
  return k - 1;
}

export function poissonSample(random, mean) {
  let k = 0;
  const limit = Math.exp(-mean);
  let p = 1;
  do {
    k += 1;
    p *= random();
  } while (p > limit && k < 100);
  return k - 1;
}

/**
 * Construye partidos con estadísticas realistas en su forma, sintéticas en su
 * origen. `dataSource` es explícito para que el motor nunca las confunda.
 */
export function buildStatsDataset({
  matches = 40,
  seed = 11,
  dataSource = "REAL",
  teams = 8,
  startDate = "2024-03-02T18:00:00.000Z",
  withHalves = true,
  withPlayers = true,
  homeCorners = 5.6,
  awayCorners = 4.4,
  dispersion = 6
} = {}) {
  const random = mulberry32(seed);
  // Flujo aparte para el marcador al descanso: así los valores de siempre no
  // cambian cuando se añade este dato.
  const halftimeRandom = mulberry32(seed ^ 0x9e3779b9);
  const records = [];
  const baseMs = new Date(startDate).getTime();

  for (let index = 0; index < matches; index += 1) {
    const homeTeamId = (index % teams) + 1;
    const awayTeamId = ((index + Math.floor(teams / 2)) % teams) + 1;
    const date = new Date(baseMs + index * 7 * 86400000).toISOString();
    const homeCornersValue = negativeBinomialSample(random, homeCorners, dispersion);
    const awayCornersValue = negativeBinomialSample(random, awayCorners, dispersion);
    const homeYellow = poissonSample(random, 1.9);
    const awayYellow = poissonSample(random, 2.2);
    const homeRed = random() < 0.06 ? 1 : 0;
    const awayRed = random() < 0.05 ? 1 : 0;
    const homeShots = poissonSample(random, 12.5);
    const awayShots = poissonSample(random, 10.5);

    const stats = {
      home: {
        corners: homeCornersValue,
        yellowCards: homeYellow,
        redCards: homeRed,
        fouls: poissonSample(random, 11.5),
        offsides: poissonSample(random, 2.1),
        shotsTotal: homeShots,
        shotsOnTarget: Math.min(homeShots, poissonSample(random, 4.2)),
        possession: 50,
        saves: poissonSample(random, 3),
        passes: 480
      },
      away: {
        corners: awayCornersValue,
        yellowCards: awayYellow,
        redCards: awayRed,
        fouls: poissonSample(random, 12.5),
        offsides: poissonSample(random, 2.3),
        shotsTotal: awayShots,
        shotsOnTarget: Math.min(awayShots, poissonSample(random, 3.6)),
        possession: 50,
        saves: poissonSample(random, 3),
        passes: 440
      },
      halves: null
    };

    if (withHalves) {
      const firstHomeCorners = Math.round(homeCornersValue * 0.45);
      const firstAwayCorners = Math.round(awayCornersValue * 0.45);
      stats.halves = {
        first: {
          home: { corners: firstHomeCorners, yellowCards: Math.round(homeYellow * 0.4), redCards: 0 },
          away: { corners: firstAwayCorners, yellowCards: Math.round(awayYellow * 0.4), redCards: 0 }
        },
        second: {
          home: { corners: homeCornersValue - firstHomeCorners, yellowCards: homeYellow - Math.round(homeYellow * 0.4), redCards: homeRed },
          away: { corners: awayCornersValue - firstAwayCorners, yellowCards: awayYellow - Math.round(awayYellow * 0.4), redCards: awayRed }
        }
      };
    }

    const players = [];
    if (withPlayers) {
      for (let slot = 0; slot < 4; slot += 1) {
        const isHome = slot < 2;
        const teamId = isHome ? homeTeamId : awayTeamId;
        players.push({
          playerId: 1000 + slot,
          teamId,
          name: `Jugador ${slot + 1}`,
          minutes: 90,
          shotsTotal: poissonSample(random, 1.6),
          shotsOnTarget: poissonSample(random, 0.6),
          goals: 0,
          assists: 0,
          yellowCards: random() < 0.18 ? 1 : 0,
          redCards: 0,
          foulsCommitted: poissonSample(random, 1.4),
          foulsDrawn: poissonSample(random, 1.1),
          offsides: poissonSample(random, 0.4)
        });
      }
    }

    const homeGoalsValue = poissonSample(random, 1.5);
    const awayGoalsValue = poissonSample(random, 1.1);
    const homeGoalsHT = Math.min(homeGoalsValue, poissonSample(halftimeRandom, 0.6));
    const awayGoalsHT = Math.min(awayGoalsValue, poissonSample(halftimeRandom, 0.45));

    records.push({
      fixtureId: 5000 + index,
      leagueId: 39,
      season: 2024,
      date,
      homeTeamId,
      awayTeamId,
      homeTeamName: `Equipo ${homeTeamId}`,
      awayTeamName: `Equipo ${awayTeamId}`,
      homeGoals: homeGoalsValue,
      awayGoals: awayGoalsValue,
      homeGoalsHT,
      awayGoalsHT,
      status: "FT",
      dataSource,
      fetchedAt: date,
      stats,
      players
    });
  }

  return records;
}
