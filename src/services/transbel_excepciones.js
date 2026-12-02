const { getPool, sql } = require("../db_sqlserver");
const pg = require("../db");
const {
  TransbelExcepcionError,
  mapExcepcion,
  mapCatalogo,
  dedupeExcepciones,
  isValidReferenciaCliente,
  isAnticipada,
  requiereExcepcion,
  buildAuditPayload,
} = require("./transbel_excepciones_core");
const {
  splitIgnorados,
  buildTransbelRecord,
  eventPendingReasons,
} = require("./transbel_sync_core");
const {
  getIgnoredOperacionIds,
  ignorar,
  restaurar,
} = require("./transbel_ignorados");
const transbelSync = require("./transbel_sync");
const clickBackfill = require("./click_backfill");

const CLIENTE_ID = parseInt(process.env.TRANSBEL_CLIENTE_ID || "1047", 10);

async function recordAudit({
  operacionId,
  excepcionId = null,
  accion,
  resultado,
  estadoId = null,
  usuario = null,
  motivo = null,
  payload = null,
}) {
  try {
    await pg.query(
      `INSERT INTO core.transbel_excepciones
         (operacion_id, excepcion_id, accion, resultado, estado_id, usuario_id, usuario_integre, motivo, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        operacionId,
        excepcionId,
        accion,
        resultado,
        estadoId,
        usuario && usuario.id != null ? Number(usuario.id) : null,
        usuario && usuario.usuario_integre != null
          ? Number(usuario.usuario_integre)
          : null,
        motivo,
        payload == null ? null : JSON.stringify(payload),
      ]
    );
  } catch (err) {
    console.error("transbel_excepciones auditoria error:", err.message);
  }
}

async function attachPatronIds(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const ids = [...new Set(rows.map((r) => r.operacionId))];
  const pool = await getPool();
  const request = pool.request();
  const placeholders = ids.map((id, index) => {
    request.input(`id${index}`, sql.Int, id);
    return `@id${index}`;
  });
  const result = await request.query(
    `SELECT OperacionId, PatronId
       FROM dbo.CME_Operacion WITH(NOLOCK)
      WHERE OperacionId IN (${placeholders.join(",")})`
  );
  const patronById = new Map(
    result.recordset.map((r) => [r.OperacionId, r.PatronId == null ? null : Number(r.PatronId)])
  );
  return rows.map((row) => ({
    ...row,
    patronId: patronById.get(row.operacionId) ?? null,
  }));
}

async function listPorTipo(estadoId) {
  const pool = await getPool();
  const request = pool.request();
  request.input("estadoId", sql.VarChar(10), estadoId);
  request.input("usuarioId", sql.Int, null);
  const result = await request.execute("dbo.SP_CME_GetExcepcionesClienteTransbel");
  const rows = dedupeExcepciones(result.recordset.map(mapExcepcion));
  return attachPatronIds(rows);
}

async function listPendientesConIgnorados() {
  const rows = await listPorTipo("PENDIENTE");
  const ignorados = await getIgnoredOperacionIds();
  return splitIgnorados(rows, ignorados);
}

async function listPendientes() {
  const { pendientes } = await listPendientesConIgnorados();
  return pendientes;
}

async function listIgnorados() {
  const { ignorados } = await listPendientesConIgnorados();
  return ignorados;
}

async function listHistorial() {
  return listPorTipo("HIST");
}

async function getCatalogo() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT ExcepcionId, CausaGlobal, CausaPuntual, Responsable, Ajustable
    FROM dbo.ExcepcionesTransbel WITH(NOLOCK)
    ORDER BY ExcepcionId
  `);
  return result.recordset.map(mapCatalogo);
}

async function asignarExcepcion({ operacionId, excepcionId, usuario }) {
  const opId = Number.parseInt(operacionId, 10);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw new TransbelExcepcionError("operacionId invalido", 400);
  }
  const excId = excepcionId == null ? "" : String(excepcionId).trim();
  if (!excId) {
    throw new TransbelExcepcionError("excepcionId es requerido", 400);
  }

  const usuarioIntegre =
    usuario && usuario.usuario_integre != null
      ? Number.parseInt(usuario.usuario_integre, 10)
      : null;
  if (!Number.isInteger(usuarioIntegre)) {
    const err = new TransbelExcepcionError(
      "El administrador no tiene usuario de Integgre configurado",
      409
    );
    await recordAudit({
      operacionId: opId,
      excepcionId: excId,
      accion: "asignar",
      resultado: "error",
      usuario,
      motivo: err.message,
      payload: buildAuditPayload({
        operacionId: opId,
        excepcionId: excId,
        accion: "asignar",
        motivo: err.message,
      }),
    });
    throw err;
  }

  const poolSql = await getPool();
  let accion = "asignar";
  let estadoPrevio = null;
  let clienteId = null;

  const transaction = new sql.Transaction(poolSql);
  await transaction.begin();
  try {
    const opReq = new sql.Request(transaction);
    opReq.input("operacionId", sql.Int, opId);
    const opRes = await opReq.query(
      "SELECT TOP 1 ClienteId FROM dbo.CME_Operacion WITH(NOLOCK) WHERE OperacionId = @operacionId"
    );
    if (opRes.recordset.length === 0) {
      throw new TransbelExcepcionError("Operacion no encontrada", 404);
    }
    clienteId = Number(opRes.recordset[0].ClienteId);
    if (clienteId !== CLIENTE_ID) {
      throw new TransbelExcepcionError(
        "La operacion no pertenece al cliente Transbel",
        400
      );
    }

    const exReq = new sql.Request(transaction);
    exReq.input("operacionId", sql.Int, opId);
    const exRes = await exReq.query(
      "SELECT TOP 1 EstadoId FROM dbo.CME_RegistroExcepciones WITH (UPDLOCK, HOLDLOCK) WHERE OperacionId = @operacionId"
    );
    const existing = exRes.recordset[0];
    if (existing) {
      estadoPrevio = existing.EstadoId;
      accion = "reasignar";
      if (existing.EstadoId === "F") {
        throw new TransbelExcepcionError("EL registro ya fue finalizado", 409);
      }
    }

    const writeReq = new sql.Request(transaction);
    writeReq.input("operacionId", sql.Int, opId);
    writeReq.input("excepcionId", sql.VarChar(10), excId);
    writeReq.input("usuarioId", sql.Int, usuarioIntegre);
    if (existing) {
      await writeReq.query(`
        UPDATE dbo.CME_RegistroExcepciones
           SET EstadoId = 'P',
               ExcepcionId = @excepcionId,
               UsuarioId = @usuarioId,
               Dias = NULL,
               FechaSync = NULL,
               Activo = 1,
               FechaReg = GETDATE()
         WHERE OperacionId = @operacionId
      `);
    } else {
      await writeReq.query(`
        INSERT INTO dbo.CME_RegistroExcepciones
          (OperacionId, EstadoId, ExcepcionId, UsuarioId, Dias, FechaSync, Activo, FechaReg)
        VALUES
          (@operacionId, 'P', @excepcionId, @usuarioId, NULL, NULL, 1, GETDATE())
      `);
    }

    await transaction.commit();
  } catch (err) {
    try {
      await transaction.rollback();
    } catch (rollbackErr) {
      console.error("transbel_excepciones rollback error:", rollbackErr.message);
    }
    await recordAudit({
      operacionId: opId,
      excepcionId: excId,
      accion,
      resultado: "error",
      estadoId: estadoPrevio,
      usuario,
      motivo: err.message,
      payload: buildAuditPayload({
        operacionId: opId,
        excepcionId: excId,
        accion,
        estadoPrevio,
        clienteId,
        motivo: err.message,
      }),
    });
    if (err instanceof TransbelExcepcionError) throw err;
    throw new TransbelExcepcionError(
      "Error al asignar la excepcion: " + err.message,
      500
    );
  }

  await recordAudit({
    operacionId: opId,
    excepcionId: excId,
    accion,
    resultado: "ok",
    estadoId: "P",
    usuario,
    payload: buildAuditPayload({
      operacionId: opId,
      excepcionId: excId,
      accion,
      estadoPrevio,
      clienteId,
    }),
  });

  return { operacionId: opId, excepcionId: excId, accion, estadoId: "P" };
}

