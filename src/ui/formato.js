'use strict';
// Formatos de pantalla y documentos para imprimir.

const fmtPesos = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
const fmtNumero = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 3 });

function pesos(n) {
  return fmtPesos.format(Math.round(Number(n) || 0));
}

function cantidad(n) {
  return fmtNumero.format(Number(n) || 0);
}

// "$1.990" o "1990" -> 1990
function leerPesos(texto) {
  const limpio = String(texto ?? '').replace(/[^\d-]/g, '');
  return limpio === '' || limpio === '-' ? 0 : parseInt(limpio, 10);
}

// "1,5" o "1.5" -> 1.5
function leerCantidad(texto) {
  const t = String(texto ?? '').trim().replace(',', '.');
  return t === '' ? NaN : Number(t);
}

function esc(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// "2026-12-14T15:04:05" -> "14-12-2026 15:04"
function fechaHora(iso) {
  if (!iso) return '';
  const [f, h = ''] = iso.split('T');
  const [a, m, d] = f.split('-');
  return `${d}-${m}-${a} ${h.slice(0, 5)}`.trim();
}

function fecha(iso) {
  if (!iso) return '';
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}-${m}-${a}`;
}

function hoyISO(desplazamientoDias = 0) {
  const d = new Date();
  d.setDate(d.getDate() + desplazamientoDias);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const NOMBRE_MEDIO = { efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito', transferencia: 'Transferencia' };

const ESTILO_DOC = `
  <style>
    body { font-family: "Segoe UI", Arial, sans-serif; font-size: 12px; color: #000; margin: 0; }
    .doc { width: 72mm; padding: 4mm; }
    .doc.ancho { width: auto; padding: 10mm; font-size: 11px; }
    h1 { font-size: 15px; text-align: center; margin: 0 0 2px; }
    .centro { text-align: center; }
    .chico { font-size: 10px; }
    table { width: 100%; border-collapse: collapse; }
    td, th { padding: 2px 0; vertical-align: top; text-align: left; }
    th { border-bottom: 1px solid #000; }
    .doc.ancho td, .doc.ancho th { padding: 3px 6px; border-bottom: 1px solid #ddd; }
    .der { text-align: right; white-space: nowrap; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
    .total { font-size: 16px; font-weight: bold; }
    .aviso { border: 1px solid #000; padding: 3px; text-align: center; font-size: 10px; margin-top: 6px; }
  </style>`;

function encabezado(cfg) {
  return `
    <h1>${esc(cfg.nombre_negocio)}</h1>
    ${cfg.rut ? `<div class="centro chico">RUT ${esc(cfg.rut)}</div>` : ''}
    ${cfg.direccion ? `<div class="centro chico">${esc(cfg.direccion)}</div>` : ''}
    ${cfg.telefono ? `<div class="centro chico">Tel. ${esc(cfg.telefono)}</div>` : ''}`;
}

function documentoVenta(venta, cfg) {
  const filas = venta.items
    .map(
      (it) => `<tr><td colspan="2">${esc(it.nombre)}</td></tr>
       <tr><td class="chico">${cantidad(it.cantidad)} x ${pesos(it.precio)}</td><td class="der">${pesos(it.subtotal)}</td></tr>`
    )
    .join('');
  const pago =
    venta.medio_pago === 'efectivo'
      ? `<tr><td>Efectivo</td><td class="der">${pesos(venta.pago_con)}</td></tr>
         <tr><td>Vuelto</td><td class="der">${pesos(venta.vuelto)}</td></tr>`
      : `<tr><td>${NOMBRE_MEDIO[venta.medio_pago]}</td><td class="der">${pesos(venta.total)}</td></tr>`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${ESTILO_DOC}</head><body><div class="doc">
    ${encabezado(cfg)}
    <hr>
    <div>Venta N° ${venta.id}${venta.anulada ? ' — ANULADA' : ''}</div>
    <div>${fechaHora(venta.fecha)}</div>
    ${venta.cajero ? `<div>Atendió: ${esc(venta.cajero)}</div>` : ''}
    <hr>
    <table>${filas}</table>
    <hr>
    <table>
      <tr class="total"><td>TOTAL</td><td class="der">${pesos(venta.total)}</td></tr>
      ${pago}
    </table>
    <hr>
    <div class="centro">${esc(cfg.mensaje_comprobante)}</div>
    <div class="aviso">Comprobante interno de venta.<br>No válido como boleta.</div>
  </div></body></html>`;
}

function documentoCierre(resumen, cfg) {
  const c = resumen.caja;
  const filas = Object.entries(resumen.porMedio)
    .map(([m, v]) => `<tr><td>${NOMBRE_MEDIO[m]} (${v.cantidad})</td><td class="der">${pesos(v.total)}</td></tr>`)
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${ESTILO_DOC}</head><body><div class="doc">
    ${encabezado(cfg)}
    <hr>
    <div class="centro"><strong>CIERRE DE CAJA N° ${c.id}</strong></div>
    <div>Apertura: ${fechaHora(c.apertura)}</div>
    <div>Cierre: ${fechaHora(c.cierre)}</div>
    ${c.nombre_apertura ? `<div>Abrió: ${esc(c.nombre_apertura)}</div>` : ''}
    ${c.nombre_cierre ? `<div>Cerró: ${esc(c.nombre_cierre)}</div>` : ''}
    <hr>
    <table>
      ${filas}
      <tr class="total"><td>TOTAL VENTAS (${resumen.cantidadVentas})</td><td class="der">${pesos(resumen.totalVentas)}</td></tr>
    </table>
    <hr>
    <table>
      <tr><td>Monto inicial</td><td class="der">${pesos(c.monto_inicial)}</td></tr>
      <tr><td>+ Ventas en efectivo</td><td class="der">${pesos(resumen.porMedio.efectivo.total)}</td></tr>
      <tr><td><strong>Efectivo esperado</strong></td><td class="der"><strong>${pesos(resumen.efectivoEsperado)}</strong></td></tr>
      <tr><td>Efectivo contado</td><td class="der">${pesos(c.efectivo_contado)}</td></tr>
      <tr><td><strong>Diferencia</strong></td><td class="der"><strong>${pesos(resumen.diferencia)}</strong></td></tr>
    </table>
    ${resumen.anuladas.cantidad ? `<hr><div>Ventas anuladas: ${resumen.anuladas.cantidad} (${pesos(resumen.anuladas.total)})</div>` : ''}
    ${tablaCajeros(resumen.porCajero)}
    ${tablaProductos(resumen.productos)}
    ${c.notas ? `<hr><div>Notas: ${esc(c.notas)}</div>` : ''}
  </div></body></html>`;
}

function tablaCajeros(lista) {
  if (!lista || !lista.length) return '';
  return `<hr><div><strong>Ventas por cajero</strong></div><table>${lista
    .map((u) => `<tr><td>${esc(u.nombre)} (${u.cantidad})</td><td class="der">${pesos(u.total)}</td></tr>`)
    .join('')}</table>`;
}

function tablaProductos(lista) {
  if (!lista || !lista.length) return '';
  return `<hr><div><strong>Productos vendidos</strong></div><table>${lista
    .map((p) => `<tr><td>${cantidad(p.cantidad)} x ${esc(p.nombre)}</td><td class="der">${pesos(p.total)}</td></tr>`)
    .join('')}</table>`;
}

// Resumen de lo vendido en un día (todas las cajas del día).
function documentoDia(r, cfg) {
  const filas = Object.entries(r.porMedio)
    .map(([m, v]) => `<tr><td>${NOMBRE_MEDIO[m]} (${v.cantidad})</td><td class="der">${pesos(v.total)}</td></tr>`)
    .join('');
  const cajeros = {};
  for (const v of r.ventas.filter((x) => !x.anulada)) {
    const n = v.cajero || '(sin usuario)';
    cajeros[n] = cajeros[n] || { nombre: n, cantidad: 0, total: 0 };
    cajeros[n].cantidad++;
    cajeros[n].total += v.total;
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${ESTILO_DOC}</head><body><div class="doc">
    ${encabezado(cfg)}
    <hr>
    <div class="centro"><strong>VENTAS DEL DÍA ${fecha(r.dia)}</strong></div>
    <div class="chico">Impreso: ${fechaHora(new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19))}</div>
    <hr>
    <table>
      ${filas}
      <tr class="total"><td>TOTAL (${r.cantidadVentas})</td><td class="der">${pesos(r.totalVentas)}</td></tr>
    </table>
    ${r.anuladas.cantidad ? `<hr><div>Ventas anuladas: ${r.anuladas.cantidad} (${pesos(r.anuladas.total)})</div>` : ''}
    ${tablaCajeros(Object.values(cajeros))}
    ${tablaProductos(r.productos)}
  </div></body></html>`;
}

function documentoTabla(titulo, subtitulo, columnas, filas, cfg) {
  const th = columnas.map((c) => `<th class="${c.num ? 'der' : ''}">${esc(c.titulo)}</th>`).join('');
  const tr = filas
    .map((f) => `<tr>${columnas.map((c) => `<td class="${c.num ? 'der' : ''}">${esc(c.texto(f))}</td>`).join('')}</tr>`)
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${ESTILO_DOC}</head><body><div class="doc ancho">
    <h1>${esc(cfg.nombre_negocio)}</h1>
    <div class="centro"><strong>${esc(titulo)}</strong></div>
    <div class="centro chico">${esc(subtitulo)}</div>
    <br><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>
  </div></body></html>`;
}

function csv(columnas, filas) {
  const celda = (v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lineas = [columnas.map((c) => celda(c.titulo)).join(';')];
  for (const f of filas) lineas.push(columnas.map((c) => celda(c.csv ? c.csv(f) : c.texto(f))).join(';'));
  return lineas.join('\r\n');
}
