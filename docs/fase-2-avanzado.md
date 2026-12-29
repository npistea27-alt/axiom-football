# Fase 2 — Motor avanzado, validación y flujo de cuotas

Continuación de la Fase 1 (`fix/phase-1-probability-and-navigation`). No se
modificó ni se reescribió ningún commit anterior.

## Módulos nuevos

| Módulo | Contenido | Pruebas |
|---|---|---|
| `engine/metrics.js` | Brier, RPS, log-loss, bins de calibración, ECE, descomposición de Murphy y estado honesto de validación | `tests/metrics.test.js` (9) |
| `engine/team-strength.js` | Ratings de ataque/defensa globales y por localía, ajuste por rival, decaimiento temporal, contracción y `attachOpponentStrength` | `tests/team-strength.test.js` (7) |
| `engine/odds-comparison.js` | Parser de cuotas manuales, margen, mejor precio, consenso sin margen, arbitraje y valor esperado | `tests/odds-comparison.test.js` (9) |
| `engine/ingestion-plan.js` | Plan diario de ingesta bajo el límite de API-Football, deduplicación y reanudación | `tests/ingestion-plan.test.js` (7) |
| `engine/tracking.js` | Liquidación 1X2 / O-U 2.5 / BTTS, ROI, acierto y pares de calibración | `tests/tracking.test.js` (6) |

## Módulos ampliados

- `engine/backtest.js`: RPS, ECE, tres referencias ingenuas (uniforme, tasas de
  liga y tasa de victoria local), cortes temporales, auditoría de orden y
  `compareWithBaselines()`.
- `engine/historical-store.js`: cada partido consultado expone `opponentId`.
- `app.js` / `index.html`: comparador manual de cuotas y análisis de partidos con
  ratings ajustados por rival.
- `sw.js`: caché `v10` con los módulos nuevos.

## Cómo se usa

1. **Comparador de cuotas** (vista Mercados): una casa por línea con sus tres
   cuotas. AXIOM calcula margen, mejor precio, consenso sin margen, arbitraje y,
   si antes se ejecutó el evaluador multimercado, el valor esperado frente a las
   probabilidades propias. Las cuotas siempre las introduce el usuario.
2. **Ratings por rival**: al analizar un fixture con históricos importados, el
   motor calcula ratings con decaimiento y ajusta los goles de cada partido por
   la fuerza del rival antes de alimentar Dixon-Coles.
3. **Plan de ingesta**: `buildIngestionPlan` reparte las 100 solicitudes diarias
   entre ligas y temporadas, omite lo ya almacenado y difiere lo que no cabe.

## Evidencia

```
$ npm run check
CHECK OK

$ npm test
tests 118
pass 118
fail 0
```

Verificación en navegador (proxy local, puerto 8082): el comparador aceptó dos
casas, mostró margen mínimo 4.4 % / mediano 4.6 % / máximo 4.8 %, mejores precios
1 → 2.10 (Pinnacle), X → 3.50 y 2 → 3.70 (Bet365), y rechazó una línea con cuota
0.90 indicando el rango válido.

## Datos y cuotas consumidas

- Solicitudes a API-Football: **0**. No se descargaron históricos ni cuotas.
- Cuotas mostradas: solo las introducidas manualmente en el navegador.
- Históricos: los que ya existieran en el dispositivo; ninguno nuevo.

## Validación estadística

No hay validación con datos reales: el panel sigue en `DATOS NO DISPONIBLES /
MODELO NO VALIDADO`. Las pruebas de `metrics`, `backtest` y `team-strength`
demuestran que la maquinaria calcula Brier, RPS, ECE y ratings de forma
determinista sobre datasets sintéticos; **no** son evidencia de rendimiento real.

Comparación interna (torneo sintético, 4 equipos, 144 partidos, semilla fija,
126 predicciones evaluadas):

| Modelo | Brier 1X2 |
|---|---|
| Dixon-Coles con historial bruto | 0.54048 |
| Dixon-Coles con ratings ajustados por rival | **0.52404** |

Mejora absoluta 0.01644 (3.0 % relativa). El experimento mide solo el efecto del
ajuste por rival en un mundo generado por el propio Poisson; no demuestra
superioridad sobre datos reales ni sustituye la validación pendiente.

Para declarar el modelo validado hacen falta, como mínimo, 300 partidos reales y
150 predicciones fuera de muestra con Brier y log-loss mejores que la referencia
uniforme (`engine/model-validation.js`). Ese umbral no se ha alcanzado.

## Limitaciones conocidas

- Los ratings usan una aproximación iterativa, no máxima verosimilitud completa.
- La rejilla de marcadores se corta en 15 goles por equipo; el residual se
  informa en el análisis manual.
- El comparador no detecta cuotas desactualizadas porque el usuario no introduce
  marca temporal.
- El ROI de seguimiento necesita resultados finales; sin ellos el resumen es
  `null`, nunca cero.
