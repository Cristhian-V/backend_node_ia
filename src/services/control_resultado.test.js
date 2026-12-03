const test = require("node:test");
const assert = require("node:assert/strict");
const {
  days360,
  diasCalendario,
  categoriaPorItems,
  mesLabel,
  calcDias,
  calcCancelPlazo,
  fechaLimite,
  colorSemaforo,
  esRegularizable,
  enriquecerResultado,
} = require("./control_resultado");

test("categoriaPorItems cubre las bandas A-K", () => {
  assert.equal(categoriaPorItems(2), "A");
  assert.equal(categoriaPorItems(3), "A");
  assert.equal(categoriaPorItems(4), "B");
  assert.equal(categoriaPorItems(6), "B");
  assert.equal(categoriaPorItems(7), "C");
  assert.equal(categoriaPorItems(15), "C");
  assert.equal(categoriaPorItems(20), "D");
  assert.equal(categoriaPorItems(30), "D");
  assert.equal(categoriaPorItems(31), "E");
  assert.equal(categoriaPorItems(500), "J");
  assert.equal(categoriaPorItems(501), "K");
  assert.equal(categoriaPorItems(0), "");
  assert.equal(categoriaPorItems(null), "");
});

test("mesLabel arma mes y año", () => {
  assert.equal(mesLabel("2026-10-08 14:28:16"), "octubre 2026");
  assert.equal(mesLabel("2024-01-02"), "enero 2024");
  assert.equal(mesLabel(null), "");
});

test("days360 método US", () => {
  assert.equal(days360([2024, 1, 1], [2024, 1, 31]), 30);
  assert.equal(days360([2024, 1, 30], [2024, 3, 31]), 60);
  assert.equal(days360([2024, 1, 1], [2025, 1, 1]), 360);
});

test("diasCalendario cuenta días naturales", () => {
  assert.equal(diasCalendario([2026, 1, 31], [2026, 2, 28]), 28);
  assert.equal(diasCalendario([2026, 2, 28], [2026, 3, 31]), 31);
  assert.equal(diasCalendario([2026, 10, 1], [2026, 10, 20]), 19);
  assert.equal(diasCalendario([2026, 12, 31], [2027, 1, 1]), 1);
});

const TODAY = new Date(2026, 9, 20); // 2026-10-20

test("calcDias: regímenes IMA 4 / IMI 4 (días naturales)", () => {
  assert.equal(calcDias("IM 4", "2026-10-01", null, TODAY), "N/A");
  assert.equal(calcDias("IMA 4", "2026-10-01", null, TODAY), 19);
  assert.equal(calcDias("IMA 4", "2026-10-01", "2026-10-10", TODAY), "Regularizada");
  assert.equal(calcDias("IMI 4", "2026-10-01", null, TODAY), 19);
  assert.equal(calcDias("IMA 4", null, null, TODAY), "S/F");
  // Diferencia con 30/360: Jan 31 → Feb 28 son 28 días naturales (antes 30).
  assert.equal(calcDias("IMA 4", "2026-01-31", null, new Date(2026, 1, 28)), 28);
});

test("calcCancelPlazo: regímenes EX 2 / IM 5", () => {
  assert.equal(calcCancelPlazo("IM 4", "2026-10-01", null, TODAY), "N/A");
  assert.equal(calcCancelPlazo("IM 5", null, null, TODAY), "S/F");
  assert.equal(calcCancelPlazo("IM 5", "2026-10-01", null, TODAY), 19);
  assert.equal(calcCancelPlazo("EX 2", "2026-10-01", "2026-10-15", TODAY), "Cancelada");
});

test("fechaLimite = fecha de canal + 20 días", () => {
  assert.equal(fechaLimite("2026-10-09"), "2026-10-29");
  assert.equal(fechaLimite("2026-10-20 02:06:43"), "2026-11-09");
  assert.equal(fechaLimite(null), null);
});

test("colorSemaforo para IMA 4 / IMI 4 (verde ≤10, amarillo 11-15, rojo 16-20+)", () => {
  assert.equal(colorSemaforo("IMA 4", 0), "verde");
  assert.equal(colorSemaforo("IMA 4", 5), "verde");
  assert.equal(colorSemaforo("IMA 4", 10), "verde");
  assert.equal(colorSemaforo("IMA 4", 11), "amarillo");
  assert.equal(colorSemaforo("IMA 4", 15), "amarillo");
  assert.equal(colorSemaforo("IMA 4", 16), "rojo");
  assert.equal(colorSemaforo("IMI 4", 20), "rojo");
  assert.equal(colorSemaforo("IMI 4", 45), "rojo");
  assert.equal(colorSemaforo("IM 4", 5), null);
  assert.equal(colorSemaforo("IMA 4", "Regularizada"), null);
});

test("esRegularizable: solo IMA 4 / IMI 4", () => {
  assert.equal(esRegularizable("IMA 4"), true);
  assert.equal(esRegularizable("IMI 4"), true);
  assert.equal(esRegularizable("IM 4"), false);
  assert.equal(esRegularizable("IM 6"), false);
  assert.equal(esRegularizable("IM 5"), false);
  assert.equal(esRegularizable("EX 2"), false);
  assert.equal(esRegularizable(null), false);
});

test("enriquecerResultado agrega fecha_limite y semaforo", () => {
  const row = {
    regimen: "IMA 4",
    fecha_asignacion_canal: "2026-10-01",
    fecha_regularizacion: null,
    fecha_pago: "2026-10-01",
    total_items: 20,
  };
  const r = enriquecerResultado(row, TODAY); // TODAY = 2026-10-20 → 19 días
  assert.equal(r.fecha_limite, "2026-10-21");
  assert.equal(r.semaforo, "rojo");
  assert.equal(r.cat, "D");
});
