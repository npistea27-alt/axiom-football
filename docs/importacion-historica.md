# Importación manual de históricos

AXIOM FOOTBALL puede cargar resultados históricos desde un archivo local, sin
ninguna conexión externa. La importación siempre se previsualiza y solo se
guarda cuando el usuario confirma.

## Formatos aceptados

### 1. Exportación de API-Football

```json
{
  "response": [
    {
      "fixture": { "id": 12345, "date": "2024-09-01T18:00:00+00:00", "status": { "short": "FT" } },
      "league": { "id": 39, "season": 2024 },
      "teams": { "home": { "id": 50, "name": "City" }, "away": { "id": 49, "name": "United" } },
      "goals": { "home": 2, "away": 1 }
    }
  ]
}
```

Se usan exclusivamente los goles finales (`goals.home` / `goals.away`).

### 2. Registros canónicos AXIOM

Array directo o envuelto en `{ "records": [...] }`:

```json
[
  {
    "fixtureId": 12345,
    "leagueId": 39,
    "season": 2024,
    "date": "2024-09-01T18:00:00.000Z",
    "homeTeamId": 50,
    "awayTeamId": 49,
    "homeGoals": 2,
    "awayGoals": 1,
    "status": "FT",
    "dataSource": "REAL"
  }
]
```

Campos opcionales: `homeTeamName`, `awayTeamName`, `fetchedAt`.

### 3. CSV con cabeceras configurables

```csv
fixtureId;leagueId;season;date;homeTeamId;awayTeamId;homeGoals;awayGoals;status
12345;39;2024;2024-09-01;50;49;2;1;FT
```

- Separadores admitidos: `,` `;` tabulador `|`. Se detectan automáticamente o
  se fijan en la interfaz.
- Cabeceras con acentos y mayúsculas se normalizan (`Goles local` →
  `goleslocal`).
- Alias aceptados por campo:

| Campo | Alias |
|---|---|
| `fixtureId` | fixtureid, matchid, id, partido, fixture |
| `leagueId` | leagueid, liga, league, competicion |
| `season` | season, temporada, year, anio |
| `date` | date, fecha, kickoff, fecha_partido |
| `homeTeamId` | hometeamid, localid, local, home_id |
| `awayTeamId` | awayteamid, visitanteid, visitante, away_id |
| `homeGoals` | homegoals, goleslocal, goles_local, gl |
| `awayGoals` | awaygoals, golesvisitante, goles_visitante, gv |
| `status` | status, estado |

- También se puede indicar un mapeo explícito (`csv.headerMap` en el motor) con
  el nombre exacto de cada columna.

## Estadísticas de partido (opcional)

Además de los resultados, se puede enriquecer cada partido con un archivo de
estadísticas. Solo enriquece partidos ya importados: nunca crea partidos.

CSV:

```csv
fixtureId,cornersHome,cornersAway,yellowHome,yellowAway,redHome,redAway,foulsHome,foulsAway,shotsHome,shotsAway,sotHome,sotAway
12345,7,3,1,4,0,0,11,13,14,9,5,3
```

JSON canónico:

```json
{ "stats": [ { "fixtureId": 12345, "home": { "corners": 7 }, "away": { "corners": 3 } } ] }
```

También se acepta el array `statistics` de API-Football por fixture, indicando
`fixtureId`, `homeTeamId` y `awayTeamId`.

Reglas:

- Si el `fixtureId` no existe, se reporta como «sin partido» y no se inventa.
- Si el partido ya tiene estadísticas distintas, se reporta conflicto y no se
  sobrescribe.
- Las estadísticas forman parte del checksum del registro.
- Guía de mercados: `docs/mercados-estadisticos.md`.

## Flujo

1. **Previsualizar**: parsea, normaliza y valida. Muestra aceptados,
   rechazados, duplicados, actualizaciones, ligas y temporadas, checksum y
   bloqueos. No escribe nada.
2. **Confirmar**: guarda solo los registros aceptados, de forma idempotente por
   `fixtureId`.
3. **Cancelar**: descarta la vista previa sin tocar el almacén.

## Reglas de validación

Se aplican los controles de `docs/fase-3-ingesta.md`: ligas soportadas, ventana
de temporada, fecha no futura, equipos distintos, marcador entero 0–15,
estados FT/AET/PEN, procedencia y fechas válidas.

Además, la importación se bloquea si:

- el archivo mezcla datos reales y sintéticos;
- hay `fixtureId` repetidos con contenido distinto;
- dos equipos juegan dos veces el mismo día, dentro del archivo o contra los
  históricos ya guardados;
