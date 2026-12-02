const {
  isValidReferenciaCliente,
  isAnticipada,
} = require("./transbel_excepciones_core");

function cleanReferencia(value) {
  return value == null ? "" : String(value).replace(/\s+/g, " ").trim();
}

const CLICK_REASON_MARKERS = [
  "Sin datos de CLICK",
  "Sin fecha de aceptación de declaración",
  "Sin fecha de pago de tributos",
  "Sin fecha de canal/levante",
];

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function fmtDate(value) {
  if (!value) return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

function isCanalVerde(value) {
  return normalizeText(value).toUpperCase().includes("VERDE");
}

function pendingReason(op) {
  const reasons = [];
  const referencia = cleanReferencia(op.ReferenciaCliente);
  if (!referencia) {
    reasons.push("Sin referencia de cliente (ENTREGA)");
  } else if (!isValidReferenciaCliente(referencia)) {
    reasons.push("Referencia de cliente inválida (debe ser 180XXXXXX)");
  }
  if (!op.NroRegistro) {
    reasons.push("Sin datos de CLICK (checkpoints)");
  } else {
    if (!op.FechaValidacion) reasons.push("Sin fecha de aceptación de declaración");
    if (!op.PagoTributos) reasons.push("Sin fecha de pago de tributos");
    if (!op.FechaLevante) reasons.push("Sin fecha de canal/levante");
  }
  return reasons;
}

/**
 * Motivos por los que una operación pendiente no puede armarse con los eventos
 * del CLICK. `op` usa los nombres del query de eventos (FechaValidacion,
 * PagoTributos, FechaCanal, Imagen, FechaAutorizacion, FechaPaseSalida).
 */
function eventPendingReasons(op) {
  const reasons = [];
  const referencia = cleanReferencia(op.referenciaCliente);
  if (!referencia) {
    reasons.push("Sin referencia de cliente (ENTREGA)");
  } else if (!isValidReferenciaCliente(referencia)) {
    reasons.push("Referencia de cliente inválida (debe ser 180XXXXXX)");
  }
  if (!op.fechaValidacion) {
    reasons.push("Sin fecha de aceptación de declaración");
  }
  if (!op.pagoTributos) {
    reasons.push("Sin fecha de pago de tributos");
  }

  if (!op.fechaCanal) {
    reasons.push(
      op.NroRegistro ? "Sin fecha de canal/levante" : "Sin datos de CLICK (checkpoints)"
    );
  } else if (!isCanalVerde(op.canal)) {
    if (isAnticipada(op.patronId)) {
      if (!op.fechaPaseSalida) reasons.push("Sin fecha de pase de salida");
    } else if (!op.fechaAutorizacion) {
      reasons.push("Sin fecha de autorización de levante");
    }
  }
  return reasons;
}

/**
 * Arma el registro TransbelData con el mapping normal vs anticipada.
 * `op` acepta los nombres de los eventos del CLICK.
 */
function buildTransbelRecord(op) {
  const verde = isCanalVerde(op.canal);
  const fetlaa = verde
    ? op.fechaCanal
    : isAnticipada(op.patronId)
      ? op.fechaPaseSalida
      : op.fechaAutorizacion;

  return {
    ENTREGA: cleanReferencia(op.referenciaCliente),
    FLIBER: fmtDate(op.fechaValidacion),
    FULTDOC: fmtDate(op.fechaValidacion),
    FNACIONAL: fmtDate(op.pagoTributos),
    FETLAA: fmtDate(fetlaa),
    CODEXC_AA: op.excepcionAA || "",
    FETL_TL: "",
    FENTCDP: "",
    CODEXC_TL: "",
  };
}

function isClickRelatedMotivo(motivo) {
  const text = normalizeText(motivo);
  return CLICK_REASON_MARKERS.some((marker) =>
    text.includes(normalizeText(marker))
  );
}

function splitIgnorados(rows, ignoredIds) {
  const ids =
    ignoredIds instanceof Set
      ? ignoredIds
      : new Set(
          (Array.isArray(ignoredIds) ? ignoredIds : []).map((n) =>
            Number.parseInt(n, 10)
          )
        );
  const pendientes = [];
  const ignorados = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (ids.has(row.operacionId)) ignorados.push(row);
    else pendientes.push(row);
  }
  return { pendientes, ignorados };
}

function selectProcessablePendientes(pendientes, operacionIds) {
  const ids = new Set(
    (Array.isArray(operacionIds) ? operacionIds : [])
      .map((n) => Number.parseInt(n, 10))
      .filter((n) => Number.isInteger(n) && n > 0)
  );
  return (Array.isArray(pendientes) ? pendientes : [])
    .filter((p) => !p.completo && ids.has(p.operacionId))
    .map((p) => {
      const motivos = Array.isArray(p.motivos)
        ? p.motivos
        : p.motivo
          ? String(p.motivo)
              .split(" · ")
              .map((s) => s.trim())
              .filter(Boolean)
          : pendingReason(p);
      return {
        ...p,
        motivos,
        procesable: motivos.some(isClickRelatedMotivo),
      };
    });
}

module.exports = {
  cleanReferencia,
  normalizeText,
  fmtDate,
  isCanalVerde,
  pendingReason,
  eventPendingReasons,
  buildTransbelRecord,
  isClickRelatedMotivo,
  splitIgnorados,
  selectProcessablePendientes,
};
