const ExcelJS = require("exceljs");

const MONTH_NAMES = [
  "ENERO",
  "FEBRERO",
  "MARZO",
  "ABRIL",
  "MAYO",
  "JUNIO",
  "JULIO",
  "AGOSTO",
  "SEPTIEMBRE",
  "OCTUBRE",
  "NOVIEMBRE",
  "DICIEMBRE",
];

const WEEKDAY_LETTERS = ["D", "L", "M", "M", "J", "V", "S"];
const DAY_COL_START = 2;
const DAY_COL_END = 32;
const OBS_COL = 33;
const LEGEND_COL = 37;
const MIN_DATA_ROWS = 4;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
}

function datePart(value) {
  return String(value || "").slice(0, 10);
}

function formatearDias(value) {
  const dias = Number(value) || 0;
  return Number.isInteger(dias) ? String(dias) : dias.toFixed(1).replace(/\.0$/, "");
}

function etiquetaBloque(bloque) {
  const nombre = String(bloque.nombre || `Usuario ${bloque.usuarioId}`).trim().toUpperCase();
  const nota = String(bloque.notas || "").trim();
  const base = `${nombre} (${formatearDias(bloque.diasPlanificados)} DÍAS)`;
  return nota ? `${base} - ${nota}` : base;
}

function asignarCarriles(segmentos) {
  const lanes = [];
  const ordenados = segmentos
    .slice()
    .sort(
      (a, b) =>
        a.startDay - b.startDay ||
        b.endDay - a.endDay ||
        a.label.localeCompare(b.label, "es")
    );

  for (const segmento of ordenados) {
    let lane = lanes.findIndex((endDay) => endDay < segmento.startDay);
    if (lane === -1) {
      lane = lanes.length;
      lanes.push(segmento.endDay);
    } else {
      lanes[lane] = segmento.endDay;
    }
    segmento.lane = lane;
  }

  return {
    segments: ordenados,
    dataRows: Math.max(MIN_DATA_ROWS, lanes.length),
  };
}

function construirLayout(gestion, bloques = []) {
  const year = Number(gestion);
  const months = MONTH_NAMES.map((name, index) => ({
    month: index + 1,
    name,
    segments: [],
  }));

  for (const bloque of bloques) {
    const fechaDesde = datePart(bloque.fechaDesde);
    const fechaHasta = datePart(bloque.fechaHasta);
    if (!fechaDesde || !fechaHasta || fechaHasta < fechaDesde) continue;
    if (Number(bloque.diasPlanificados) <= 0) continue;
    if (Number(fechaDesde.slice(0, 4)) !== year) continue;

    const gestionDesde = `${year}-01-01`;
    const gestionHasta = `${year}-12-31`;
    if (fechaHasta < gestionDesde || fechaDesde > gestionHasta) continue;

    const label = etiquetaBloque(bloque);
    for (const month of months) {
      const dim = daysInMonth(year, month.month);
      const monthStart = `${year}-${pad2(month.month)}-01`;
      const monthEnd = `${year}-${pad2(month.month)}-${pad2(dim)}`;
      if (fechaHasta < monthStart || fechaDesde > monthEnd) continue;

      const startDate = fechaDesde > monthStart ? fechaDesde : monthStart;
      const endDate = fechaHasta < monthEnd ? fechaHasta : monthEnd;
      month.segments.push({
        bloque,
        startDay: Number(startDate.slice(8, 10)),
        endDay: Number(endDate.slice(8, 10)),
        label,
        lane: 0,
      });
    }
  }

  for (const month of months) {
    Object.assign(month, asignarCarriles(month.segments));
  }

  return { gestion: year, months };
}

