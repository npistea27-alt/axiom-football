/**
 * AXIOM FOOTBALL — Sistema de Análisis de Partidos.
 *
 * Genera un informe estadístico completo combinando Dixon-Coles,
 * modelo de forma y evaluación de valor (si hay cuotas verificables).
 */

import { predictMatchDixonColes } from "./dixon-coles.js";
import { analyzeTeamForm } from "./form-model.js";
import { computeBookmakerOverround, evaluateMarketValue } from "./value-engine.js";
import { officialModelStatus } from "./model-validation.js";

export function analyzeMatch({
  fixtureId = null,
  leagueId = null,
  league = "",
  homeTeamId = null,
  awayTeamId = null,
  homeTeam = "Local",
  awayTeam = "Visitante",
  homeMatches = [],
  awayMatches = [],
  leagueAvgGoalsPerTeam = 1.35,
  referenceDate = new Date().toISOString(),
  odds1X2 = null,
  protocolRunChecksum = null
}) {
  const prediction = predictMatchDixonColes({
    homeMatches,
    awayMatches,
    leagueAvgGoalsPerTeam,
    referenceDate
  });

  const homeForm = analyzeTeamForm(homeMatches);
  const awayForm = analyzeTeamForm(awayMatches);

  if (prediction.status !== "OK") {
    return {
      fixtureId,
      leagueId,
      league,
      homeTeamId,
      awayTeamId,
      homeTeam,
      awayTeam,
      referenceDate,
      match: `${homeTeam} vs ${awayTeam}`,
      status: "SIN_APUESTA",
      abstained: true,
      prediction,
      form: { home: homeForm, away: awayForm },
      value: null,
      conclusion: `Abstención estadística: ${prediction.reason}`
    };
  }

  const p = prediction.probabilities;
  const overround = odds1X2
    ? computeBookmakerOverround([odds1X2.home, odds1X2.draw, odds1X2.away])
    : null;

  // El valor solo se aprueba si la huella de la ejecución está aprobada a mano;
  // un llamante no puede declarar el modelo validado por su cuenta.
  const isModelValidated = officialModelStatus(protocolRunChecksum).isModelValidated;

  const value = {
    overround,
    home: evaluateMarketValue({
      modelProbability: p.homeWin,
      decimalOdds: odds1X2?.home,
      sampleQuality: prediction.quality.sampleQuality,
      uncertainty: prediction.quality.uncertainty,
      isValidated: isModelValidated
    }),
    draw: evaluateMarketValue({
      modelProbability: p.draw,
      decimalOdds: odds1X2?.draw,
      sampleQuality: prediction.quality.sampleQuality,
      uncertainty: prediction.quality.uncertainty,
      isValidated: isModelValidated
    }),
    away: evaluateMarketValue({
      modelProbability: p.awayWin,
      decimalOdds: odds1X2?.away,
      sampleQuality: prediction.quality.sampleQuality,
      uncertainty: prediction.quality.uncertainty,
      isValidated: isModelValidated
    })
  };

  const conclusion =
    `${homeTeam} (ataque ${prediction.teamModel.home.attack}, defensa ${prediction.teamModel.home.defense}) ` +
    `vs ${awayTeam} (ataque ${prediction.teamModel.away.attack}, defensa ${prediction.teamModel.away.defense}). ` +
    `xG esperados: ${prediction.expectedGoals.home} - ${prediction.expectedGoals.away}. ` +
    `1X2: ${(p.homeWin * 100).toFixed(1)}% / ${(p.draw * 100).toFixed(1)}% / ${(p.awayWin * 100).toFixed(1)}%. ` +
    `Calidad de muestra: ${prediction.quality.sampleQuality} (n=${prediction.sampleSize.home}/${prediction.sampleSize.away}). ` +
    `Estado: ${prediction.recommendation}.`;

  return {
    fixtureId,
    leagueId,
    league,
    homeTeamId,
    awayTeamId,
    homeTeam,
    awayTeam,
    referenceDate,
    match: `${homeTeam} vs ${awayTeam}`,
    status: "OK",
    abstained: false,
    prediction,
    form: { home: homeForm, away: awayForm },
    value,
    conclusion
  };
}
