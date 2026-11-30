const test = require("node:test");
const assert = require("node:assert/strict");
const {
  construirLayout,
  construirWorkbook,
  etiquetaBloque,
  formatearDias,
} = require("./vacaciones_excel");

test("formatea dias enteros y medios dias", () => {
  assert.equal(formatearDias(15), "15");
  assert.equal(formatearDias(15.5), "15.5");
  assert.equal(formatearDias("20.0"), "20");
});

test("arma la etiqueta con nombre, dias y nota", () => {
  assert.equal(
    etiquetaBloque({
      usuarioId: 1,
      nombre: "Cristhian Vargas",
      diasPlanificados: 17,
      notas: "saldo 2026",
    }),
    "CRISTHIAN VARGAS (17 DÍAS) - saldo 2026"
  );
});

test("parte un bloque que cruza de mes y asigna carriles sin superponer", () => {
  const bloques = [
    {
      usuarioId: 1,
      nombre: "Ana",
      fechaDesde: "2027-01-30",
      fechaHasta: "2027-02-03",
      diasPlanificados: 4,
      categoriaColor: "#ef4444",
    },
    {
      usuarioId: 2,
      nombre: "Luis",
      fechaDesde: "2027-01-01",
      fechaHasta: "2027-01-10",
      diasPlanificados: 8,
      categoriaColor: "#3b82f6",
    },
    {
      usuarioId: 3,
      nombre: "Eva",
      fechaDesde: "2027-01-05",
      fechaHasta: "2027-01-20",
      diasPlanificados: 12,
      categoriaColor: "#22c55e",
    },
  ];

  const layout = construirLayout(2027, bloques);
  const enero = layout.months[0];
  const febrero = layout.months[1];

  assert.equal(enero.dataRows, 4);
  assert.equal(febrero.dataRows, 4);

  const anaEnero = enero.segments.find((segment) => segment.bloque.usuarioId === 1);
  const anaFebrero = febrero.segments.find((segment) => segment.bloque.usuarioId === 1);
  assert.deepEqual(
    { startDay: anaEnero.startDay, endDay: anaEnero.endDay, label: anaEnero.label },
    { startDay: 30, endDay: 31, label: "ANA (4 DÍAS)" }
  );
  assert.deepEqual(
    { startDay: anaFebrero.startDay, endDay: anaFebrero.endDay, label: anaFebrero.label },
    { startDay: 1, endDay: 3, label: "ANA (4 DÍAS)" }
  );

  const luis = enero.segments.find((segment) => segment.bloque.usuarioId === 2);
  const eva = enero.segments.find((segment) => segment.bloque.usuarioId === 3);
  assert.equal(luis.lane, 0);
  assert.equal(eva.lane, 1);
  assert.equal(anaEnero.lane, 0);
});

test("ignora bloques fuera de la gestion y recorta el cruce a diciembre", () => {
  const layout = construirLayout(2027, [
    {
      usuarioId: 1,
      nombre: "Ana",
      fechaDesde: "2026-12-20",
      fechaHasta: "2027-01-05",
      diasPlanificados: 10,
      categoriaColor: "#ef4444",
    },
    {
      usuarioId: 2,
      nombre: "Luis",
      fechaDesde: "2027-12-28",
      fechaHasta: "2028-01-05",
      diasPlanificados: 7,
      categoriaColor: "#3b82f6",
    },
  ]);

  assert.equal(layout.months[0].segments.length, 0);
  const diciembre = layout.months[11].segments;
  assert.equal(diciembre.length, 1);
  assert.equal(diciembre[0].startDay, 28);
  assert.equal(diciembre[0].endDay, 31);
});

test("construye el libro con titulo, dias, meses y colores de categoria", () => {
  const layout = construirLayout(2027, [
    {
      usuarioId: 1,
      nombre: "Luis",
      fechaDesde: "2027-01-01",
      fechaHasta: "2027-01-10",
      diasPlanificados: 8,
      categoriaColor: "#3b82f6",
    },
  ]);
  const workbook = construirWorkbook(2027, layout, [
    { nombre: "Analista", color: "#22c55e", activo: true },
  ]);
  const ws = workbook.getWorksheet("CRONOGRAMA VACACIONES 2027");

  assert.ok(ws);
  assert.equal(ws.getCell("A1").value, "VACACIONES DEL PERSONAL - GESTION 2027");
  assert.equal(ws.getCell("B2").value, 1);
  assert.equal(ws.getCell("AF2").value, 31);
  assert.equal(ws.getCell("A3").value, "ENERO");
  assert.equal(ws.getCell("B3").value, "V");
  assert.equal(ws.getCell("B4").value, "LUIS (8 DÍAS)");
  assert.equal(ws.getCell("B4").fill.fgColor.argb, "FF3B82F6");
  assert.equal(ws.getCell("AK4").value, "Analista");
  assert.equal(ws.getCell("AK4").fill.fgColor.argb, "FF22C55E");
});
