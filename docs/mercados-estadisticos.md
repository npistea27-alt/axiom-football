# Mercados estadísticos por familia

AXIOM FOOTBALL evalúa cinco familias con datos, modelos y validación
independientes:

1. Resultado y goles (Dixon-Coles).
2. Corners.
3. Tarjetas.
4. Tiros y estadísticas (tiros, tiros a puerta, faltas, fueras de juego).
5. Jugadores (solo con estadísticas individuales).

Regla dura: **los goles no se usan como sustituto de corners, tarjetas o
tiros**. Si una familia no tiene muestra, se muestra «Datos insuficientes».

## Qué estadísticas existen realmente en los datos importables

Según la documentación pública de API-Football v3, las estadísticas por partido
se obtienen de `GET /fixtures/statistics?fixture=`. Cada equipo devuelve una
lista de `type`/`value` con, entre otras, estas claves:

| Tipo en API-Football | Campo canónico AXIOM |
|---|---|
| `Corner Kicks` | `corners` |
| `Yellow Cards` | `yellowCards` |
| `Red Cards` | `redCards` |
| `Fouls` | `fouls` |
| `Offsides` | `offsides` |
| `Total Shots` | `shotsTotal` |
| `Shots on Goal` | `shotsOnTarget` |
| `Ball Possession` | `possession` |
| `Goalkeeper Saves` | `saves` |
| `Total passes` | `passes` |
| `Shots off Goal`, `Blocked Shots`, `Shots insidebox`, `Shots outsidebox`, `Passes accurate`, `Passes %` | no se guardan (no se usan en ningún mercado) |

Las tarjetas por mitad y los corners por mitad **no** vienen en
`fixtures/statistics`. Las tarjetas por mitad pueden derivarse de
`GET /fixtures/events?fixture=` (tipo `Card`, minuto ≤ 45); los corners por
mitad no están disponibles en esa fuente. Por eso AXIOM solo publica mercados
de mitades cuando el archivo importado trae `stats.halves` con el dato.

Las estadísticas de jugador vienen de `GET /fixtures/players?fixture=` y se
importan en el bloque `players` (minutos, tiros, tiros a puerta, goles,
asistencias, tarjetas, faltas cometidas/recibidas, fueras de juego).

> Nota de honestidad: esta tabla refleja la documentación pública del proveedor
> y el formato que AXIOM sabe importar. En esta misión no se hizo ninguna
> llamada a API-Football ni descarga externa, así que la disponibilidad real de
> cada campo debe confirmarse con un archivo de muestra antes de usarlo.

## Esquema canónico

```json
{
  "fixtureId": 12345,
  "stats": {
    "home": { "corners": 6, "yellowCards": 2, "redCards": 0, "fouls": 11, "offsides": 2, "shotsTotal": 14, "shotsOnTarget": 5, "possession": 54 },
    "away": { "corners": 4, "yellowCards": 3, "redCards": 0, "fouls": 13, "offsides": 1, "shotsTotal": 9, "shotsOnTarget": 3, "possession": 46 },
    "halves": {
      "first":  { "home": { "corners": 3, "yellowCards": 1 }, "away": { "corners": 2, "yellowCards": 1 } },
      "second": { "home": { "corners": 3, "yellowCards": 1 }, "away": { "corners": 2, "yellowCards": 2 } }
    }
  },
  "players": [
    { "playerId": 77, "teamId": 50, "name": "Delantero", "minutes": 90, "shotsTotal": 3, "shotsOnTarget": 2, "goals": 1, "assists": 0, "yellowCards": 0, "redCards": 0, "foulsCommitted": 1, "foulsDrawn": 2, "offsides": 0 }
  ]
}
```

`stats` y `players` son opcionales. Un valor ausente queda en `null` (equipo) o
`0` (jugador, que representa «no registró»), nunca se estima.

## Modelos

| Familia | Distribución | Ajuste |
|---|---|---|
| Resultado y goles | Dixon-Coles sobre goles | modelo existente, sin cambios |
| Corners | Binomial negativa si hay sobredispersión; Poisson si no | momentos sobre totales y por equipo, medias local/visitante con contracción a la media de liga y peso por antigüedad |
| Tarjetas | Binomial negativa / Poisson | amarillas + rojas para el total; amarillas y rojas por separado |
| Tiros, faltas, fueras | Binomial negativa / Poisson | totales y por equipo |
| Jugadores | Binomial negativa / Poisson | tasas por aparición (solo jugadores con ≥ 5 partidos) |

- Las medias de un equipo combinan su producción y la concesión del rival:
  `λ_local = (local_a_favor + visitante_en_contra) / 2`.
- La contracción usa la media de la liga como prior, no cero.
- Las líneas enteras contemplan `push` (devolución) y no se cuentan como
  acierto ni fallo en la validación.

## Evaluación de cada mercado

Cada mercado devuelve:

- `probabilities[]`: etiqueta, probabilidad y **cuota justa** (`1 / p`).
- `userOdds`: cuota introducida por el usuario (opcional).
- `expectedValue`: `p × cuota − 1` cuando hay cuota válida.
- `sample`: partidos con el dato, cobertura y muestra por equipo.
- `confidence`: `INSUFICIENTE`, `BAJA`, `MEDIA` o `ALTA`, con motivos.
- `validation`: siempre `NO_VALIDADO` hasta que exista validación fuera de
  muestra con datos reales.

## Validación por familia

`engine/family-validation.js` ejecuta un walk-forward con los partidos que
tienen el dato:

- Predice cada partido solo con partidos anteriores.
- Calcula Brier, Log-Loss y ECE.
- Exige ≥ 150 predicciones y umbrales de Brier ≤ 0.24 y ECE ≤ 0.08.
- Aun cumpliéndolos, el estado máximo es `PENDIENTE_REVISION`; nunca
  `VALIDADO`.

## Límites conocidos

- No hay datos de árbitro: el modelo de tarjetas no lo usa.
- Corners por mitad dependen de que el archivo los traiga; la API de
  estadísticas no los ofrece.
- Los mercados de jugador requieren `fixtures/players`; sin ese archivo la
  familia queda insuficiente.
- Toda la estadística importada mantiene procedencia no verificada, así que el
  modelo global sigue **NO VALIDADO**.
