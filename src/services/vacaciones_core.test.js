const test = require("node:test");
const assert = require("node:assert/strict");
const {
  addDays,
  addYears,
  antiguedadParaGestion,
  asignarCeldas,
  buildBlock,
  calcularAntiguedad,
  calcularSerieSaldos,
  colorPorSaldo,
  contarDiasHabiles,
  detectarConflictos,
  diasCorresponden,
  diasCorrespondenParaGestion,
  evaluarLimitePlanificacion,
  fechasTomadasPorUsuario,
  generarPropuesta,
  referenciaGestion,
  resumirFueraPlan,
  solapamientoDiasHabiles,
} = require("./vacaciones_core");

test("cuenta lunes a sabado y excluye domingos", () => {
  assert.equal(contarDiasHabiles("2026-08-13", "2026-08-30"), 15);
  assert.equal(contarDiasHabiles("2026-08-16", "2026-08-16"), 0);
});

test("excluye feriados marcados como descontables", () => {
  assert.equal(
    contarDiasHabiles("2026-08-13", "2026-08-30", ["2026-08-15"]),
    14
  );
  assert.equal(
    contarDiasHabiles("2026-08-13", "2026-08-30", [{ fecha: "2026-08-15", descuenta: false }]),
    15
  );
});

test("calcula antiguedad exacta", () => {
  const a = calcularAntiguedad("2013-01-02", "2027-12-31");
  assert.deepEqual(a, { anios: 14, meses: 11, dias: 29 });
  assert.equal(calcularAntiguedad("2027-01-01", "2026-12-31").anios, 0);
});

test("tramos de dias que corresponden", () => {
  assert.equal(diasCorresponden(0), 0);
  assert.equal(diasCorresponden(1), 15);
  assert.equal(diasCorresponden(5), 20);
  assert.equal(diasCorresponden(7), 20);
  assert.equal(diasCorresponden(10), 30);
  assert.equal(diasCorresponden(12), 30);
});

test("serie de saldos con arrastre positivo", () => {
  const serie = calcularSerieSaldos({
    gestionInicial: 2026,
    pendientesIniciales: 5,
    registros: [
      { gestion: 2026, corresponden: 20, tomados: 8, pagados: 0, ajustes: 0 },
      { gestion: 2027, corresponden: 20, tomados: 0, pagados: 0, ajustes: 0 },
    ],
  });
  assert.equal(serie[0].arrastre, 5);
  assert.equal(serie[0].saldoCierre, 17);
  assert.equal(serie[1].arrastre, 17);
  assert.equal(serie[1].disponible, 37);
});

test("serie de saldos con arrastre negativo", () => {
  const serie = calcularSerieSaldos({
    gestionInicial: 2026,
    pendientesIniciales: 0,
    registros: [
      { gestion: 2026, corresponden: 15, tomados: 20, pagados: 0, ajustes: 0 },
      { gestion: 2027, corresponden: 20, tomados: 0, pagados: 0, ajustes: 0 },
    ],
  });
  assert.equal(serie[0].saldoCierre, -5);
  assert.equal(serie[1].arrastre, -5);
  assert.equal(serie[1].disponible, 15);
  assert.equal(colorPorSaldo(-5, true, true), "rojo");
});

test("genera bloques de hasta 15 dias que cubren los disponibles", () => {
  const { bloques, conflictos } = generarPropuesta({
    gestion: 2027,
    funcionarios: [
      {
        usuarioId: 1,
        nombre: "Cristhian Vargas",
        fechaIngreso: "2019-12-01",
        disponible: 37,
      },
    ],
    planesAnteriores: {
      1: [{ fechaDesde: "2026-05-01", fechaHasta: "2026-05-21" }],
    },
    grupos: [],
  });
  assert.equal(conflictos.length, 0);
  assert.ok(bloques.length >= 3);
  assert.ok(bloques.every((b) => b.diasPlanificados <= 15));
  assert.equal(
    bloques.reduce((sum, b) => sum + b.diasPlanificados, 0),
    37
  );
});

test("la propuesta usa el saldo de cierre y no el disponible bruto", () => {
  const { bloques } = generarPropuesta({
    gestion: 2026,
    funcionarios: [
      {
        usuarioId: 1,
        nombre: "Cristhian Vargas",
        fechaIngreso: "2019-12-01",
        disponible: 20,
        saldoCierre: 17,
      },
    ],
    grupos: [],
  });
  assert.equal(bloques.reduce((sum, b) => sum + b.diasPlanificados, 0), 17);
});

