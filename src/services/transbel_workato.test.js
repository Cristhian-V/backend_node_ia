const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildTransbelRecord,
  eventPendingReasons,
  isCanalVerde,
  fmtDate,
} = require("./transbel_sync_core");
const { selectMissingCanal } = require("./click_backfill");
const { procesarPendiente } = require("./transbel_excepciones");

const D = (y, m, d) => new Date(Date.UTC(y, m - 1, d));

const BASE_EVENTS = {
  referenciaCliente: "180360263",
  fechaValidacion: D(2024, 1, 2),
  pagoTributos: D(2024, 1, 3),
  canal: "VERDE",
  fechaCanal: D(2024, 1, 4),
  fechaAutorizacion: D(2024, 1, 5),
  fechaPaseSalida: D(2024, 1, 6),
  excepcionAA: "AA01",
};

function build(overrides) {
  return buildTransbelRecord({ ...BASE_EVENTS, ...overrides });
}

test("fmtDate formatea dd/MM/yyyy en UTC", () => {
  assert.equal(fmtDate(D(2024, 1, 2)), "02/01/2024");
  assert.equal(fmtDate(null), "");
  assert.equal(fmtDate("no-es-fecha"), "");
});

test("isCanalVerde reconoce VERDE y img/verde.jpg", () => {
  assert.equal(isCanalVerde("VERDE"), true);
  assert.equal(isCanalVerde("img/verde.jpg"), true);
  assert.equal(isCanalVerde("img/amarillo.jpg"), false);
  assert.equal(isCanalVerde(null), false);
});

test("buildTransbelRecord: normal con canal verde usa la fecha de canal", () => {
  const rec = build({ patronId: 1, canal: "VERDE" });
  assert.equal(rec.FETLAA, "04/01/2024");
});

test("buildTransbelRecord: normal sin canal verde usa autorizacion de levante", () => {
  const rec = build({ patronId: 1, canal: "AMARILLO" });
  assert.equal(rec.FETLAA, "05/01/2024");
});

test("buildTransbelRecord: anticipada con canal verde usa la fecha de canal", () => {
  const rec = build({ patronId: 2, canal: "VERDE" });
  assert.equal(rec.FETLAA, "04/01/2024");
});

test("buildTransbelRecord: anticipada sin canal verde usa pase de salida", () => {
  const rec = build({ patronId: 3, canal: "AMARILLO" });
  assert.equal(rec.FETLAA, "06/01/2024");
});

test("buildTransbelRecord: no usa FechaPaseSalida de presentacion del SP", () => {
  const rec = build({
    patronId: 3,
    canal: "AMARILLO",
    fechaPaseSalida: D(2024, 1, 6),
    fechaPaseSalidaSP: D(2024, 1, 4),
  });
  assert.equal(rec.FETLAA, "06/01/2024");
});

test("buildTransbelRecord: fechas comunes, entrega y campos TL", () => {
  const rec = build({ patronId: 1 });
  assert.equal(rec.ENTREGA, "180360263");
  assert.equal(rec.FLIBER, "02/01/2024");
  assert.equal(rec.FULTDOC, "02/01/2024");
  assert.equal(rec.FNACIONAL, "03/01/2024");
  assert.equal(rec.CODEXC_AA, "AA01");
  assert.equal(rec.FETL_TL, "");
  assert.equal(rec.FENTCDP, "");
  assert.equal(rec.CODEXC_TL, "");
});

test("eventPendingReasons: operacion completa no tiene motivos", () => {
  assert.deepEqual(
    eventPendingReasons({
      ...BASE_EVENTS,
      NroRegistro: "R1",
      patronId: 1,
    }),
    []
  );
});

test("eventPendingReasons: detecta referencia, fechas y canal faltantes", () => {
  const reasons = eventPendingReasons({
    referenciaCliente: "",
    fechaValidacion: null,
    pagoTributos: null,
    fechaCanal: null,
    NroRegistro: null,
    canal: null,
    patronId: 1,
  });
  assert.ok(reasons.includes("Sin referencia de cliente (ENTREGA)"));
  assert.ok(reasons.includes("Sin fecha de aceptación de declaración"));
  assert.ok(reasons.includes("Sin fecha de pago de tributos"));
  assert.ok(reasons.includes("Sin datos de CLICK (checkpoints)"));
});

