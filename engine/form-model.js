/**
 * AXIOM FOOTBALL — Modelo de Forma y Rendimiento.
 *
 * Analiza últimos 5 y 10 partidos, splits local/visitante,
 * porterías a cero, BTTS, Over 2.5, rachas, regularidad y
 * rendimiento frente a rivales fuertes/débiles.
 */

function summarizeWindow(matches) {
  const n = matches.length;
  if (n === 0) {
    return {
      count: 0,
      pointsPerGame: 0,
      goalsForAvg: 0,
      goalsAgainstAvg: 0,
      cleanSheetRate: 0,
      bttsRate: 0,
      over25Rate: 0,
      streak: "",
      regularityStdDev: null
    };
  }

  let pts = 0, gf = 0, ga = 0, cs = 0, btts = 0, o25 = 0;
  const ptsList = [];
  const letters = [];

  for (const m of matches) {
    gf += m.goalsFor;
    ga += m.goalsAgainst;
    if (m.goalsAgainst === 0) cs += 1;
    if (m.goalsFor >= 1 && m.goalsAgainst >= 1) btts += 1;
    if (m.goalsFor + m.goalsAgainst >= 3) o25 += 1;

    if (m.goalsFor > m.goalsAgainst) {
      pts += 3;
      ptsList.push(3);
      letters.push("W");
    } else if (m.goalsFor === m.goalsAgainst) {
      pts += 1;
      ptsList.push(1);
      letters.push("D");
    } else {
      ptsList.push(0);
      letters.push("L");
    }
  }

  const meanPts = pts / n;
  const variance = ptsList.reduce((acc, p) => acc + Math.pow(p - meanPts, 2), 0) / n;

  return {
    count: n,
    pointsPerGame: Number(meanPts.toFixed(3)),
    goalsForAvg: Number((gf / n).toFixed(3)),
    goalsAgainstAvg: Number((ga / n).toFixed(3)),
    cleanSheetRate: Number((cs / n).toFixed(3)),
    bttsRate: Number((btts / n).toFixed(3)),
    over25Rate: Number((o25 / n).toFixed(3)),
    streak: letters.join(""),
    regularityStdDev: Number(Math.sqrt(variance).toFixed(3))
  };
}

export function analyzeTeamForm(matches) {
  const valid = (Array.isArray(matches) ? matches : [])
    .filter((m) => m && Number.isFinite(m.goalsFor) && Number.isFinite(m.goalsAgainst))
    .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());

  const last5 = valid.slice(0, 5);
  const last10 = valid.slice(0, 10);
  const homeOnly = valid.filter((m) => m.isHome === true);
  const awayOnly = valid.filter((m) => m.isHome === false);
  const vsStrong = valid.filter((m) => Number.isFinite(m.opponentStrength) && m.opponentStrength >= 1.1);
  const vsWeak = valid.filter((m) => Number.isFinite(m.opponentStrength) && m.opponentStrength <= 0.9);

  return {
    totalMatches: valid.length,
    last5: summarizeWindow(last5),
    last10: summarizeWindow(last10),
    homeSplit: summarizeWindow(homeOnly),
    awaySplit: summarizeWindow(awayOnly),
    vsStrongOpponents: summarizeWindow(vsStrong),
    vsWeakOpponents: summarizeWindow(vsWeak)
  };
}
