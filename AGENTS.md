# AGENTS.md

## Mercados estadísticos: devolución y liquidación

- `fairOdds(p, push) = (1 - push) / p` y `EV = p * cuota - (1 - push)`. La
  devolución (`push`) es la misma para las dos selecciones de una línea entera:
  `suma(p_ganar) + push = 1`, nunca `suma(p_ganar + push) = 1`.
- Las líneas enteras no publican selección «Exacto»; el `push` va como nota.
- Tarjetas: `cardSettlement` (`STANDARD`, `RED_DOUBLE`, `YELLOW_ONLY`) se aplica
  al total, equipos, mitades y validación. Perfil desconocido → `STANDARD` con
  `cardSettlement.fallback = true`.
- `confidenceFor` nunca devuelve `ALTA` con menos de 50 partidos.
- `validateFamily` devuelve `predictions[]` y `settlement`; sirve para probar que
  no hay lookahead.

## Informe de partido (flujo guiado)

- `engine/match-report.js` no calcula probabilidades: agrupa disponibilidad de
  datos, forma y `evaluateMarkets`. Toda la evaluación vive en
  `engine/market-catalog.js`.
- La procedencia se declara siempre (`REAL`, `SYNTHETIC_TEST_FIXTURE`, `MIXED`,
  `NONE`). 1X2 y goles solo se evalúan con registros `REAL`
  (`queryTeamMatches` excluye sintéticos), así que un informe con datos de
  prueba muestra RESULT en 0 mercados y lo explica en `notes`.
- La interfaz (`#match-report-form` en `index.html`, `renderMatchReport` en
  `app.js`) solo formatea el informe; si falta un mercado, la familia lista el
  motivo y qué importar (`IMPORT_HINTS`).
- La cuota mínima `(1 + umbral - push) / p` es la condición `EV >= umbral`
  despejada (`minimumOddsForEv`); no es un filtro aparte ni sustituye a la
  validación del modelo.