test("eventPendingReasons: fila sin evento de canal", () => {
  const reasons = eventPendingReasons({
    ...BASE_EVENTS,
    NroRegistro: "R1",
    fechaCanal: null,
    patronId: 1,
  });
  assert.deepEqual(reasons, ["Sin fecha de canal/levante"]);
});

test("eventPendingReasons: anticipada sin pase de salida", () => {
  const reasons = eventPendingReasons({
    ...BASE_EVENTS,
    NroRegistro: "R1",
    canal: "AMARILLO",
    fechaPaseSalida: null,
    patronId: 3,
  });
  assert.deepEqual(reasons, ["Sin fecha de pase de salida"]);
});

test("eventPendingReasons: normal sin autorizacion de levante", () => {
  const reasons = eventPendingReasons({
    ...BASE_EVENTS,
    NroRegistro: "R1",
    canal: "ROJO",
    fechaAutorizacion: null,
    patronId: 1,
  });
  assert.deepEqual(reasons, ["Sin fecha de autorización de levante"]);
});

test("selectMissingCanal separa sin fila, fila sin canal y con canal", () => {
  const rows = [
    { OperacionId: 1 },
    { OperacionId: 2, NroRegistro: "R2" },
    { OperacionId: 3, NroRegistro: "R3", FechaCanal: D(2024, 1, 4) },
  ];
  assert.deepEqual(
    selectMissingCanal(rows).map((r) => r.OperacionId),
    [1, 2]
  );
  assert.deepEqual(selectMissingCanal(null), []);
});

function makeEvents(overrides = {}) {
  return {
    OperacionId: 10,
    ReferenciaCliente: "180360263",
    Gestion: 2024,
    RecintoId: 701,
    NroDUI: "1234567",
    PatronId: 1,
    NroRegistro: "R1",
    FechaValidacion: D(2024, 1, 2),
    PagoTributos: D(2024, 1, 3),
    FechaCanal: D(2024, 1, 4),
    Imagen: "VERDE",
    FechaAutorizacion: D(2024, 1, 5),
    FechaPaseSalida: D(2024, 1, 6),
    ExcepcionAA: null,
    ...overrides,
  };
}

function makeDeps(row, overrides = {}) {
  const state = {
    sent: [],
    saved: [],
    audits: [],
    finalized: 0,
    scraped: [],
  };
  const deps = {
    listPendientes: async () => [row],
    findOperacionEvents: async () => makeEvents({ PatronId: row.patronId }),
    getSyncState: async () => ({ enviado: false }),
    sendToWorkato: async (records) => {
      state.sent.push(records);
    },
    saveResult: async (...args) => {
      state.saved.push(args);
    },
    scrapeOperacion: async (op) => {
      state.scraped.push(op);
      return { ok: true, nroRegistro: "R1", eventos: 5 };
    },
    finalizarExcepcion: async (args) => {
      state.finalized += 1;
      return {
        operacionId: args.operacionId,
        estadoId: "F",
        finalizado: true,
        yaFinalizado: false,
      };
    },
    recordAudit: async (entry) => {
      state.audits.push(entry);
    },
    ...overrides,
  };
  return { deps, state };
}

test("procesarPendiente: normal con canal envia, marca y finaliza", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row);
  const result = await procesarPendiente({
    operacionId: 10,
    usuario: { id: 1 },
    deps,
  });

  assert.equal(result.enviado, true);
  assert.equal(result.yaEnviado, false);
  assert.equal(result.finalizado, true);
  assert.equal(state.scraped.length, 0);
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0][0].FETLAA, "04/01/2024");
  assert.equal(state.saved.length, 1);
  assert.equal(state.finalized, 1);
  assert.equal(state.audits.at(-1).accion, "sincronizar");
  assert.equal(state.audits.at(-1).resultado, "ok");
});