async function finalizarExcepcion({
  operacionId,
  diferencia,
  excepcionId,
  usuario,
}) {
  const opId = Number.parseInt(operacionId, 10);
  const dias =
    diferencia == null || Number.isNaN(Number(diferencia))
      ? null
      : Number(diferencia);

  const poolSql = await getPool();
  const transaction = new sql.Transaction(poolSql);
  await transaction.begin();
  try {
    const exReq = new sql.Request(transaction);
    exReq.input("operacionId", sql.Int, opId);
    const exRes = await exReq.query(
      "SELECT TOP 1 EstadoId, ExcepcionId, UsuarioId FROM dbo.CME_RegistroExcepciones WITH (UPDLOCK, HOLDLOCK) WHERE OperacionId = @operacionId"
    );
    const existing = exRes.recordset[0];

    if (existing && existing.EstadoId === "F") {
      await transaction.commit();
      return {
        operacionId: opId,
        estadoId: "F",
        finalizado: false,
        yaFinalizado: true,
      };
    }

    const excId = existing?.ExcepcionId ?? (excepcionId || null);
    const usuarioId =
      existing && existing.UsuarioId != null
        ? Number(existing.UsuarioId)
        : 0;

    const req = new sql.Request(transaction);
    req.input("operacionId", sql.Int, opId);
    req.input("excepcionId", sql.VarChar(10), excId);
    req.input("usuarioId", sql.Int, usuarioId);
    req.input("dias", sql.Int, dias);
    if (existing) {
      await req.query(`
        UPDATE dbo.CME_RegistroExcepciones
           SET EstadoId = 'F',
               ExcepcionId = @excepcionId,
               UsuarioId = @usuarioId,
               Dias = @dias,
               FechaSync = GETDATE(),
               Activo = 1
         WHERE OperacionId = @operacionId
      `);
    } else {
      await req.query(`
        INSERT INTO dbo.CME_RegistroExcepciones
          (OperacionId, EstadoId, ExcepcionId, UsuarioId, Dias, FechaSync, Activo, FechaReg)
        VALUES
          (@operacionId, 'F', @excepcionId, @usuarioId, @dias, GETDATE(), 1, GETDATE())
      `);
    }

    await transaction.commit();
  } catch (err) {
    try {
      await transaction.rollback();
    } catch (rollbackErr) {
      console.error("transbel_excepciones rollback error:", rollbackErr.message);
    }
    throw err;
  }

  return {
    operacionId: opId,
    estadoId: "F",
    finalizado: true,
    yaFinalizado: false,
  };
}

