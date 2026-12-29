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

- `probabilities[]`: etiqueta, probabilidad de ganar, probabilidad de
  devolución (`push`), probabilidad de perder y **cuota justa**.
- `push`: probabilidad de devolución del mercado (0 en líneas .5).
- `userOdds`: cuota introducida por el usuario (opcional).
- `expectedValue`: `p × cuota − (1 − push)` cuando hay cuota válida.
- `sample`: partidos con el dato, cobertura y muestra por equipo.
- `confidence`: `INSUFICIENTE`, `BAJA`, `MEDIA` o `ALTA`, con motivos.
- `validation`: siempre `NO_VALIDADO` hasta que exista validación fuera de
  muestra con datos reales.
- `exclusive`: `false` en doble oportunidad, porque sus selecciones se solapan.

### Devolución (push)

En una línea entera (`9` corners) el resultado puede empatar exactamente con la
línea. Esa masa no gana ni pierde: se devuelve la apuesta. Por eso el motor
separa tres probabilidades por selección y no renormaliza a dos:

```
p_ganar + p_devolver + p_perder = 1
cuota_justa = (1 − p_devolver) / p_ganar
EV(cuota)   = p_ganar × cuota − (1 − p_devolver)
```

Con `p_devolver = 0` las fórmulas vuelven a `1 / p` y `p × cuota − 1`. En una
línea .5 nunca hay devolución.

La vista Clasificación muestra las mismas fórmulas como `P_ganar` y
`P_devolución`; `P_ganar = p_ganar` y `P_devolución = p_devolver`.

### Cuota mínima y umbral de valor

La cuota mínima es la condición `EV ≥ umbral` despejada:

```
cuota_mínima = (1 + umbral − p_devolver) / p_ganar      (umbral = 0.05)
```

Es informativa y no un filtro aparte: la decisión la toma
`engine/value-engine.js`, que además exige muestra no baja y modelo validado.
Multiplicar la cuota justa por 1.05 (`1.05 × (1 − p_devolver) / p_ganar`) deja
un EV de `0.05 × (1 − p_devolver)`, por debajo del 5 % anunciado en cuanto hay
devolución; por eso no se usa.

La devolución no se publica como una selección apostable: aparece como nota en
cada selección («devolución X%»). Antes se generaba una entrada «Exacto 9» con
cuota justa `1 / p_devolver`, que era un mercado inexistente; se eliminó.

La misma fórmula se usa en todos los mercados con línea
(`engine/market-models.js`) y en el evaluador 1X2 (`engine/value-engine.js`,
donde `push` vale 0). El umbral de aprobación es **EV ≥ +5 %**
(`minEvThreshold = 0.05`), el mismo número que anuncia la vista Clasificación.

## Liquidación de tarjetas

El mismo dato se liquida distinto según la casa. El motor no elige por ti:
`evaluateMarkets({ cardSettlement })` acepta un perfil y lo aplica igual en el
total, en el mercado por equipo, en las mitades y en la validación.

| Perfil | Regla | Uso |
|---|---|---|
| `STANDARD` (por defecto) | amarilla = 1, roja = 1 | mercado habitual |
| `RED_DOUBLE` | amarilla = 1, roja = 2 | casas que puntúan doble la roja |
| `YELLOW_ONLY` | solo amarillas | mercados que excluyen rojas |

Reglas explícitas:

- Amarillas y rojas también se publican como mercados separados
  (`cards_yellow_*`, `cards_red_*`) con su propia regla declarada; no se mezclan
  con el total liquidado.
- Una roja ausente en el archivo se cuenta como 0 y el mercado lo declara; sin
  amarillas no hay dato y el mercado queda insuficiente.
- Un perfil desconocido cae en `STANDARD` y la evaluación lo marca con
  `cardSettlement.fallback = true`.

### Segunda amarilla

AXIOM **no reinterpreta** las tarjetas: suma los campos `yellowCards` y
`redCards` tal como vienen en el archivo, ponderados por el perfil.

| Lo que trae el archivo | `STANDARD` | `RED_DOUBLE` | `YELLOW_ONLY` |
|---|---|---|---|
| 2 amarillas, 0 rojas | 2 | 2 | 2 |
| 2 amarillas + 1 roja (segunda amarilla registrada como roja) | 3 | 4 | 2 |
| 0 amarillas + 1 roja directa | 1 | 2 | 0 |

Consecuencias que hay que aceptar antes de usar el mercado:

1. Si el proveedor cuenta la segunda amarilla como una sola tarjeta (sin fila
   de roja), el archivo trae `yellowCards = 2, redCards = 0` y AXIOM cuenta 2.
   Es correcto para las casas que cuentan 2 y corto para las que cuentan 1.
2. Si el proveedor la cuenta como amarilla + roja, el archivo trae
   `yellowCards = 2, redCards = 1` y AXIOM cuenta 3 con `STANDARD`. Es correcto
   para las casas que liquidan amarilla + roja, y largo para las que solo
   cuentan la amarilla.