test("procesarPendiente: anticipada sin verde usa pase de salida", async () => {
  const row = {
    operacionId: 10,
    patronId: 3,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row, {
    findOperacionEvents: async () =>
      makeEvents({ PatronId: 3, Imagen: "AMARILLO" }),
  });
  const result = await procesarPendiente({
    operacionId: 10,
    usuario: { id: 1 },
    deps,
  });
  assert.equal(result.esAnticipada, true);
  assert.equal(state.sent[0][0].FETLAA, "06/01/2024");
});

test("procesarPendiente: RequiereEx=SI sin excepcion bloquea sin enviar", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "SI",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row);
  await assert.rejects(
    () => procesarPendiente({ operacionId: 10, usuario: { id: 1 }, deps }),
    /RequiereEx = SI/
  );
  assert.equal(state.sent.length, 0);
  assert.equal(state.finalized, 0);
  assert.equal(state.audits.at(-1).resultado, "error");
});

test("procesarPendiente: error del webhook no finaliza", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row, {
    sendToWorkato: async () => {
      throw new Error("Workato respondio 500");
    },
  });
  await assert.rejects(
    () => procesarPendiente({ operacionId: 10, usuario: { id: 1 }, deps }),
    /Workato respondio 500/
  );
  assert.equal(state.saved.length, 0);
  assert.equal(state.finalized, 0);
  assert.equal(state.audits.at(-1).resultado, "error");
});

test("procesarPendiente: si ya fue enviado no reenvia y solo finaliza", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row, {
    getSyncState: async () => ({ enviado: true }),
    sendToWorkato: async () => {
      throw new Error("no deberia enviar");
    },
  });
  const result = await procesarPendiente({
    operacionId: 10,
    usuario: { id: 1 },
    deps,
  });
  assert.equal(result.yaEnviado, true);
  assert.equal(state.finalized, 1);
  assert.equal(state.sent.length, 0);
});

test("procesarPendiente: fallo del scrape no envia ni finaliza", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row, {
    findOperacionEvents: async () =>
      makeEvents({ FechaCanal: null, Imagen: null }),
    scrapeOperacion: async () => ({ ok: false, error: "CLICK timeout" }),
  });
  await assert.rejects(
    () => procesarPendiente({ operacionId: 10, usuario: { id: 1 }, deps }),
    /CLICK timeout/
  );
  assert.equal(state.sent.length, 0);
  assert.equal(state.finalized, 0);
  assert.equal(state.audits.at(-1).resultado, "error");
});

test("procesarPendiente: scrape sin canal deja pendiente y no envia", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  const { deps, state } = makeDeps(row, {
    findOperacionEvents: async () =>
      makeEvents({ FechaCanal: null, Imagen: null }),
    scrapeOperacion: async () => ({ ok: true, nroRegistro: "R1", eventos: 2 }),
  });
  await assert.rejects(
    () => procesarPendiente({ operacionId: 10, usuario: { id: 1 }, deps }),
    /no devolvio el canal/
  );
  assert.equal(state.sent.length, 0);
  assert.equal(state.finalized, 0);
});

test("procesarPendiente: sin canal scrapea, relee y envia", async () => {
  const row = {
    operacionId: 10,
    patronId: 1,
    requiereEx: "NO",
    excepcionId: null,
    diferencia: 4,
  };
  let calls = 0;
  const { deps, state } = makeDeps(row, {
    findOperacionEvents: async () => {
      calls += 1;
      if (calls === 1) return makeEvents({ FechaCanal: null, Imagen: null });
      return makeEvents();
    },
  });
  const result = await procesarPendiente({
    operacionId: 10,
    usuario: { id: 1 },
    deps,
  });
  assert.equal(state.scraped.length, 1);
  assert.equal(state.scraped[0].OperacionId, 10);
  assert.equal(result.scrape.ok, true);
  assert.equal(state.sent.length, 1);
  assert.equal(state.finalized, 1);
});