async function actualizarReferencia({ operacionId, referenciaCliente, usuario }) {
  const opId = Number.parseInt(operacionId, 10);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw new TransbelExcepcionError("operacionId invalido", 400);
  }
  const ref = referenciaCliente == null ? "" : String(referenciaCliente).trim();
  let anterior = null;

  try {
    if (!isValidReferenciaCliente(ref)) {
      throw new TransbelExcepcionError(
        "La referencia debe ser un numero de 9 digitos que comienza con 180",
        400
      );
    }

    const poolSql = await getPool();
    const transaction = new sql.Transaction(poolSql);
    await transaction.begin();
    try {
      const opReq = new sql.Request(transaction);
      opReq.input("operacionId", sql.Int, opId);
      const opRes = await opReq.query(
        "SELECT TOP 1 ClienteId, ReferenciaCliente FROM dbo.CME_Operacion WITH (UPDLOCK, HOLDLOCK) WHERE OperacionId = @operacionId"
      );
      if (opRes.recordset.length === 0) {
        throw new TransbelExcepcionError("Operacion no encontrada", 404);
      }
      const op = opRes.recordset[0];
      if (Number(op.ClienteId) !== CLIENTE_ID) {
        throw new TransbelExcepcionError(
          "La operacion no pertenece al cliente Transbel",
          400
        );
      }
      anterior = op.ReferenciaCliente;

      const exReq = new sql.Request(transaction);
      exReq.input("operacionId", sql.Int, opId);
      const exRes = await exReq.query(
        "SELECT TOP 1 EstadoId FROM dbo.CME_RegistroExcepciones WITH(NOLOCK) WHERE OperacionId = @operacionId"
      );
      const ex = exRes.recordset[0];
      if (ex && ex.EstadoId === "F") {
        throw new TransbelExcepcionError(
          "No se puede editar la referencia de una operacion finalizada",
          409
        );
      }

      const upd = new sql.Request(transaction);
      upd.input("operacionId", sql.Int, opId);
      upd.input("referenciaCliente", sql.VarChar(50), ref);
      await upd.query(
        "UPDATE dbo.CME_Operacion SET ReferenciaCliente = @referenciaCliente WHERE OperacionId = @operacionId"
      );

      await transaction.commit();
    } catch (err) {
      try {
        await transaction.rollback();
      } catch (rollbackErr) {
        console.error(
          "transbel_excepciones rollback error:",
          rollbackErr.message
        );
      }
      throw err;
    }

    await recordAudit({
      operacionId: opId,
      accion: "editar_referencia",
      resultado: "ok",
      usuario,
      payload: { anterior, nueva: ref },
    });

    return { operacionId: opId, referenciaCliente: ref, anterior };
  } catch (err) {
    await recordAudit({
      operacionId: opId,
      accion: "editar_referencia",
      resultado: "error",
      usuario,
      motivo: err.message,
      payload: { anterior, nueva: ref },
    });
    if (err instanceof TransbelExcepcionError) throw err;
    throw new TransbelExcepcionError(
      "Error al actualizar la referencia: " + err.message,
      500
    );
  }
}