test("el limite no bloquea reducciones ni ediciones sin aumento", () => {
  const excedido = evaluarLimitePlanificacion({
    saldoCierre: 17,
    planificadoActual: 20,
    diasExistentes: 10,
    diasNuevos: 9,
  });
  assert.equal(excedido.bloqueado, false);

  const mismo = evaluarLimitePlanificacion({
    saldoCierre: 17,
    planificadoActual: 20,
    diasExistentes: 10,
    diasNuevos: 10,
  });
  assert.equal(mismo.bloqueado, false);

  const aumento = evaluarLimitePlanificacion({
    saldoCierre: 17,
    planificadoActual: 20,
    diasExistentes: 10,
    diasNuevos: 11,
  });
  assert.equal(aumento.bloqueado, true);
});

test("el limite bloquea altas y aumentos por encima del saldo pendiente", () => {
  const permitido = evaluarLimitePlanificacion({
    saldoCierre: 17,
    planificadoActual: 0,
    diasNuevos: 17,
  });
  assert.equal(permitido.bloqueado, false);

  const rechazado = evaluarLimitePlanificacion({
    saldoCierre: 17,
    planificadoActual: 0,
    diasNuevos: 18,
  });
  assert.equal(rechazado.bloqueado, true);
  assert.equal(rechazado.limite, 17);
});

test("detecta conflicto de grupo en dias habiles y no en domingo", () => {
  const grupos = [{ id: 1, nombre: "Cliente A", miembros: [1, 2] }];
  const conflicto = detectarConflictos({
    bloques: [
      { usuarioId: 1, nombre: "A", fechaDesde: "2027-05-03", fechaHasta: "2027-05-08" },
      { usuarioId: 2, nombre: "B", fechaDesde: "2027-05-06", fechaHasta: "2027-05-10" },
    ],
    grupos,
  });
  assert.equal(conflicto.length, 1);
  assert.equal(conflicto[0].desde, "2027-05-06");
  assert.equal(conflicto[0].hasta, "2027-05-08");

  const soloDomingo = detectarConflictos({
    bloques: [
      { usuarioId: 1, nombre: "A", fechaDesde: "2027-05-08", fechaHasta: "2027-05-08" },
      { usuarioId: 2, nombre: "B", fechaDesde: "2027-05-09", fechaHasta: "2027-05-09" },
    ],
    grupos,
  });
  assert.equal(soloDomingo.length, 0);
});

test("buildBlock respeta feriados y addYears maneja 29 de febrero", () => {
  const block = buildBlock("2027-05-01", 15, ["2027-05-03"]);
  assert.equal(block.dias, 15);
  assert.equal(addYears("2024-02-29", 1), "2025-02-28");
  assert.equal(addDays("2027-12-31", 1), "2028-01-01");
  assert.ok(solapamientoDiasHabiles(
    { fechaDesde: "2027-05-01", fechaHasta: "2027-05-10" },
    { fechaDesde: "2027-05-05", fechaHasta: "2027-05-12" }
  ));
});


test("la referencia de la gestion es el 31/12 del anio anterior", () => {
  assert.equal(referenciaGestion(2026), "2025-12-31");
  assert.equal(referenciaGestion(2027), "2026-12-31");
});

test("los dias de 2026 usan la antiguedad de 2025", () => {
  // 2021-06-01 -> al 31/12/2025 tiene 4 anios (15 dias); al 31/12/2026 tendria 5 (20).
  assert.equal(diasCorrespondenParaGestion("2021-06-01", 2026), 15);
  assert.equal(diasCorrespondenParaGestion("2021-06-01", 2027), 20);
  // 2016-06-01 -> al 31/12/2025 tiene 9 anios (20); al 31/12/2026 cumple 10 (30).
  assert.equal(diasCorrespondenParaGestion("2016-06-01", 2026), 20);
  assert.equal(diasCorrespondenParaGestion("2016-06-01", 2027), 30);
});

test("la antiguedad mostrada tambien usa el 31/12 de la gestion anterior", () => {
  const a = antiguedadParaGestion("2021-06-01", 2026);
  assert.equal(a.anios, 4);
  assert.equal(a.meses, 6);
});


