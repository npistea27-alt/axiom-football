# Protocolo de validación fuera de muestra — AXIOM FOOTBALL

**Estado del modelo:** NO_VALIDADO  
**Estado de este documento:** protocolo propuesto; no constituye evidencia de rendimiento predictivo.  
**Objetivo:** determinar, con datos cronológicos y reproducibles, si las probabilidades emitidas por AXIOM FOOTBALL aportan información predictiva frente a referencias simples.

## 1. Principios no negociables

1. Ningún resultado de este protocolo cambia por sí solo el estado NO_VALIDADO.
2. Cada predicción debe reconstruirse usando exclusivamente información disponible antes del kickoff.
3. La división de datos es cronológica. No se permite mezclar aleatoriamente partidos entre entrenamiento y evaluación.
4. La selección de variables, hiperparámetros, calibradores y umbrales se hace dentro de cada ventana de entrenamiento/validación; nunca mirando el bloque de prueba.
5. Se conservan fallos, abstenciones, partidos excluidos y datos faltantes en el informe. No se eliminan silenciosamente casos difíciles.
6. Los datos sintéticos y los históricos reales se identifican y reportan por separado.
7. No se afirma rentabilidad sin cuotas históricas verificables y disponibles en el instante de predicción.

## 2. Inventario y auditoría de datos

Antes de ejecutar el motor:

- Congelar una copia/versionado del conjunto de datos, con fecha de extracción, fuente, checksum y esquema.
- Documentar ligas, temporadas, número de partidos, equipos, campos disponibles y cobertura temporal.
- Verificar unicidad de partidos, fechas, equipos, marcadores, valores imposibles y duplicados.
- Registrar la precisión temporal de cada fuente. Si solo existe fecha, no inventar hora ni ordenar partidos del mismo día como si se conociera el kickoff.
- Identificar partidos con datos incompletos y establecer reglas de inclusión antes de calcular resultados.
- Confirmar que cada variable histórica usada por el motor estaba disponible antes del partido evaluado.
- Mantener un manifiesto de datos excluidos y el motivo de exclusión.

**Bloqueo:** si no puede reconstruirse la disponibilidad temporal de una variable, esa variable no se usa en la evaluación principal.

## 3. Diseño walk-forward

Usar evaluación expansiva y cronológica:

1. Ordenar por kickoff real cuando esté disponible. Los registros con precisión solo de fecha se tratan conservadoramente; no se presume orden intradía.
2. Definir un periodo inicial de entrenamiento suficiente y fijarlo antes de ejecutar.
3. Para cada bloque temporal posterior:
   - entrenar/ajustar únicamente con partidos anteriores al inicio del bloque;
   - ajustar hiperparámetros y calibración solo con validación interna anterior al bloque;
   - generar predicciones para el bloque siguiente sin reentrenar con sus resultados;
   - guardar predicción, timestamp de generación, versión del motor, variables y resultado final.
4. Avanzar la ventana y repetir hasta cubrir todo el periodo de prueba.
5. Reportar por separado resultados globales, por liga, temporada, mercado y tamaño de muestra.

Si el motor actual es determinista y no tiene entrenamiento, se aplica el mismo principio: congelar reglas y parámetros antes de cada bloque, y no ajustarlos con el bloque evaluado.

## 4. Prevención de fuga de información

Auditar expresamente:

- clasificación, forma, goles, estadísticas y ratings calculados incluyendo el partido evaluado;
- agregados de temporada que incorporen jornadas futuras;
- resultados de enfrentamientos posteriores;
- alineaciones, lesiones o cuotas publicadas después del momento simulado;
- normalización, imputación o selección de variables ajustadas con todo el dataset;
- calibración calculada con el bloque de prueba;
- duplicados del mismo partido repartidos entre entrenamiento y prueba.

Cada predicción debe poder responder: **¿qué datos exactos conocía el sistema en ese instante?**

## 5. Baselines obligatorios

Comparar cada mercado contra referencias simples, definidas antes de ver los resultados:

- tasas históricas/base rate de la competición calculadas solo con el pasado;
- baseline de localía/empate/visitante para 1X2;
- baseline de frecuencia histórica para mercados binarios (por ejemplo, Over/Under o BTTS);
- si hay un modelo externo reproducible y datos equivalentes, incluirlo como comparación secundaria, nunca como sustituto del baseline.

El motor solo demuestra valor incremental si mejora de forma consistente a baselines pertinentes en el mismo conjunto de partidos.

## 6. Métricas

### Probabilidades

- **Brier Score:** error cuadrático medio de probabilidades; menor es mejor.
- **Log Loss:** penaliza con fuerza probabilidades extremas incorrectas; menor es mejor.
- **Ranked Probability Score (RPS):** para resultados ordenados como local/empate/visitante.
- **Calibración:** comparar probabilidad pronosticada con frecuencia observada mediante bins definidos de antemano; reportar tamaño por bin y evitar conclusiones con bins pequeños.