function normalizeEvents(raw) {
  if (!raw) return null;
  return {
    OperacionId: raw.OperacionId,
    NroRegistro: raw.NroRegistro || null,
    referenciaCliente: raw.ReferenciaCliente,
    fechaValidacion: raw.FechaValidacion,
    pagoTributos: raw.PagoTributos,
    fechaCanal: raw.FechaCanal,
    canal: raw.Imagen,
    fechaAutorizacion: raw.FechaAutorizacion,
    fechaPaseSalida: raw.FechaPaseSalida,
    patronId: raw.PatronId,
    excepcionAA: raw.ExcepcionAA,
    gestion: raw.Gestion,
    recintoId: raw.RecintoId,
    nroDui: raw.NroDUI,
  };
}

async function procesarPendiente({ operacionId, usuario, deps = {} }) {
  const opId = Number.parseInt(operacionId, 10);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw new TransbelExcepcionError("operacionId invalido", 400);
  }

  const d = {
    listPendientes,
    findOperacionEvents: transbelSync.findOperacionEvents,
    getSyncState: transbelSync.getSyncState,
    sendToWorkato: transbelSync.sendToWorkato,
    saveResult: transbelSync.saveResult,
    scrapeOperacion: clickBackfill.scrapeOperacion,
    finalizarExcepcion,
    recordAudit,
    ...deps,
  };

  let row = null;
  let events = null;
  let scrape = null;
  let esAnticipada = false;

  try {
    const pendientes = await d.listPendientes();
    row = pendientes.find((p) => p.operacionId === opId);
    if (!row) {
      throw new TransbelExcepcionError(
        "La operacion no figura en excepciones pendientes",
        404
      );
    }
    esAnticipada = isAnticipada(row.patronId);
    if (requiereExcepcion(row.requiereEx, row.excepcionId)) {
      throw new TransbelExcepcionError(
        "Debe asignar una excepcion antes de procesar (RequiereEx = SI)",
        409
      );
    }

    let raw = await d.findOperacionEvents(opId);
    if (!raw) {
      throw new TransbelExcepcionError("Operacion no encontrada", 404);
    }
    events = normalizeEvents(raw);
    if (events.patronId != null) {
      esAnticipada = isAnticipada(events.patronId);
    }

    if (!events.fechaCanal) {
      const result = await d.scrapeOperacion({
        OperacionId: events.OperacionId,
        Gestion: events.gestion,
        RecintoId: events.recintoId,
        NroDUI: events.nroDui,
      });
      scrape = result;
      if (!result || !result.ok) {
        throw new TransbelExcepcionError(
          "No se pudo completar el canal desde el CLICK: " +
            ((result && result.error) || "error desconocido"),
          502
        );
      }
      raw = await d.findOperacionEvents(opId);
      events = normalizeEvents(raw);
      if (events && events.patronId != null) {
        esAnticipada = isAnticipada(events.patronId);
      }
      if (!events || !events.fechaCanal) {
        throw new TransbelExcepcionError(
          "El CLICK no devolvio el canal; la operacion queda pendiente",
          409
        );
      }
    }

    const reasons = eventPendingReasons(events);
    if (reasons.length) {
      throw new TransbelExcepcionError(
        "Datos incompletos: " + reasons.join(" · "),
        409
      );
    }

    const record = buildTransbelRecord(events);

    const sync = await d.getSyncState(opId);
    let yaEnviado = false;
    if (sync.enviado) {
      yaEnviado = true;
    } else {
      await d.sendToWorkato([record]);
      await d.saveResult(opId, record.ENTREGA, record, "enviado", null);
    }

    const finalizado = await d.finalizarExcepcion({
      operacionId: opId,
      diferencia: row.diferencia,
      excepcionId: row.excepcionId,
      usuario,
    });

    await d.recordAudit({
      operacionId: opId,
      excepcionId: row.excepcionId,
      accion: "sincronizar",
      resultado: "ok",
      estadoId: finalizado.estadoId,
      usuario,
      payload: { record, yaEnviado, scrape },
    });

    return {
      operacionId: opId,
      estadoId: finalizado.estadoId,
      finalizado: finalizado.finalizado,
      yaFinalizado: finalizado.yaFinalizado,
      esAnticipada,
      enviado: true,
      yaEnviado,
      scrape: scrape
        ? { ok: Boolean(scrape.ok), canal: events.canal || null }
        : null,
    };
  } catch (err) {
    await d.recordAudit({
      operacionId: opId,
      excepcionId: row ? row.excepcionId : null,
      accion: "sincronizar",
      resultado: "error",
      usuario,
      motivo: err.message,
      payload: buildAuditPayload({
        operacionId: opId,
        accion: "sincronizar",
        motivo: err.message,
      }),
    });
    if (err instanceof TransbelExcepcionError) throw err;
    throw new TransbelExcepcionError(
      "Error al sincronizar la operacion: " + err.message,
      500
    );
  }
}