- no queda ningún registro aceptado.

## Idempotencia

- Mismo `fixtureId` y mismo contenido → duplicado, no se reimporta.
- Mismo `fixtureId` y contenido distinto → actualización.
- Reimportar el mismo archivo no altera el almacén.

## Procedencia y checksum

Cada registro aceptado lleva `provenance`:

```json
{ "type": "MANUAL_IMPORT", "verification": "UNVERIFIED", "fileName": "liga.csv", "format": "CSV", "importedAt": "..." }
```

El SHA-256 del contenido se calcula sobre los campos del partido, sin
timestamps. Sirve para detectar manipulaciones y comparar descargas, **no** para
certificar que el archivo sea auténtico. Por eso el modelo nunca se declara
validado con datos de procedencia no verificada.

## Almacenamiento

- PWA: IndexedDB (`axiom-football` / `datasets`). Si no está disponible,
  localStorage. La primera carga migra los históricos de la clave antigua.
- Los datos nunca se envían a un servidor ni se guardan en Git.
- Los manifiestos por liga y temporada se recalculan al cargar la vista.

## Backtesting

El botón «Calcular backtest local» ejecuta el walk-forward sobre los históricos
reales importados y muestra Brier, Log-Loss, ECE y el estado del modelo. El
estado seguirá siendo **MODELO NO VALIDADO** mientras no se cumplan todos los
umbrales de `engine/model-validation.js`.

## Descarga automática de históricos reales (football-data.co.uk)

`scripts/collect-football-data.mjs` descarga los CSV públicos de resultados y
estadísticas y los convierte en paquetes canónicos listos para importar. No usa
API-Football ni ninguna clave.

```bash
# Plan sin red
node scripts/collect-football-data.mjs --dry-run

# Cinco ligas, dos temporadas (por defecto escribe en ../axiom-data)
node scripts/collect-football-data.mjs --competitions E0,SP1,I1,D1,F1 --seasons 2425,2324

# Reanudar sin volver a descargar lo ya generado
node scripts/collect-football-data.mjs --competitions E0 --seasons 2425
```

Salida (fuera del repositorio, nunca en Git):

- `raw/football-data/<DIV>-<TEMP>.csv`: descarga original, sin tocar.
- `packages/football-data/<DIV>-<TEMP>.json`: paquete `{ records: [...] }` con
  `checksums`, `coverage` e incidencias.
- `team-registry.json`: IDs de equipo propios de AXIOM (`teamIdSource:
  "AXIOM_HASH"`), estables entre ejecuciones.
- `manifest.json`: resumen de paquetes y problemas.

Reglas de integridad aplicadas al convertir:

- El resultado final sale **solo** de `FTHG`/`FTAG`; `HTHG`/`HTAG` se guardan
  aparte en `homeGoalsHT`/`awayGoalsHT`.
- Un descanso mayor que el resultado final se anula y se registra como
  `HALFTIME_INCONSISTENT` (no se corrige en silencio).
- Filas sin resultado, con equipos repetidos, goles fuera de rango o duplicados
  con marcador distinto se descartan y quedan en `problems`.
- Tiros a puerta mayores que los tiros totales se anulan.

Cobertura real de la fuente: goles, descanso, corners, tarjetas, faltas, tiros,
tiros a puerta y fuera de juego. **No** trae estadísticas por mitades de
corners/tarjetas ni datos de jugadores, así que esos mercados se abstienen con
su motivo en vez de inventarse.

## Hora del partido y precisión

El CSV de football-data.co.uk solo publica el día. Por eso cada registro lleva
`kickoffPrecision: "date"` y la fecha se guarda a mediodía UTC únicamente como
referencia de cálculo. La interfaz muestra entonces «Hora no disponible en la
fuente» en la tarjeta, en el aviso del informe y en el Markdown exportado.

Los partidos que sí traen hora (API-Football) se marcan con
`kickoffPrecision: "time"` y conservan su hora real. Nunca se convierte una
fecha sin hora en una hora inventada.

## Informes retrospectivos

Todo informe de un partido ya jugado lleva la etiqueta
`INFORME RETROSPECTIVO — PARTIDO FINALIZADO` (constante `RETROSPECTIVE_LABEL` en
`engine/report-export.js`) con el resultado real y la aclaración de que las
probabilidades usan solo datos anteriores al kickoff. La etiqueta viaja en la
copia al portapapeles, en el `.md` descargado y en la foto del registro local
(`snapshot.retrospective`). El estado del modelo sigue siendo **NO_VALIDADO**.