test("asigna celdas verdes solo cuando la licencia coincide con la fecha planificada", () => {
  const bloques = [
    { id: 1, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08", diasPlanificados: 5 },
  ];
  const result = asignarCeldas(
    [{ usuarioId: 1, tomado: 2, pagados: 0, ajustes: 0 }],
    bloques,
    {
      licencias: [
        { id: 10, usuarioId: 1, fechaDesde: "2027-01-05", fechaHasta: "2027-01-06" },
      ],
    }
  );
  assert.deepEqual(result[0].celdas, [
    { fecha: "2027-01-04", estado: "pendiente" },
    { fecha: "2027-01-05", estado: "tomado" },
    { fecha: "2027-01-06", estado: "tomado" },
    { fecha: "2027-01-07", estado: "pendiente" },
    { fecha: "2027-01-08", estado: "pendiente" },
  ]);
});

test("asigna pagados a las celdas restantes en orden cronologico", () => {
  const result = asignarCeldas(
    [{ usuarioId: 1, tomado: 1, pagados: 2, ajustes: 0 }],
    [{ id: 1, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08", diasPlanificados: 5 }],
    {
      licencias: [
        { id: 10, usuarioId: 1, fechaDesde: "2027-01-05", fechaHasta: "2027-01-05" },
      ],
    }
  );
  assert.deepEqual(result[0].celdas.map((c) => c.estado), [
    "pagado", "tomado", "pagado", "pendiente", "pendiente",
  ]);
});

test("los ajustes no se pintan como dias tomados", () => {
  const result = asignarCeldas(
    [{ usuarioId: 1, tomado: 0, pagados: 0, ajustes: 2 }],
    [{ id: 1, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08", diasPlanificados: 5 }]
  );
  assert.equal(result[0].celdas.filter((c) => c.estado === "tomado").length, 0);
});

test("marca como fuera de plan los dias tomados que no coinciden con ningun bloque", () => {
  const funcionarios = [{ usuarioId: 1, nombre: "Cristhian Vargas" }];
  const bloques = [
    { id: 1, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08", diasPlanificados: 5 },
  ];
  const licencias = [
    { id: 10, usuarioId: 1, fechaDesde: "2027-01-11", fechaHasta: "2027-01-12" },
  ];
  const fechasTomadas = fechasTomadasPorUsuario({ licencias });
  const result = asignarCeldas(funcionarios, bloques, { fechasTomadas });
  assert.equal(result[0].celdas.filter((c) => c.estado === "tomado").length, 0);
  assert.deepEqual(resumirFueraPlan({ funcionarios, bloques: result, fechasTomadas }), [
    {
      usuarioId: 1,
      nombre: "Cristhian Vargas",
      dias: 2,
      rangos: [{ desde: "2027-01-11", hasta: "2027-01-12", dias: 2 }],
    },
  ]);
});

test("los pagados no llenan celdas si no quedan dias pendientes", () => {
  const result = asignarCeldas(
    [{ usuarioId: 1, tomado: 5, pagados: 5, ajustes: 0 }],
    [{ id: 1, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08", diasPlanificados: 5 }],
    {
      licencias: [
        { id: 10, usuarioId: 1, fechaDesde: "2027-01-04", fechaHasta: "2027-01-08" },
      ],
    }
  );
  assert.equal(result[0].celdas.length, 5);
  assert.equal(result[0].celdas.filter((c) => c.estado === "pendiente").length, 0);
  assert.equal(result[0].celdas.filter((c) => c.estado === "pagado").length, 0);
});


test("la propuesta 2027 no crea bloques que empiecen en 2028", () => {
  const feriados = [
    "2027-01-01","2027-01-22","2027-02-08","2027-02-09","2027-03-26",
    "2027-05-01","2027-05-27","2027-06-21","2027-08-06","2027-11-02","2027-12-25"
  ];
  const { bloques } = generarPropuesta({
    gestion: 2027,
    funcionarios: [{ usuarioId: 1082, nombre: "Cristhian Vargas", fechaIngreso: "2019-12-01", disponible: 37 }],
    feriados,
    planesAnteriores: { 1082: [{ fechaDesde: "2026-10-23", fechaHasta: "2026-10-27" }] },
    grupos: [],
  });
  assert.equal(bloques.reduce((sum, b) => sum + b.diasPlanificados, 0), 37);
  assert.ok(bloques.every((b) => Number(String(b.fechaDesde).slice(0, 4)) === 2027));
});

test("un bloque puede empezar en diciembre y terminar en el a?o siguiente", () => {
  const { bloques } = generarPropuesta({
    gestion: 2027,
    funcionarios: [{ usuarioId: 1, nombre: "Prueba", fechaIngreso: "2019-12-01", disponible: 15 }],
    feriados: ["2027-12-25"],
    planesAnteriores: { 1: [{ fechaDesde: "2026-12-29", fechaHasta: "2027-01-04" }] },
    grupos: [],
  });
  assert.equal(bloques.length, 1);
  assert.equal(bloques[0].fechaDesde, "2027-12-29");
  assert.equal(Number(String(bloques[0].fechaHasta).slice(0, 4)), 2028);
});