3. `YELLOW_ONLY` ignora las rojas, así que da igual cómo venga la segunda
   amarilla: solo cuentan las filas de amarillas.
4. AXIOM no detecta el caso «segunda amarilla» de forma explícita: no hay
   marcador en el esquema. La única forma de saberlo es que el archivo traiga
   amarillas = 2 y rojas ≥ 1 en el mismo equipo.

### Limitaciones según las reglas de la casa

Estas variantes **no están cubiertas** y el mercado no debe usarse como si lo
estuvieran:

- Casas que cuentan la segunda amarilla como **1 tarjeta** (no existe perfil).
- Casas que excluyen las tarjetas del banquillo o del cuerpo técnico: si el
  archivo las incluye, el total sale alto.
- Casas que liquidan tarjetas **solo del tiempo reglamentario** frente a las que
  incluyen prórroga: los mercados de copa no distinguen.
- Casas que cuentan doble la roja **solo si es directa**: `RED_DOUBLE` la aplica
  a cualquier roja.
- Umbrales de liquidación distintos (por ejemplo, «más de 4.5» liquidado con
  tarjetas de ambos equipos y expulsiones del árbitro): AXIOM solo modela
  jugadores de los dos equipos.

Para cubrir una variante nueva: añade el perfil en `CARD_SETTLEMENT_PROFILES`
(`engine/market-models.js`), pásalo como `cardSettlement` y añade una prueba en
`tests/cards-settlement.test.js`.

## Validación por familia

`engine/family-validation.js` ejecuta un walk-forward con los partidos que
tienen el dato:

- Predice cada partido solo con partidos anteriores.
- Calcula Brier, Log-Loss y ECE.
- Exige ≥ 150 predicciones y umbrales de Brier ≤ 0.24 y ECE ≤ 0.08.
- Aun cumpliéndolos, el estado máximo es `PENDIENTE_REVISION`; nunca
  `VALIDADO`.
- Devuelve `predictions[]` (partido, probabilidad y resultado) para auditar el
  walk-forward.

## Garantías verificadas por pruebas

`tests/market-integrity.test.js` y `tests/market-push.test.js` comprueban:

- Todo mercado exclusivo reparte exactamente 1 entre ganar + devolver.
- La doble oportunidad se declara no exclusiva (suma 2 por diseño).
- Cambiar goles no altera corners, tarjetas, tiros ni jugadores; cambiar
  corners no altera tarjetas ni tiros; cambiar tarjetas no altera corners ni
  tiros.
- Un partido posterior a la fecha de referencia no cambia ninguna probabilidad.
- La validación no usa el resultado que intenta predecir.
- Sin estadísticas no hay mercado disponible ni valor esperado, y una
  cobertura baja impide la confianza `ALTA` con el motivo escrito.

## Límites conocidos

- No hay datos de árbitro: el modelo de tarjetas no lo usa.
- Corners por mitad dependen de que el archivo los traiga; la API de
  estadísticas no los ofrece.
- Los mercados de jugador requieren `fixtures/players`; sin ese archivo la
  familia queda insuficiente.
- Toda la estadística importada mantiene procedencia no verificada, así que el
  modelo global sigue **NO VALIDADO**.

## Informe de partido

La vista Partidos incluye un informe guiado: se eligen local, visitante,
competición y fecha, y el informe muestra procedencia de los datos, forma
reciente, goles y rendimiento local/visitante, historial entre ambos y los
mercados evaluados por familia. Las familias sin muestra no publican
probabilidades: listan el motivo y qué datos importar.

El informe no reimplementa modelos; usa `evaluateMarkets` de
`engine/market-catalog.js`. 1X2, goles y ambos marcan solo se calculan con
registros `dataSource: "REAL"`, de modo que un histórico de prueba deja esa
familia en 0 mercados y el informe lo explica.

## Procedencia y ventana temporal

El informe declara siempre el origen de lo que usa. En modo real solo cuentan
los registros con `dataSource: "REAL"`; los sintéticos de prueba y los registros
sin etiqueta quedan fuera de la forma, del historial entre ambos y de la
muestra de cada mercado.

Si el conjunto contiene reales y de prueba a la vez, el informe se bloquea: no
publica probabilidades ni EV y explica cómo limpiar los datos. El modo de
pruebas es explícito, se etiqueta como `TEST` y no se presenta como
recomendación.

La referencia es el kickoff (fecha, hora y zona IANA). Ningún partido que empiece
en ese instante o después entra en el cálculo, de modo que forma, H2H y muestra
de mercados usan exactamente la misma ventana.

El informe muestra además la trazabilidad: registros considerados, usados y
excluidos, y el manifiesto de importación de la liga con su checksum. El modelo
sigue **NO VALIDADO**.