function toArgb(value, fallback = "FF64748B") {
  const raw = String(value || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return `FF${raw.slice(1).toUpperCase()}`;
  if (/^[0-9a-f]{6}$/i.test(raw)) return `FF${raw.toUpperCase()}`;
  if (/^[0-9a-f]{8}$/i.test(raw)) return raw.toUpperCase();
  return fallback;
}

function textColorForArgb(argb) {
  const raw = String(argb || "").slice(-6);
  if (!/^[0-9a-f]{6}$/i.test(raw)) return "FFFFFFFF";
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "FF0F172A" : "FFFFFFFF";
}

function fill(argb) {
  return { type: "pattern", pattern: "solid", fgColor: { argb } };
}

function border() {
  return {
    top: { style: "thin", color: { argb: "FFB7B7B7" } },
    left: { style: "thin", color: { argb: "FFB7B7B7" } },
    bottom: { style: "thin", color: { argb: "FFB7B7B7" } },
    right: { style: "thin", color: { argb: "FFB7B7B7" } },
  };
}

function aplicarBorde(worksheet, row, colStart, colEnd, rowEnd = row) {
  for (let r = row; r <= rowEnd; r++) {
    for (let c = colStart; c <= colEnd; c++) {
      worksheet.getCell(r, c).border = border();
    }
  }
}

function construirWorkbook(gestion, layout, categorias = []) {
  const year = Number(gestion);
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Hermes";
  workbook.created = new Date();

  const worksheet = workbook.addWorksheet(`CRONOGRAMA VACACIONES ${year}`, {
    views: [{ showGridLines: false }],
  });

  worksheet.getColumn(1).width = 14.3;
  for (let col = DAY_COL_START; col <= DAY_COL_END; col++) {
    worksheet.getColumn(col).width = 5;
  }
  worksheet.getColumn(OBS_COL).width = 19.6;
  worksheet.getColumn(LEGEND_COL).width = 20.7;

  worksheet.mergeCells(1, 1, 1, DAY_COL_END);
  const title = worksheet.getCell(1, 1);
  title.value = `VACACIONES DEL PERSONAL - GESTION ${year}`;
  title.font = { name: "Arial", size: 20, bold: true, color: { argb: "FF1F2937" } };
  title.fill = fill("FFD9E2F3");
  title.alignment = { horizontal: "center", vertical: "middle" };
  aplicarBorde(worksheet, 1, 1, DAY_COL_END);
  worksheet.getRow(1).height = 29.25;

  worksheet.mergeCells(1, OBS_COL, 2, OBS_COL);
  const obs = worksheet.getCell(1, OBS_COL);
  obs.value = "OBSERVACIONES";
  obs.font = { name: "Arial Black", size: 9, bold: true };
  obs.fill = fill("FFE7E6E6");
  obs.alignment = { horizontal: "center", vertical: "middle" };
  aplicarBorde(worksheet, 1, OBS_COL, OBS_COL, 2);

  for (let day = 1; day <= 31; day++) {
    const cell = worksheet.getCell(2, DAY_COL_START + day - 1);
    cell.value = day;
    cell.font = { name: "Arial Black", size: 10, bold: true };
    cell.alignment = { horizontal: "center", vertical: "middle" };
    cell.border = border();
  }
  worksheet.getRow(2).height = 21;

  const legendTitle = worksheet.getCell(3, LEGEND_COL);
  legendTitle.value = "CATEGORÍAS";
  legendTitle.font = { name: "Arial Black", size: 9, bold: true, color: { argb: "FFFF0000" } };
  legendTitle.alignment = { horizontal: "left", vertical: "middle" };

  categorias
    .filter((categoria) => categoria.activo !== false)
    .forEach((categoria, index) => {
      const argb = toArgb(categoria.color);
      const cell = worksheet.getCell(4 + index, LEGEND_COL);
      cell.value = categoria.nombre;
      cell.fill = fill(argb);
      cell.font = {
        name: "Arial Black",
        size: 9,
        bold: true,
        color: { argb: textColorForArgb(argb) },
      };
      cell.alignment = { horizontal: "left", vertical: "middle" };
      cell.border = border();
    });

  let row = 3;
  for (const month of layout.months) {
    const headerRow = row;
    const lastDataRow = headerRow + month.dataRows;
    const dim = daysInMonth(year, month.month);

    worksheet.mergeCells(headerRow, 1, lastDataRow, 1);
    const monthCell = worksheet.getCell(headerRow, 1);
    monthCell.value = month.name;
    monthCell.font = { name: "Arial Black", size: 10, bold: true };
    monthCell.fill = fill("FFE7E6E6");
    monthCell.alignment = { horizontal: "center", vertical: "middle" };
    aplicarBorde(worksheet, headerRow, 1, 1, lastDataRow);

    for (let day = 1; day <= 31; day++) {
      const cell = worksheet.getCell(headerRow, DAY_COL_START + day - 1);
      if (day <= dim) {
        const weekday = new Date(Date.UTC(year, month.month - 1, day)).getUTCDay();
        cell.value = WEEKDAY_LETTERS[weekday];
        cell.font = {
          name: "Arial Black",
          size: 10,
          bold: true,
          color: { argb: weekday === 0 ? "FF002060" : "FFFF0000" },
        };
      }
      cell.fill = fill("FFF2F2F2");
      cell.alignment = { horizontal: "center", vertical: "middle" };
      cell.border = border();
    }
    worksheet.getRow(headerRow).height = 23.25;

    for (let lane = 0; lane < month.dataRows; lane++) {
      const dataRow = headerRow + 1 + lane;
      for (let day = 1; day <= 31; day++) {
        const cell = worksheet.getCell(dataRow, DAY_COL_START + day - 1);
        cell.border = border();
      }
      worksheet.getRow(dataRow).height = 23.25;
    }

    for (const segment of month.segments) {
      const dataRow = headerRow + 1 + segment.lane;
      const startCol = DAY_COL_START + segment.startDay - 1;
      const endCol = DAY_COL_START + segment.endDay - 1;
      if (endCol > startCol) {
        worksheet.mergeCells(dataRow, startCol, dataRow, endCol);
      }
      const argb = toArgb(segment.bloque.categoriaColor);
      const cell = worksheet.getCell(dataRow, startCol);
      cell.value = segment.label;
      cell.fill = fill(argb);
      cell.font = {
        name: "Arial Black",
        size: segment.label.length > 52 ? 8 : segment.label.length > 34 ? 9 : 10,
        bold: true,
        color: { argb: textColorForArgb(argb) },
      };
      cell.alignment = {
        horizontal: "center",
        vertical: "middle",
        shrinkToFit: true,
      };
      aplicarBorde(worksheet, dataRow, startCol, endCol);
    }

    row = lastDataRow + 1;
  }

  const lastRow = Math.max(row - 1, 3);
  worksheet.pageSetup.paperSize = 9;
  worksheet.pageSetup.orientation = "portrait";
  worksheet.pageSetup.scale = 55;
  worksheet.pageSetup.fitToPage = false;
  worksheet.pageSetup.horizontalCentered = true;
  worksheet.pageSetup.margins = {
    left: 0.39,
    right: 0.31,
    top: 0.35,
    bottom: 0.35,
    header: 0.31,
    footer: 0.31,
  };
  worksheet.pageSetup.printArea = `A1:AK${lastRow}`;

  return workbook;
}

async function generarExcelCronograma(gestion) {
  const { getCronograma } = require("./vacaciones");
  const data = await getCronograma(gestion);
  const activos = new Set(data.funcionarios.map((funcionario) => Number(funcionario.usuarioId)));
  const bloques = data.bloques.filter(
    (bloque) =>
      activos.has(Number(bloque.usuarioId)) && Number(bloque.diasPlanificados) > 0
  );
  const layout = construirLayout(data.gestion, bloques);
  const workbook = construirWorkbook(data.gestion, layout, data.categorias || []);
  const buffer = await workbook.xlsx.writeBuffer();

  return {
    buffer,
    filename: `CRONOGRAMA VACACIONES ${data.gestion}.xlsx`,
  };
}

module.exports = {
  construirLayout,
  construirWorkbook,
  etiquetaBloque,
  formatearDias,
  generarExcelCronograma,
};
