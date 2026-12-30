/**
 * AXIOM FOOTBALL — Entrada del informe de partido.
 *
 * Une las tres piezas que decide el formulario: qué históricos hay, quién es
 * cada equipo y si el kickoff es válido. Sin DOM, para poder probar el flujo
 * completo (dataset → equipos → petición) sin navegador.
 */

import { resolveTeam } from "./team-resolver.js";
import { reportRequestProblems, summarizeReportProblems } from "./report-request.js";

/**
 * @returns {{
 *   ok: boolean,
 *   problems: Array<{field: string, message: string}>,
 *   message: string,
 *   datasetSize: number,
 *   home: object,
 *   away: object,
 *   homeTeamId: number|null,
 *   awayTeamId: number|null
 * }}
 */
export function prepareReportRequest({ dataset = [], home = "", away = "", kickoff = null } = {}) {
  const records = Array.isArray(dataset) ? dataset : [];
  const datasetSize = records.length;
  const homeResolution = resolveTeam(home, records);
  const awayResolution = resolveTeam(away, records);
  const problems = reportRequestProblems({
    datasetSize,
    home: homeResolution,
    away: awayResolution,
    kickoff
  });
  const ok = problems.length === 0;
  return {
    ok,
    problems,
    message: summarizeReportProblems(problems),
    datasetSize,
    home: homeResolution,
    away: awayResolution,
    homeTeamId: ok ? homeResolution.id : null,
    awayTeamId: ok ? awayResolution.id : null
  };
}