async function validarOperacionTransbel(opId) {
  const poolSql = await getPool();
  const req = poolSql.request();
  req.input("operacionId", sql.Int, opId);
  const res = await req.query(
    "SELECT TOP 1 ClienteId FROM dbo.CME_Operacion WITH(NOLOCK) WHERE OperacionId = @operacionId"
  );
  if (res.recordset.length === 0) {
    throw new TransbelExcepcionError("Operacion no encontrada", 404);
  }
  if (Number(res.recordset[0].ClienteId) !== CLIENTE_ID) {
    throw new TransbelExcepcionError(
      "La operacion no pertenece al cliente Transbel",
      400
    );
  }
}

async function ignorarPendiente({ operacionId, usuario, motivo }) {
  const opId = Number.parseInt(operacionId, 10);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw new TransbelExcepcionError("operacionId invalido", 400);
  }
  const texto = motivo == null ? "" : String(motivo).trim();

  try {
    await validarOperacionTransbel(opId);
    await ignorar({
      operacionId: opId,
      usuario,
      motivo: texto || null,
    });
    await recordAudit({
      operacionId: opId,
      accion: "ignorar",
      resultado: "ok",
      usuario,
      motivo: texto || "Ignorado manualmente desde Hermes",
      payload: { motivo: texto || null },
    });
    return { operacionId: opId, ignorado: true };
  } catch (err) {
    await recordAudit({
      operacionId: opId,
      accion: "ignorar",
      resultado: "error",
      usuario,
      motivo: err.message,
      payload: buildAuditPayload({
        operacionId: opId,
        accion: "ignorar",
        motivo: err.message,
      }),
    });
    if (err instanceof TransbelExcepcionError) throw err;
    throw new TransbelExcepcionError(
      "Error al ignorar la operacion: " + err.message,
      500
    );
  }
}

async function restaurarPendiente({ operacionId, usuario }) {
  const opId = Number.parseInt(operacionId, 10);
  if (!Number.isInteger(opId) || opId <= 0) {
    throw new TransbelExcepcionError("operacionId invalido", 400);
  }

  try {
    const restaurado = await restaurar({ operacionId: opId });
    await recordAudit({
      operacionId: opId,
      accion: "restaurar",
      resultado: "ok",
      usuario,
      payload: { restaurado },
    });
    return { operacionId: opId, restaurado };
  } catch (err) {
    await recordAudit({
      operacionId: opId,
      accion: "restaurar",
      resultado: "error",
      usuario,
      motivo: err.message,
      payload: buildAuditPayload({
        operacionId: opId,
        accion: "restaurar",
        motivo: err.message,
      }),
    });
    if (err instanceof TransbelExcepcionError) throw err;
    throw new TransbelExcepcionError(
      "Error al restaurar la operacion: " + err.message,
      500
    );
  }
}

module.exports = {
  listPendientes,
  listPendientesConIgnorados,
  listIgnorados,
  listHistorial,
  getCatalogo,
  asignarExcepcion,
  actualizarReferencia,
  ignorarPendiente,
  restaurarPendiente,
  finalizarExcepcion,
  procesarPendiente,
  recordAudit,
  CLIENTE_ID,
};