Reportar métricas por mercado y globales, con número de observaciones y cobertura. Para 1X2, evaluar las tres probabilidades conjuntamente y verificar que suman 1 dentro de la tolerancia establecida.

### Incertidumbre y comparación

- Calcular intervalos de confianza mediante bootstrap por bloques temporales o por jornada, preservando dependencias razonables.
- Comparar AXIOM contra baseline sobre exactamente los mismos partidos.
- Reportar diferencias absolutas y relativas, no solo una cifra agregada.
- No declarar superioridad cuando los intervalos son amplios, las muestras insuficientes o los resultados son inestables entre ligas/temporadas.

### Apuestas y valor esperado

ROI, yield, drawdown y EV solo se calculan si existen cuotas históricas fiables, con fuente y timestamp anteriores al kickoff. Incluir margen de la casa, reglas de liquidación, límites y supuestos de ejecución. Sin esos datos, marcar la sección como **NO EVALUABLE**; nunca reconstruir cuotas con precios actuales.

## 7. Mercados y muestras

Crear una matriz de cobertura por mercado que indique:

- definición exacta del evento y reglas de liquidación;
- campos requeridos y cobertura real;
- número de predicciones válidas y excluidas;
- baseline aplicable;
- métricas y criterios de suficiencia.

No extrapolar resultados de goles/1X2 a corners, tarjetas, jugadores u otros mercados sin datos y evaluación independientes. No fabricar estadísticas ausentes.

## 8. Criterios de aceptación

No hay aprobación automática por alcanzar un único umbral. Antes de ejecutar, registrar los criterios y no cambiarlos después de observar el test.

Como mínimo, para considerar un mercado candidato a validación adicional:

- mejora frente al baseline en métricas probabilísticas apropiadas;
- calibración razonable y estable;
- resultados no concentrados en una sola liga, temporada o segmento;
- cobertura y tamaño muestral suficientes, declarados explícitamente;
- ausencia de fugas conocidas y reproducibilidad desde el manifiesto;
- incertidumbre reportada y compatible con la conclusión.

Un mercado que no cumpla los criterios queda como NO_VALIDADO o NO_EVALUABLE, según corresponda. Los umbrales numéricos específicos deben fijarse tras inspeccionar cobertura y antes de abrir el bloque final de prueba.

## 9. Reproducibilidad y artefactos

Cada ejecución debe guardar:

- SHA del código y versión del motor;
- checksum y versión del dataset;
- configuración completa y semilla, si aplica;
- cortes temporales y reglas de inclusión;
- predicciones fuera de muestra por partido/mercado;
- métricas, intervalos, tablas de calibración y baselines;
- lista de errores, abstenciones y exclusiones;
- informe final y comando exacto para reproducirlo.

Cada ejecución calcula además una identidad estable (`runChecksum`) sobre la huella del motor, la huella del arnés de backtest, el checksum del dataset y el hash de la configuración. No depende de la fecha, del identificador de ejecución ni de la ruta de salida.

La única forma de cambiar el estado oficial del modelo es registrar esa identidad en `APPROVED_PROTOCOL_RUNS` (`engine/model-validation.js`) tras revisión humana. Sin registro, el estado permanece `NO_VALIDADO`, aunque los umbrales numéricos se superen.

No sobrescribir ejecuciones anteriores. Toda modificación del motor posterior a ver resultados exige un nuevo bloque de prueba no utilizado.

## 10. Formato del informe final

1. Resumen ejecutivo y veredicto por mercado.
2. Datos y cobertura (fuente, temporadas, ligas, exclusiones).
3. Diseño temporal y controles anti-leakage.
4. Baselines y configuración congelada.
5. Resultados fuera de muestra: Brier, Log Loss, RPS y calibración.
6. Incertidumbre y estabilidad por liga/temporada.
7. ROI/EV, solo si hay cuotas históricas verificadas.
8. Limitaciones, fallos y mercados no evaluables.
9. Reproducibilidad: SHA, checksum y comandos.
10. Estado final: NO_VALIDADO / candidato a validación adicional / no supera baseline.

## 11. Primera ejecución: alcance seguro

La primera ejecución debe ser **solo lectura** respecto a los datos originales y no debe cambiar probabilidades de producción, etiquetas, mercados, interfaz ni configuración del Worker. Generar los artefactos en un directorio separado e ignorado por Git, salvo que se apruebe expresamente publicar informes agregados.

Antes de implementar el runner, inspeccionar el esquema real y las funciones del motor. No asumir nombres de campos, disponibilidad de variables, ni que los 3.504 registros son todos utilizables para cada mercado. Si falta información para simular el instante de predicción, documentarlo y detener la evaluación de ese mercado.

**Resultado esperado de la fase inicial:** inventario verificable + plan de ventanas + matriz de cobertura + prueba anti-leakage. No emitir un veredicto de rendimiento hasta completar el backtest fuera de muestra.
