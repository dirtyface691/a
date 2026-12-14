'use strict';
/* global pesos, cantidad, leerPesos, leerCantidad, esc, fechaHora, fecha, hoyISO, NOMBRE_MEDIO,
   documentoVenta, documentoCierre, documentoTabla, documentoDia, csv */

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------
async function llamar(metodo, ...args) {
  const r = await window.caja.bd(metodo, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.valor;
}

// Para las funciones del proceso principal que no pasan por la base (caja, ventas, sesión).
async function pedir(fn, ...args) {
  const r = await fn(...args);
  if (!r.ok) throw new Error(r.error);
  return r.valor;
}

const NOMBRE_ROL = { admin: 'Administrador', cajero: 'Cajero' };
let usuario = null;
const esAdmin = () => !!usuario && usuario.rol === 'admin';

let temporizadorAviso = null;
function aviso(mensaje, tipo = '') {
  const el = $('#aviso');
  el.textContent = mensaje;
  el.className = `aviso ${tipo}`;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => (el.hidden = true), tipo === 'error' ? 6000 : 3000);
}

function error(e) {
  aviso(e && e.message ? e.message : String(e), 'error');
}

let config = {};
async function cargarConfig() {
  config = await llamar('obtenerConfig');
}

async function imprimir(html) {
  const r = await window.caja.imprimir(html);
  if (!r.ok && r.error !== 'cancelled') aviso(`No se imprimió: ${r.error}`, 'error');
  return r.ok;
}

// "Polera" + "M azul" -> "Polera M azul"
function nombreProducto(p) {
  return p.variante ? `${p.nombre} ${p.variante}` : p.nombre;
}

const UNIDAD = { un: '', kg: 'kg', lt: 'lt', mt: 'mt' };
const esGranel = (p) => !!p.unidad && p.unidad !== 'un';
const conUnidad = (n, p) => `${cantidad(n)}${p && UNIDAD[p.unidad] ? ` ${UNIDAD[p.unidad]}` : ''}`;

function claseStock(p) {
  if (p.stock < 0) return 'negativo';
  if (p.stock <= p.stock_minimo) return 'bajo-stock';
  return '';
}

function mostrarDetalle(html, botones = []) {
  $('#det-contenido').innerHTML = html;
  const acciones = $('#det-acciones');
  acciones.innerHTML = '';
  for (const b of [...botones, { texto: 'Cerrar', clase: 'secundario', accion: () => {} }]) {
    const btn = document.createElement('button');
    btn.textContent = b.texto;
    btn.className = b.clase || 'secundario';
    btn.addEventListener('click', async () => {
      const mantener = await b.accion();
      if (!mantener) $('#dlg-detalle').close();
    });
    acciones.appendChild(btn);
  }
  $('#dlg-detalle').showModal();
}

// ------------------------------------------------------------------
// Buscador de productos con sugerencias (sirve para venta, entradas y ajustes)
// ------------------------------------------------------------------
function crearBuscador(input, lista, alElegir, { conCantidad = false } = {}) {
  let resultados = [];
  let marcado = -1;
  let temporizador = null;
  let consulta = 0;

  function cerrar() {
    lista.hidden = true;
    resultados = [];
    marcado = -1;
  }

  function dibujar() {
    lista.innerHTML = resultados
      .map(
        (p, i) => `<li data-i="${i}" class="${i === marcado ? 'marcada' : ''}">
          <span>${esc(nombreProducto(p))}</span>
          <span class="detalle">${esc(p.codigo || 's/código')} · ${pesos(p.precio)}${esGranel(p) ? `/${UNIDAD[p.unidad]}` : ''} · stock <span class="${claseStock(p)}">${conUnidad(p.stock, p)}</span></span>
        </li>`
      )
      .join('');
    lista.hidden = resultados.length === 0;
  }

  function separar(texto) {
    const m = conCantidad && texto.match(/^\s*(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
    return m ? { cant: leerCantidad(m[1]), texto: m[2].trim(), explicita: true } : { cant: 1, texto: texto.trim() };
  }

  async function buscar() {
    const { texto } = separar(input.value);
    const n = ++consulta;
    if (texto.length < 2) return cerrar();
    const r = await llamar('buscarProductos', texto, { limite: 30 });
    if (n !== consulta) return; // llegó una búsqueda más nueva
    resultados = r;
    marcado = r.length ? 0 : -1;
    dibujar();
  }

  function elegir(p, cant, explicita = false) {
    cerrar();
    input.value = '';
    alElegir(p, cant, explicita);
  }

  input.addEventListener('input', () => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => buscar().catch(error), 150);
  });

  input.addEventListener('keydown', async (e) => {
    if (e.key === 'ArrowDown' && resultados.length) {
      e.preventDefault();
      marcado = (marcado + 1) % resultados.length;
      dibujar();
    } else if (e.key === 'ArrowUp' && resultados.length) {
      e.preventDefault();
      marcado = (marcado - 1 + resultados.length) % resultados.length;
      dibujar();
    } else if (e.key === 'Escape' && !lista.hidden) {
      e.stopPropagation();
      cerrar();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(temporizador);
      const { cant, texto, explicita } = separar(input.value);
      if (!texto) return;
      try {
        // El lector de código de barras escribe el código y presiona Enter: primero se busca exacto.
        const exacto = await llamar('productoPorCodigo', texto);
        if (exacto) return elegir(exacto, cant, explicita);
        if (!resultados.length) await buscar();
        if (marcado >= 0 && resultados[marcado]) return elegir(resultados[marcado], cant, explicita);
        aviso(`No se encontró "${texto}"`, 'error');
        input.select();
      } catch (err) {
        error(err);
      }
    }
  });

  lista.addEventListener('mousedown', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    e.preventDefault();
    const { cant, explicita } = separar(input.value);
    elegir(resultados[Number(li.dataset.i)], cant, explicita);
    input.focus();
  });

  input.addEventListener('blur', () => setTimeout(cerrar, 150));
}

// ------------------------------------------------------------------
// Navegación
// ------------------------------------------------------------------
const alMostrar = {};
let vistaActual = 'vender';

function mostrarVista(nombre) {
  const boton = $(`#menu button[data-vista="${nombre}"]`);
  if (!usuario || (boton && boton.dataset.rol === 'admin' && !esAdmin())) return;
  vistaActual = nombre;
  for (const b of $$('#menu button')) b.classList.toggle('activo', b.dataset.vista === nombre);
  for (const v of $$('.vista')) v.classList.toggle('activa', v.id === `vista-${nombre}`);
  if (alMostrar[nombre]) alMostrar[nombre]().catch(error);
  actualizarAlertas().catch(() => {});
}

async function actualizarAlertas() {
  const btn = $('#alertas-btn');
  if (!esAdmin()) {
    btn.hidden = true;
    return;
  }
  const a = await llamar('alertas');
  btn.hidden = a.total === 0;
  btn.textContent = `⚠ ${a.total} ${a.total === 1 ? 'alerta' : 'alertas'}`;
  btn.title = `${a.stockBajo.length} con stock bajo · ${a.porVencer.length} por vencer`;
}

$('#menu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) mostrarVista(b.dataset.vista);
});

async function actualizarEstadoCaja() {
  const caja = await llamar('cajaAbierta');
  const el = $('#estado-caja');
  if (caja) {
    el.textContent = `Caja abierta · ${fechaHora(caja.apertura).slice(11)}`;
    el.title = `Caja abierta desde ${fechaHora(caja.apertura)}`;
    el.className = 'estado abierta';
  } else {
    el.textContent = 'Caja cerrada';
    el.className = 'estado cerrada';
  }
  return caja;
}

// ------------------------------------------------------------------
// VENDER
// ------------------------------------------------------------------
const venta = { items: [], medio: 'efectivo', ultimo: -1 };
const catalogo = { productos: [], categoria: '' };
const SIN_CATEGORIA = '\u0000sin';

function totalVenta() {
  return venta.items.reduce((s, it) => s + Math.round(it.cantidad * it.precio), 0);
}

function agregarAlCarrito(p, cant = 1) {
  if (!Number.isFinite(cant) || cant <= 0) return aviso('Cantidad no válida', 'error');
  let i = venta.items.findIndex((it) => it.producto.id === p.id);
  if (i >= 0) venta.items[i].cantidad = Math.round((venta.items[i].cantidad + cant) * 1000) / 1000;
  else i = venta.items.push({ producto: p, cantidad: cant, precio: p.precio }) - 1;
  venta.ultimo = i;
  const enCarrito = venta.items[i].cantidad;
  if (p.stock - enCarrito < 0) aviso(`Atención: "${nombreProducto(p)}" queda con stock ${cantidad(p.stock - enCarrito)}`, 'error');
  dibujarCarrito();
}

function cambiarCantidad(i, delta) {
  const it = venta.items[i];
  if (!it) return;
  const nueva = Math.round((it.cantidad + delta) * 1000) / 1000;
  if (nueva <= 0) {
    venta.items.splice(i, 1);
    venta.ultimo = -1;
  } else {
    it.cantidad = nueva;
    venta.ultimo = i;
  }
  dibujarCarrito();
}

function dibujarCarrito() {
  const ul = $('#v-carrito');
  ul.innerHTML = venta.items
    .map(
      (it, i) => `<li class="${i === venta.ultimo ? 'reciente' : ''}">
        <div class="pedido-nombre">${esc(nombreProducto(it.producto))}<span class="ayuda">${pesos(it.precio)} ${esGranel(it.producto) ? `por ${UNIDAD[it.producto.unidad]}` : 'c/u'}</span></div>
        <div class="pedido-cant">
          <button class="paso" data-menos="${i}" title="Uno menos">−</button>
          <input class="cant" data-i="${i}" value="${cantidad(it.cantidad)}">
          <button class="paso" data-mas="${i}" title="Uno más">+</button>
        </div>
        <strong class="pedido-subtotal">${pesos(it.cantidad * it.precio)}</strong>
        <button class="mini peligro" data-quitar="${i}" title="Quitar">✕</button>
      </li>`
    )
    .join('');
  const reciente = ul.querySelector('.reciente');
  if (reciente) reciente.scrollIntoView({ block: 'nearest' });
  $('#v-vacio').hidden = venta.items.length > 0;
  const total = totalVenta();
  $('#v-total').textContent = pesos(total);
  const unidades = venta.items.reduce((s, it) => s + it.cantidad, 0);
  $('#v-items').textContent = `${cantidad(unidades)} ${unidades === 1 ? 'producto' : 'productos'}`;
  dibujarBilletes(total);
  calcularVuelto();
  marcarBotones();
}

// ---------- botones de productos por categoría ----------
function claseCategoria(nombre) {
  let h = 0;
  for (const ch of nombre) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return nombre ? `cat-${h % 8}` : 'cat-sin';
}

async function cargarCatalogo() {
  catalogo.productos = await llamar('productosParaVenta');
  dibujarCategorias();
  dibujarBotones();
}

function dibujarCategorias() {
  const nombres = [...new Set(catalogo.productos.map((p) => p.categoria || SIN_CATEGORIA))];
  if (catalogo.categoria && !nombres.includes(catalogo.categoria)) catalogo.categoria = '';
  const boton = (valor, texto, clase) =>
    `<button data-categoria="${esc(valor)}" class="${clase} ${catalogo.categoria === valor ? 'activo' : ''}">${esc(texto)}</button>`;
  $('#v-categorias').innerHTML =
    boton('', `Todos (${catalogo.productos.length})`, 'cat-todos') +
    nombres
      .map((c) => boton(c, c === SIN_CATEGORIA ? 'Sin categoría' : c, claseCategoria(c === SIN_CATEGORIA ? '' : c)))
      .join('');
}

// Agrupa las variantes de un mismo producto (mismo nombre y categoría) en un solo botón.
function gruposDeBotones(lista) {
  const grupos = new Map();
  for (const p of lista) {
    const clave = `${p.categoria}\u0000${p.nombre.toLowerCase()}`;
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(p);
  }
  return [...grupos.values()];
}

function dibujarBotones() {
  const lista = catalogo.categoria
    ? catalogo.productos.filter((p) => (p.categoria || SIN_CATEGORIA) === catalogo.categoria)
    : catalogo.productos;
  catalogo.grupos = gruposDeBotones(lista);
  $('#v-botones').innerHTML = lista.length
    ? catalogo.grupos
        .map((g, i) => {
          const p = g[0];
          if (g.length > 1) {
            const precios = g.map((x) => x.precio);
            const min = Math.min(...precios);
            const stock = g.reduce((s, x) => s + x.stock, 0);
            return `<button class="prod ${claseCategoria(p.categoria)}" data-grupo="${i}" data-ids="${g.map((x) => x.id).join(',')}">
              <span class="prod-nombre">${esc(p.nombre)}</span>
              <span class="prod-precio">${min === Math.max(...precios) ? '' : 'desde '}${pesos(min)}</span>
              <span class="prod-stock">${g.length} variantes · stock ${cantidad(stock)}</span>
              <span class="prod-marca" hidden></span>
            </button>`;
          }
          return `<button class="prod ${claseCategoria(p.categoria)}" data-grupo="${i}" data-ids="${p.id}">
            <span class="prod-nombre">${esc(nombreProducto(p))}</span>
            <span class="prod-precio">${pesos(p.precio)}${esGranel(p) ? `<small>/${UNIDAD[p.unidad]}</small>` : ''}</span>
            <span class="prod-stock ${claseStock(p)}">Stock ${conUnidad(p.stock, p)}</span>
            <span class="prod-marca" hidden></span>
          </button>`;
        })
        .join('')
    : `<p class="vacio">${esAdmin() ? 'No hay productos. Créelos en la pestaña Productos.' : 'No hay productos cargados. Avise al administrador.'}</p>`;
  marcarBotones();
}

// Muestra sobre cada botón cuántas unidades van en el pedido.
function marcarBotones() {
  const enPedido = new Map(venta.items.map((it) => [it.producto.id, it.cantidad]));
  for (const b of $$('#v-botones .prod')) {
    const c = b.dataset.ids.split(',').reduce((s, id) => s + (enPedido.get(Number(id)) || 0), 0);
    const marca = b.querySelector('.prod-marca');
    marca.hidden = !c;
    marca.textContent = c ? cantidad(c) : '';
    b.classList.toggle('en-pedido', !!c);
  }
}

// Ventana para elegir variante o escribir el peso de un producto a granel.
const eleccion = { producto: null };

function cerrarEleccion() {
  $('#dlg-elegir').close();
  $('#v-buscar').focus();
}

function pedirGranel(p) {
  eleccion.producto = p;
  $('#el-titulo').textContent = nombreProducto(p);
  $('#el-variantes').hidden = true;
  $('#el-granel').hidden = false;
  $('#el-aceptar').hidden = false;
  $('#el-granel-etiqueta').textContent = `Cantidad en ${UNIDAD[p.unidad]} (${pesos(p.precio)} por ${UNIDAD[p.unidad]})`;
  $('#el-cantidad').value = '';
  $('#el-granel-total').textContent = '';
  if (!$('#dlg-elegir').open) $('#dlg-elegir').showModal();
  $('#el-cantidad').focus();
}

function elegirProducto(p) {
  if (esGranel(p)) return pedirGranel(p);
  if ($('#dlg-elegir').open) cerrarEleccion();
  agregarAlCarrito(p, 1);
}

function mostrarVariantes(grupo) {
  eleccion.producto = null;
  $('#el-titulo').textContent = `${grupo[0].nombre}: elija la variante`;
  $('#el-granel').hidden = true;
  $('#el-aceptar').hidden = true;
  $('#el-variantes').hidden = false;
  $('#el-variantes').innerHTML = grupo
    .map(
      (p) => `<button class="prod ${claseCategoria(p.categoria)}" data-id="${p.id}">
        <span class="prod-nombre">${esc(p.variante || '(sin variante)')}</span>
        <span class="prod-precio">${pesos(p.precio)}</span>
        <span class="prod-stock ${claseStock(p)}">Stock ${conUnidad(p.stock, p)}</span>
      </button>`
    )
    .join('');
  $('#dlg-elegir').showModal();
}

function aceptarGranel() {
  const c = leerCantidad($('#el-cantidad').value);
  if (!Number.isFinite(c) || c <= 0) {
    aviso('Escriba la cantidad', 'error');
    return $('#el-cantidad').focus();
  }
  const p = eleccion.producto;
  cerrarEleccion();
  agregarAlCarrito(p, c);
}

$('#el-variantes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-id]');
  if (!b) return;
  const p = catalogo.productos.find((x) => x.id === Number(b.dataset.id));
  if (p) elegirProducto(p);
});
$('#el-cantidad').addEventListener('input', () => {
  const c = leerCantidad($('#el-cantidad').value);
  const p = eleccion.producto;
  $('#el-granel-total').textContent = p && Number.isFinite(c) && c > 0 ? `Total: ${pesos(c * p.precio)}` : '';
});
$('#el-granel').addEventListener('submit', (e) => {
  e.preventDefault();
  aceptarGranel();
});
$('#el-aceptar').addEventListener('click', aceptarGranel);
$('#el-cancelar').addEventListener('click', cerrarEleccion);

$('#v-categorias').addEventListener('click', (e) => {
  const b = e.target.closest('[data-categoria]');
  if (!b) return;
  catalogo.categoria = b.dataset.categoria;
  dibujarCategorias();
  dibujarBotones();
});
$('#v-botones').addEventListener('click', (e) => {
  const b = e.target.closest('.prod');
  if (!b) return;
  const grupo = catalogo.grupos[Number(b.dataset.grupo)];
  if (!grupo) return;
  if (grupo.length > 1) mostrarVariantes(grupo);
  else elegirProducto(grupo[0]);
});

function dibujarBilletes(total) {
  const opciones = [1000, 2000, 5000, 10000, 20000].filter((b) => b >= total);
  $('#v-billetes').innerHTML = opciones
    .slice(0, 4)
    .map((b) => `<button data-monto="${b}">${pesos(b)}</button>`)
    .join('');
}

function calcularVuelto() {
  const pago = leerPesos($('#v-pago').value);
  const vuelto = pago ? pago - totalVenta() : 0;
  const el = $('#v-vuelto');
  el.textContent = pesos(vuelto);
  el.style.color = vuelto < 0 ? 'var(--peligro)' : '';
}

function limpiarVenta() {
  venta.items = [];
  venta.ultimo = -1;
  $('#v-pago').value = '';
  elegirMedio('efectivo');
  dibujarCarrito();
  $('#v-buscar').focus();
}

function elegirMedio(m) {
  venta.medio = m;
  for (const b of $$('#v-medios .medio')) b.classList.toggle('activo', b.dataset.medio === m);
  $('#v-bloque-efectivo').hidden = m !== 'efectivo';
}

let cobrando = false;
async function cobrar() {
  if (cobrando || venta.items.length === 0) return;
  cobrando = true;
  $('#v-cobrar').disabled = true;
  try {
    const pago = venta.medio === 'efectivo' ? leerPesos($('#v-pago').value) : 0;
    const v = await pedir(window.caja.vender, {
      items: venta.items.map((it) => ({ producto_id: it.producto.id, cantidad: it.cantidad })),
      medio_pago: venta.medio,
      pago_con: pago,
    });
    const mensaje = v.medio_pago === 'efectivo' && v.vuelto > 0
      ? `Venta N° ${v.id} lista. Vuelto: ${pesos(v.vuelto)}`
      : `Venta N° ${v.id} lista: ${pesos(v.total)}`;
    limpiarVenta();
    aviso(mensaje, 'ok');
    if (config.imprimir_al_vender === '1') imprimir(documentoVenta(v, config));
    dibujarUltimasVentas();
    cargarCatalogo().catch(error);
  } catch (e) {
    error(e);
    if (/abrir la caja/.test(e.message)) mostrarVista('caja');
  } finally {
    cobrando = false;
    $('#v-cobrar').disabled = false;
  }
}

async function dibujarUltimasVentas() {
  const caja = await actualizarEstadoCaja();
  const ul = $('#v-ultimas');
  if (!caja) {
    ul.innerHTML = '<li><span>La caja está cerrada. Ábrala en la pestaña Caja.</span></li>';
    return;
  }
  const ventas = (await llamar('ventasDeCaja', caja.id)).slice(0, 8);
  ul.innerHTML = ventas.length
    ? ventas
        .map(
          (v) => `<li class="${v.anulada ? 'anulada' : ''}">
            <span>N° ${v.id} · ${fechaHora(v.fecha).slice(11)} · ${NOMBRE_MEDIO[v.medio_pago]}${v.cajero ? ` · ${esc(v.cajero)}` : ''}</span>
            <span><strong>${pesos(v.total)}</strong> <button class="mini" data-venta="${v.id}">Ver</button></span>
          </li>`
        )
        .join('')
    : '<li><span>Aún no hay ventas en esta caja.</span></li>';
}

async function verVenta(id) {
  const v = await llamar('obtenerVenta', id);
  const filas = v.items
    .map((it) => `<tr><td>${esc(it.nombre)}</td><td class="num">${cantidad(it.cantidad)}</td><td class="num">${pesos(it.precio)}</td><td class="num">${pesos(it.subtotal)}</td></tr>`)
    .join('');
  const html = `<h2>Venta N° ${v.id} ${v.anulada ? '<span class="negativo">(ANULADA)</span>' : ''}</h2>
    <p class="ayuda">${fechaHora(v.fecha)} · ${NOMBRE_MEDIO[v.medio_pago]}${v.medio_pago === 'efectivo' ? ` · pagó con ${pesos(v.pago_con)}, vuelto ${pesos(v.vuelto)}` : ''}
    ${v.cajero ? `<br>Cajero: ${esc(v.cajero)}` : ''}
    ${v.anulada && v.motivo_anulacion ? `<br>Motivo de anulación: ${esc(v.motivo_anulacion)}` : ''}
    ${v.anulada && v.nombre_anulo ? ` · autorizó ${esc(v.nombre_anulo)}` : ''}</p>
    <table class="tabla"><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th></tr></thead>
    <tbody>${filas}</tbody><tfoot><tr><td colspan="3">Total</td><td class="num">${pesos(v.total)}</td></tr></tfoot></table>
    ${v.anulada ? '' : '<label class="motivo">Motivo, solo si va a anular <input id="det-motivo" type="text" placeholder="Ej.: error al escanear"></label>'}
    ${v.anulada || esAdmin() ? '' : '<label>PIN del administrador para autorizar la anulación <input id="det-pin" type="password" inputmode="numeric" autocomplete="off"></label>'}`;
  const botones = [{ texto: 'Reimprimir', accion: () => imprimir(documentoVenta(v, config)) }];
  if (!v.anulada) {
    botones.unshift({
      texto: 'Anular venta',
      clase: 'peligro',
      accion: async () => {
        const motivo = $('#det-motivo').value.trim();
        if (!motivo) {
          aviso('Escriba el motivo de la anulación', 'error');
          $('#det-motivo').focus();
          return true;
        }
        const pin = esAdmin() ? '' : $('#det-pin').value.trim();
        if (!esAdmin() && !pin) {
          aviso('Pida al administrador que escriba su PIN', 'error');
          $('#det-pin').focus();
          return true;
        }
        if (!confirm(`¿Anular la venta N° ${v.id} por ${pesos(v.total)}?\nLos productos vuelven al stock.`)) return true;
        try {
          await pedir(window.caja.anularVenta, v.id, motivo, pin);
          aviso(`Venta N° ${v.id} anulada`, 'ok');
          dibujarUltimasVentas();
          cargarCatalogo().catch(error);
          if (vistaActual === 'caja' || vistaActual === 'dia') alMostrar[vistaActual]();
        } catch (e) {
          error(e);
          return true;
        }
      },
    });
  }
  mostrarDetalle(html, botones);
}

crearBuscador(
  $('#v-buscar'),
  $('#v-sugerencias'),
  (p, cant, explicita) => (esGranel(p) && !explicita ? pedirGranel(p) : agregarAlCarrito(p, cant)),
  { conCantidad: true }
);

$('#v-carrito').addEventListener('change', (e) => {
  if (!e.target.matches('input.cant')) return;
  const i = Number(e.target.dataset.i);
  const c = leerCantidad(e.target.value);
  if (!Number.isFinite(c) || c <= 0) {
    aviso('Cantidad no válida', 'error');
  } else {
    venta.items[i].cantidad = c;
    venta.ultimo = i;
  }
  dibujarCarrito();
});
$('#v-carrito').addEventListener('click', (e) => {
  const mas = e.target.closest('[data-mas]');
  if (mas) return cambiarCantidad(Number(mas.dataset.mas), 1);
  const menos = e.target.closest('[data-menos]');
  if (menos) return cambiarCantidad(Number(menos.dataset.menos), -1);
  const b = e.target.closest('[data-quitar]');
  if (!b) return;
  venta.items.splice(Number(b.dataset.quitar), 1);
  venta.ultimo = -1;
  dibujarCarrito();
  $('#v-buscar').focus();
});
$('#v-medios').addEventListener('click', (e) => {
  const b = e.target.closest('[data-medio]');
  if (b) elegirMedio(b.dataset.medio);
});
$('#v-pago').addEventListener('input', calcularVuelto);
$('#v-pago').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') cobrar();
});
$('#v-billetes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-monto]');
  if (!b) return;
  $('#v-pago').value = b.dataset.monto;
  calcularVuelto();
});
$('#v-cobrar').addEventListener('click', cobrar);
$('#v-cancelar').addEventListener('click', () => {
  if (venta.items.length && !confirm('¿Cancelar la venta actual?')) return;
  limpiarVenta();
});
$('#v-ultimas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-venta]');
  if (b) verVenta(Number(b.dataset.venta)).catch(error);
});

alMostrar.vender = async () => {
  await Promise.all([dibujarUltimasVentas(), cargarCatalogo()]);
  $('#v-buscar').focus();
};

// ------------------------------------------------------------------
// PRODUCTOS
// ------------------------------------------------------------------
async function dibujarProductos() {
  const lista = await llamar('buscarProductos', $('#p-buscar').value, {
    incluirInactivos: $('#p-inactivos').checked,
    limite: 500,
  });
  $('#p-tabla tbody').innerHTML = lista.length
    ? lista
        .map(
          (p) => `<tr class="${p.activo ? '' : 'inactivo'}">
            <td>${esc(p.codigo || '')}</td>
            <td>${esc(nombreProducto(p))}${p.vence ? ` <span class="ayuda">vence ${fecha(p.vence)}</span>` : ''}</td>
            <td>${esc(p.categoria)}</td>
            <td class="num">${pesos(p.costo)}</td>
            <td class="num">${pesos(p.precio)}${esGranel(p) ? `/${UNIDAD[p.unidad]}` : ''}</td>
            <td class="num ${claseStock(p)}">${conUnidad(p.stock, p)}</td>
            <td class="num">
              <button class="mini" data-editar="${p.id}">Editar</button>
              <button class="mini" data-movs="${p.id}">Movimientos</button>
            </td>
          </tr>`
        )
        .join('')
    : '<tr><td colspan="7" class="vacio">No hay productos. Use "Nuevo producto" o "Importar desde Excel".</td></tr>';
}

async function abrirProducto(id) {
  const form = $('#prod-form');
  form.reset();
  $('#prod-error').textContent = '';
  const cats = await llamar('categorias');
  $('#lista-categorias').innerHTML = cats.map((c) => `<option value="${esc(c)}">`).join('');
  let p = { id: '', codigo: '', nombre: '', categoria: '', costo: 0, precio: 0, stock: 0, stock_minimo: 0, activo: 1,
    variante: '', unidad: 'un', stock_maximo: 0, vence: '' };
  if (id) p = await llamar('productoPorId', id);
  form.id.value = p.id || '';
  form.codigo.value = p.codigo || '';
  form.nombre.value = p.nombre;
  form.categoria.value = p.categoria || '';
  form.costo.value = p.costo || '';
  form.precio.value = p.precio || '';
  form.stock.value = id ? cantidad(p.stock) : '';
  form.stock.disabled = !!id;
  $('#prod-stock-label').firstChild.textContent = id ? 'Stock actual (se cambia en Stock) ' : 'Stock inicial ';
  form.stock_minimo.value = p.stock_minimo ? cantidad(p.stock_minimo) : '';
  form.stock_maximo.value = p.stock_maximo ? cantidad(p.stock_maximo) : '';
  form.variante.value = p.variante || '';
  form.unidad.value = p.unidad || 'un';
  form.vence.value = p.vence || '';
  form.activo.checked = !!p.activo;
  $('#prod-titulo').textContent = id ? 'Editar producto' : 'Nuevo producto';
  actualizarMargen();
  $('#dlg-producto').showModal();
  (id ? form.nombre : form.codigo).focus();
}

function actualizarMargen() {
  const form = $('#prod-form');
  const costo = leerPesos(form.costo.value);
  const precio = leerPesos(form.precio.value);
  $('#prod-margen').textContent =
    costo > 0 && precio > 0
      ? `Ganancia por unidad: ${pesos(precio - costo)} (${Math.round(((precio - costo) / precio) * 100)}% del precio)`
      : '';
}

$('#prod-form').addEventListener('input', actualizarMargen);
$('#prod-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancelar') return;
  e.preventDefault();
  const form = e.target;
  const stock = leerCantidad(form.stock.value);
  const minimo = leerCantidad(form.stock_minimo.value);
  const maximo = leerCantidad(form.stock_maximo.value);
  try {
    await llamar('guardarProducto', {
      id: form.id.value ? Number(form.id.value) : undefined,
      codigo: form.codigo.value,
      nombre: form.nombre.value,
      categoria: form.categoria.value,
      costo: leerPesos(form.costo.value),
      precio: leerPesos(form.precio.value),
      stock: Number.isFinite(stock) ? stock : 0,
      stock_minimo: Number.isFinite(minimo) ? minimo : 0,
      stock_maximo: Number.isFinite(maximo) ? maximo : 0,
      variante: form.variante.value,
      unidad: form.unidad.value,
      vence: form.vence.value || null,
      activo: form.activo.checked,
    });
    $('#dlg-producto').close();
    aviso('Producto guardado', 'ok');
    dibujarProductos();
  } catch (err) {
    $('#prod-error').textContent = err.message;
  }
});
// Evita que el Enter del lector de códigos guarde el formulario antes de tiempo.
$('#prod-form').codigo.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#prod-form').nombre.focus();
  }
});

async function verMovimientos(id) {
  const p = await llamar('productoPorId', id);
  const movs = await llamar('movimientosProducto', id);
  const porBodega = await llamar('stockPorBodega', id);
  const TIPOS = { venta: 'Venta', entrada: 'Entrada', ajuste: 'Ajuste', anulacion: 'Anulación', inicial: 'Stock inicial', traslado: 'Traslado', merma: 'Merma' };
  const filas = movs
    .map(
      (m) => `<tr><td>${fechaHora(m.fecha)}</td><td>${TIPOS[m.tipo] || esc(m.tipo)}</td><td>${esc(m.bodega || '')}</td>
        <td>${esc(m.referencia)}${m.nota ? ` <span class="ayuda">${esc(m.nota)}</span>` : ''}${m.usuario ? ` <span class="ayuda">· ${esc(m.usuario)}</span>` : ''}</td>
        <td class="num ${m.cantidad < 0 ? 'negativo' : ''}">${m.cantidad > 0 ? '+' : ''}${cantidad(m.cantidad)}</td>
        <td class="num">${cantidad(m.stock_resultante)}</td></tr>`
    )
    .join('');
  mostrarDetalle(
    `<h2>${esc(nombreProducto(p))}</h2>
     <p class="ayuda">Stock total: <strong class="${claseStock(p)}">${conUnidad(p.stock, p)}</strong>
       ${porBodega.map((b) => ` · ${esc(b.nombre)}: <strong>${cantidad(b.cantidad)}</strong>`).join('')}
       · últimos ${movs.length} movimientos</p>
     <table class="tabla"><thead><tr><th>Fecha</th><th>Tipo</th><th>Bodega</th><th>Referencia</th><th class="num">Cantidad</th><th class="num">Stock total</th></tr></thead>
     <tbody>${filas || '<tr><td colspan="6" class="vacio">Sin movimientos</td></tr>'}</tbody></table>`
  );
}

let temporizadorProductos = null;
$('#p-buscar').addEventListener('input', () => {
  clearTimeout(temporizadorProductos);
  temporizadorProductos = setTimeout(() => dibujarProductos().catch(error), 200);
});
$('#p-inactivos').addEventListener('change', () => dibujarProductos().catch(error));
$('#p-nuevo').addEventListener('click', () => abrirProducto().catch(error));
$('#p-tabla').addEventListener('click', (e) => {
  const ed = e.target.closest('[data-editar]');
  if (ed) return abrirProducto(Number(ed.dataset.editar)).catch(error);
  const mv = e.target.closest('[data-movs]');
  if (mv) verMovimientos(Number(mv.dataset.movs)).catch(error);
});
$('#p-importar').addEventListener('click', async () => {
  if (!confirm('El archivo CSV debe tener las columnas: codigo; nombre; precio; stock (y opcionalmente costo; categoria).\n\nSi un código ya existe, se actualizan su precio y su stock.\n\n¿Continuar?')) return;
  const r = await window.caja.importarCSV();
  if (!r.ok) return r.error === 'cancelado' ? null : error(r.error);
  const { creados, actualizados, errores } = r.valor;
  mostrarDetalle(
    `<h2>Importación terminada</h2>
     <p>Productos nuevos: <strong>${creados}</strong><br>Productos actualizados: <strong>${actualizados}</strong></p>
     ${errores.length ? `<p class="negativo">Líneas con problemas (${errores.length}):</p><ul>${errores.slice(0, 50).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`
  );
  dibujarProductos();
});

alMostrar.productos = async () => {
  await dibujarProductos();
  $('#p-buscar').focus();
};

// ------------------------------------------------------------------
// STOCK: alertas, entradas, traslados, mermas, ajustes, tomas de inventario y bodegas
// ------------------------------------------------------------------
let subStock = 'alertas';
let bodegas = [];

async function cargarBodegas() {
  bodegas = await llamar('listarBodegas');
  const venta = String(config.bodega_venta || (bodegas[0] && bodegas[0].id) || '');
  for (const sel of $$('.sel-bodega')) {
    const antes = sel.value;
    sel.innerHTML = bodegas.map((b) => `<option value="${b.id}">${esc(b.nombre)}</option>`).join('');
    sel.value = bodegas.some((b) => String(b.id) === antes) ? antes : venta;
  }
  // Por defecto el traslado va de la segunda bodega (la de atrás) a la de venta.
  if (bodegas.length > 1 && $('#t-origen').value === $('#t-destino').value) {
    const otra = bodegas.find((b) => String(b.id) !== venta);
    if (otra) $('#t-origen').value = otra.id;
  }
}

function mostrarSubStock(nombre) {
  subStock = nombre;
  for (const b of $$('#s-pestanas button')) b.classList.toggle('activo', b.dataset.sub === nombre);
  for (const d of $$('#vista-stock .sub')) d.classList.toggle('activa', d.id === `sub-${nombre}`);
  const accion = {
    alertas: dibujarAlertas,
    entrada: async () => {
      dibujarEntrada();
      $('#e-buscar').focus();
    },
    traslado: async () => {
      dibujarTraslado();
      $('#t-buscar').focus();
    },
    merma: async () => $('#m-buscar').focus(),
    ajuste: async () => $('#a-buscar').focus(),
    toma: dibujarToma,
    bodegas: dibujarBodegas,
  }[nombre];
  if (accion) accion().catch(error);
}

$('#s-pestanas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sub]');
  if (b) mostrarSubStock(b.dataset.sub);
});

// ---------- alertas y sugerido de compra ----------
let sugerido = [];
const COLUMNAS_SUGERIDO = [
  { titulo: 'Código', texto: (f) => f.codigo || '' },
  { titulo: 'Producto', texto: (f) => nombreProducto(f) },
  { titulo: 'Categoría', texto: (f) => f.categoria },
  { titulo: 'Stock', num: true, texto: (f) => cantidad(f.stock), csv: (f) => String(f.stock).replace('.', ',') },
  { titulo: 'Mínimo', num: true, texto: (f) => cantidad(f.stock_minimo), csv: (f) => String(f.stock_minimo).replace('.', ',') },
  { titulo: 'Pedir', num: true, texto: (f) => cantidad(f.pedir), csv: (f) => String(f.pedir).replace('.', ',') },
  { titulo: 'Costo estimado', num: true, texto: (f) => pesos(f.costo_estimado), csv: (f) => f.costo_estimado },
];

async function dibujarAlertas() {
  const a = await llamar('alertas');
  $('#al-dias').textContent = `Productos con stock que vencen en los próximos ${a.dias} días (se cambia en Configuración).`;
  $('#al-vencer tbody').innerHTML = a.porVencer.length
    ? a.porVencer
        .map(
          (p) => `<tr><td>${esc(nombreProducto(p))}</td>
          <td class="${p.vencido ? 'negativo' : 'bajo-stock'}">${fecha(p.vence)}${p.vencido ? ' (vencido)' : ''}</td>
          <td class="num">${conUnidad(p.stock, p)}</td>
          <td class="num"><button class="mini" data-editar="${p.id}">Cambiar fecha</button>
            <button class="mini peligro" data-merma="${p.id}">Merma</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="vacio">Nada por vencer.</td></tr>';
  $('#a-bajo tbody').innerHTML = a.stockBajo.length
    ? a.stockBajo
        .map((p) => `<tr><td>${esc(nombreProducto(p))}</td><td class="num ${claseStock(p)}">${conUnidad(p.stock, p)}</td><td class="num">${cantidad(p.stock_minimo)}</td></tr>`)
        .join('')
    : '<tr><td colspan="3" class="vacio">Todo en orden.</td></tr>';
  sugerido = await llamar('sugeridoCompra');
  $('#sg-tabla tbody').innerHTML = sugerido.length
    ? sugerido
        .map(
          (p) => `<tr><td>${esc(nombreProducto(p))}</td><td>${esc(p.categoria)}</td>
          <td class="num ${claseStock(p)}">${cantidad(p.stock)}</td><td class="num">${cantidad(p.stock_minimo)}</td>
          <td class="num">${p.stock_maximo ? cantidad(p.stock_maximo) : '-'}</td>
          <td class="num"><strong>${cantidad(p.pedir)}</strong></td><td class="num">${pesos(p.costo_estimado)}</td></tr>`
        )
        .join('') +
      `<tr><td colspan="6"><strong>Total estimado</strong></td><td class="num"><strong>${pesos(sugerido.reduce((s, p) => s + p.costo_estimado, 0))}</strong></td></tr>`
    : '<tr><td colspan="7" class="vacio">No hay productos para reponer. (Solo se consideran los que tienen stock mínimo.)</td></tr>';
  actualizarAlertas().catch(() => {});
}

$('#al-vencer').addEventListener('click', async (e) => {
  const ed = e.target.closest('[data-editar]');
  if (ed) return abrirProducto(Number(ed.dataset.editar)).catch(error);
  const mm = e.target.closest('[data-merma]');
  if (mm) {
    const p = await llamar('productoPorId', Number(mm.dataset.merma));
    mostrarSubStock('merma');
    elegirMerma(p).catch(error);
    $('#m-motivo').value = 'vencido';
  }
});
$('#sg-csv').addEventListener('click', async () => {
  const r = await window.caja.exportarCSV(`Sugerido_de_compra_${hoyISO()}.csv`, csv(COLUMNAS_SUGERIDO, sugerido));
  if (r.ok) aviso(`Guardado en ${r.valor}`, 'ok');
  else if (r.error !== 'cancelado') error(r.error);
});
$('#sg-imprimir').addEventListener('click', () =>
  imprimir(documentoTabla('Sugerido de compra', `Al ${fecha(hoyISO())}`, COLUMNAS_SUGERIDO, sugerido, config))
);

// ---------- entrada de mercadería ----------
const entrada = [];

function dibujarEntrada() {
  $('#e-tabla tbody').innerHTML = entrada.length
    ? entrada
        .map(
          (it, i) => `<tr>
          <td>${esc(nombreProducto(it.producto))}</td>
          <td class="num ${claseStock(it.producto)}">${conUnidad(it.producto.stock, it.producto)}</td>
          <td class="num"><input class="cant" data-i="${i}" data-campo="cantidad" value="${cantidad(it.cantidad)}"></td>
          <td class="num"><input class="costo" data-i="${i}" data-campo="costo" value="${it.costo}"></td>
          <td><input class="fecha" type="date" data-i="${i}" data-campo="vence" value="${it.vence || ''}"></td>
          <td class="num"><button class="mini peligro" data-quitar="${i}">✕</button></td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="vacio">Escanee los productos que llegaron.</td></tr>';
}

crearBuscador(
  $('#e-buscar'),
  $('#e-sugerencias'),
  (p, cant) => {
    const ya = entrada.find((it) => it.producto.id === p.id);
    if (ya) ya.cantidad += cant;
    else entrada.push({ producto: p, cantidad: cant, costo: p.costo, vence: '' });
    dibujarEntrada();
  },
  { conCantidad: true }
);

$('#e-tabla').addEventListener('change', (e) => {
  const inp = e.target.closest('input[data-campo]');
  if (!inp) return;
  const it = entrada[Number(inp.dataset.i)];
  if (inp.dataset.campo === 'cantidad') {
    const c = leerCantidad(inp.value);
    if (Number.isFinite(c) && c > 0) it.cantidad = c;
    else aviso('Cantidad no válida', 'error');
  } else if (inp.dataset.campo === 'vence') {
    it.vence = inp.value;
  } else {
    it.costo = leerPesos(inp.value);
  }
  dibujarEntrada();
});
$('#e-tabla').addEventListener('click', (e) => {
  const b = e.target.closest('[data-quitar]');
  if (!b) return;
  entrada.splice(Number(b.dataset.quitar), 1);
  dibujarEntrada();
});
$('#e-guardar').addEventListener('click', async () => {
  if (!entrada.length) return aviso('Agregue al menos un producto', 'error');
  try {
    await llamar('entradaMercaderia', {
      referencia: $('#e-ref').value,
      bodega_id: Number($('#e-bodega').value),
      items: entrada.map((it) => ({ producto_id: it.producto.id, cantidad: it.cantidad, costo: it.costo, vence: it.vence || undefined })),
    });
    aviso(`Entrada guardada: ${entrada.length} productos`, 'ok');
    entrada.length = 0;
    $('#e-ref').value = '';
    dibujarEntrada();
    actualizarAlertas().catch(() => {});
  } catch (e) {
    error(e);
  }
});

// ---------- traslados ----------
const traslado = [];

function dibujarTraslado() {
  $('#t-tabla tbody').innerHTML = traslado.length
    ? traslado
        .map(
          (it, i) => `<tr><td>${esc(nombreProducto(it.producto))}</td>
          <td class="num">${cantidad(it.enOrigen)}</td>
          <td class="num"><input class="cant" data-i="${i}" value="${cantidad(it.cantidad)}"></td>
          <td class="num"><button class="mini peligro" data-quitar="${i}">✕</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="4" class="vacio">Escanee los productos que va a mover.</td></tr>';
}

async function stockEn(productoId, bodegaId) {
  const lista = await llamar('stockPorBodega', productoId);
  const f = lista.find((b) => b.bodega_id === Number(bodegaId));
  return f ? f.cantidad : 0;
}

crearBuscador(
  $('#t-buscar'),
  $('#t-sugerencias'),
  async (p, cant) => {
    const ya = traslado.find((it) => it.producto.id === p.id);
    if (ya) ya.cantidad += cant;
    else traslado.push({ producto: p, cantidad: cant, enOrigen: await stockEn(p.id, $('#t-origen').value) });
    dibujarTraslado();
  },
  { conCantidad: true }
);
$('#t-origen').addEventListener('change', async () => {
  for (const it of traslado) it.enOrigen = await stockEn(it.producto.id, $('#t-origen').value);
  dibujarTraslado();
});
$('#t-tabla').addEventListener('change', (e) => {
  if (!e.target.matches('input.cant')) return;
  const c = leerCantidad(e.target.value);
  if (Number.isFinite(c) && c > 0) traslado[Number(e.target.dataset.i)].cantidad = c;
  else aviso('Cantidad no válida', 'error');
  dibujarTraslado();
});
$('#t-tabla').addEventListener('click', (e) => {
  const b = e.target.closest('[data-quitar]');
  if (!b) return;
  traslado.splice(Number(b.dataset.quitar), 1);
  dibujarTraslado();
});
$('#t-guardar').addEventListener('click', async () => {
  if (!traslado.length) return aviso('Agregue al menos un producto', 'error');
  try {
    const r = await llamar('trasladar', {
      origen_id: Number($('#t-origen').value),
      destino_id: Number($('#t-destino').value),
      nota: $('#t-nota').value,
      items: traslado.map((it) => ({ producto_id: it.producto.id, cantidad: it.cantidad })),
    });
    aviso(`Traslado N° ${r.id} guardado`, 'ok');
    traslado.length = 0;
    $('#t-nota').value = '';
    dibujarTraslado();
  } catch (e) {
    error(e);
  }
});

// ---------- mermas ----------
let productoMerma = null;

async function elegirMerma(p) {
  productoMerma = p;
  $('#m-detalle').hidden = false;
  $('#m-nombre').textContent = nombreProducto(p);
  $('#m-actual').textContent = conUnidad(await stockEn(p.id, $('#m-bodega').value), p);
  $('#m-cantidad').value = '';
  $('#m-nota').value = '';
  $('#m-cantidad').focus();
}

crearBuscador($('#m-buscar'), $('#m-sugerencias'), (p) => elegirMerma(p).catch(error));
$('#m-bodega').addEventListener('change', () => productoMerma && elegirMerma(productoMerma).catch(error));
$('#m-guardar').addEventListener('click', async () => {
  if (!productoMerma) return;
  const c = leerCantidad($('#m-cantidad').value);
  if (!Number.isFinite(c) || c <= 0) return aviso('Escriba la cantidad', 'error');
  try {
    const p = await llamar('registrarMerma', {
      producto_id: productoMerma.id,
      cantidad: c,
      motivo: $('#m-motivo').value,
      nota: $('#m-nota').value,
      bodega_id: Number($('#m-bodega').value),
    });
    aviso(`Merma registrada. ${nombreProducto(p)} queda con ${conUnidad(p.stock, p)}`, 'ok');
    productoMerma = null;
    $('#m-detalle').hidden = true;
    $('#m-buscar').focus();
    actualizarAlertas().catch(() => {});
  } catch (e) {
    error(e);
  }
});

// ---------- ajuste rápido ----------
let productoAjuste = null;

async function elegirAjuste(p) {
  productoAjuste = p;
  $('#a-detalle').hidden = false;
  $('#a-nombre').textContent = nombreProducto(p);
  $('#a-actual').textContent = conUnidad(await stockEn(p.id, $('#a-bodega').value), p);
  $('#a-contado').value = '';
  $('#a-contado').focus();
}

crearBuscador($('#a-buscar'), $('#a-sugerencias'), (p) => elegirAjuste(p).catch(error));
$('#a-bodega').addEventListener('change', () => productoAjuste && elegirAjuste(productoAjuste).catch(error));

async function guardarAjuste() {
  if (!productoAjuste) return;
  const contado = leerCantidad($('#a-contado').value);
  if (!Number.isFinite(contado)) return aviso('Escriba la cantidad contada', 'error');
  try {
    const p = await llamar('ajustarStock', {
      producto_id: productoAjuste.id,
      stock_contado: contado,
      nota: $('#a-nota').value,
      bodega_id: Number($('#a-bodega').value),
    });
    aviso(`${nombreProducto(p)}: stock ajustado (total ${conUnidad(p.stock, p)})`, 'ok');
    productoAjuste = null;
    $('#a-detalle').hidden = true;
    $('#a-buscar').focus();
    actualizarAlertas().catch(() => {});
  } catch (e) {
    error(e);
  }
}
$('#a-guardar').addEventListener('click', guardarAjuste);
$('#a-contado').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') guardarAjuste();
});

// ---------- toma de inventario ----------
let tomaActual = null;

async function dibujarToma() {
  const tomas = await llamar('tomasRecientes', 20);
  const abierta = tomas.find((t) => t.estado === 'abierta');
  const panel = $('#tm-panel');
  if (abierta) {
    tomaActual = await llamar('obtenerToma', abierta.id);
    return dibujarTomaAbierta();
  }
  tomaActual = null;
  const cats = await llamar('categorias');
  const ESTADO = { abierta: 'Abierta', cerrada: 'Cerrada', cancelada: 'Cancelada' };
  panel.innerHTML = `<div class="dos-columnas">
    <div class="tarjeta">
      <h2>Nueva toma de inventario</h2>
      <p class="ayuda">El programa anota el stock que debería haber. Usted cuenta lo que hay (escaneando o escribiendo),
        y al cerrar la toma cada producto contado queda con la cantidad contada. Lo que no cuente no cambia.</p>
      <div class="fila">
        <label>Bodega <select id="tm-bodega">${bodegas.map((b) => `<option value="${b.id}">${esc(b.nombre)}</option>`).join('')}</select></label>
        <label>Categoría <select id="tm-categoria"><option value="">Todas</option>${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>
      </div>
      <label>Nota <input id="tm-nota" type="text" placeholder="Ej.: inventario de fin de mes"></label>
      <div class="pie-acciones"><button id="tm-iniciar" class="primario">Empezar a contar</button></div>
    </div>
    <div class="tarjeta">
      <h2>Tomas anteriores</h2>
      <table class="tabla"><thead><tr><th>N°</th><th>Fecha</th><th>Bodega</th><th>Estado</th><th class="num">Contados</th><th></th></tr></thead>
      <tbody>${tomas.length ? tomas.map((t) => `<tr><td>${t.id}</td><td>${fechaHora(t.inicio)}</td><td>${esc(t.bodega)}${t.categoria ? ` · ${esc(t.categoria)}` : ''}</td>
        <td>${ESTADO[t.estado] || esc(t.estado)}</td><td class="num">${t.contados} de ${t.total_items}</td>
        <td class="num">${t.estado === 'cerrada' ? `<button class="mini" data-toma="${t.id}">Ver</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="6" class="vacio">Todavía no hay tomas.</td></tr>'}</tbody></table>
    </div>
  </div>`;
  $('#tm-bodega').value = config.bodega_venta || (bodegas[0] && bodegas[0].id);
  $('#tm-iniciar').addEventListener('click', async () => {
    try {
      tomaActual = await llamar('iniciarToma', {
        bodega_id: Number($('#tm-bodega').value),
        categoria: $('#tm-categoria').value,
        nota: $('#tm-nota').value,
      });
      dibujarTomaAbierta();
    } catch (e) {
      error(e);
    }
  });
  panel.querySelector('.dos-columnas .tarjeta:last-child').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-toma]');
    if (b) verTomaCerrada(await llamar('obtenerToma', Number(b.dataset.toma)));
  });
}

function filasDiferencias(items) {
  return items
    .filter((i) => i.contado !== null)
    .map((i) => {
      const dif = i.ajuste !== null && i.ajuste !== undefined ? i.ajuste : i.contado - i.teorico;
      return `<tr><td>${esc(nombreProducto(i))}</td><td class="num">${cantidad(i.teorico)}</td><td class="num">${cantidad(i.contado)}</td>
        <td class="num ${dif < 0 ? 'negativo' : dif > 0 ? 'diferencia-ok' : ''}">${dif > 0 ? '+' : ''}${cantidad(dif)}</td>
        <td class="num">${pesos(dif * i.costo)}</td></tr>`;
    })
    .join('');
}

function verTomaCerrada(t) {
  const valor = t.items.filter((i) => i.ajuste).reduce((s, i) => s + i.ajuste * i.costo, 0);
  mostrarDetalle(
    `<h2>Toma de inventario N° ${t.id}</h2>
     <p class="ayuda">${esc(t.bodega)}${t.categoria ? ` · ${esc(t.categoria)}` : ''} · ${fechaHora(t.inicio)} → ${fechaHora(t.cierre)}
       <br>Diferencia valorizada a costo: <strong>${pesos(valor)}</strong></p>
     <table class="tabla"><thead><tr><th>Producto</th><th class="num">Sistema</th><th class="num">Contado</th><th class="num">Ajuste</th><th class="num">Valor</th></tr></thead>
     <tbody>${filasDiferencias(t.items) || '<tr><td colspan="5" class="vacio">No se contó ningún producto.</td></tr>'}</tbody></table>`
  );
}

function dibujarTomaAbierta() {
  const t = tomaActual;
  const contados = t.items.filter((i) => i.contado !== null).length;
  const conDif = t.items.filter((i) => i.contado !== null && i.contado !== i.teorico).length;
  $('#tm-panel').innerHTML = `<div class="tarjeta">
    <div class="acciones">
      <h2>Toma de inventario N° ${t.id} · ${esc(t.bodega)}${t.categoria ? ` · ${esc(t.categoria)}` : ''}</h2>
      <span class="espacio"></span>
      <span class="ayuda">Contados ${contados} de ${t.items.length} · con diferencia ${conDif}</span>
      <button id="tm-imprimir" class="secundario">Imprimir hoja de conteo</button>
      <button id="tm-cancelar" class="peligro">Cancelar toma</button>
      <button id="tm-cerrar" class="primario">Cerrar y ajustar stock</button>
    </div>
    <div class="buscador">
      <input id="tm-buscar" type="text" autocomplete="off" placeholder="Escanee el producto: cada lectura suma 1 (o escriba 12*código)">
      <ul id="tm-sugerencias" class="sugerencias" hidden></ul>
    </div>
    <div class="tabla-contenedor alto">
      <table class="tabla" id="tm-tabla">
        <thead><tr><th>Producto</th><th>Categoría</th><th class="num">Sistema</th><th class="num">Contado</th><th class="num">Diferencia</th></tr></thead>
        <tbody>${t.items
          .map((i) => {
            const dif = i.contado === null ? null : i.contado - i.teorico;
            return `<tr data-producto="${i.producto_id}"><td>${esc(nombreProducto(i))}<br><span class="ayuda">${esc(i.codigo || '')}</span></td>
              <td>${esc(i.categoria)}</td><td class="num">${conUnidad(i.teorico, i)}</td>
              <td class="num"><input class="cant" data-producto="${i.producto_id}" value="${i.contado === null ? '' : cantidad(i.contado)}" placeholder="-"></td>
              <td class="num ${dif < 0 ? 'negativo' : dif > 0 ? 'diferencia-ok' : ''}">${dif === null ? '' : `${dif > 0 ? '+' : ''}${cantidad(dif)}`}</td></tr>`;
          })
          .join('')}</tbody>
      </table>
    </div>
  </div>`;

  const guardarConteo = async (productoId, valor) => {
    await llamar('registrarConteo', t.id, productoId, valor);
    tomaActual = await llamar('obtenerToma', t.id);
    dibujarTomaAbierta();
  };

  crearBuscador(
    $('#tm-buscar'),
    $('#tm-sugerencias'),
    async (p, cant, explicita) => {
      const it = tomaActual.items.find((i) => i.producto_id === p.id);
      // Cada lectura suma; con "12*código" se suman 12.
      const nuevo = (it && it.contado !== null ? it.contado : 0) + (explicita ? cant : 1);
      try {
        await guardarConteo(p.id, Math.round(nuevo * 1000) / 1000);
        aviso(`${nombreProducto(p)}: ${cantidad(nuevo)}`, 'ok');
        const fila = $(`#tm-tabla tr[data-producto="${p.id}"]`);
        if (fila) {
          fila.scrollIntoView({ block: 'center' });
          fila.classList.add('reciente');
        }
        $('#tm-buscar').focus();
      } catch (e) {
        error(e);
      }
    },
    { conCantidad: true }
  );
  $('#tm-buscar').focus();

  $('#tm-tabla').addEventListener('change', (e) => {
    if (!e.target.matches('input.cant')) return;
    const texto = e.target.value.trim();
    const v = texto === '' ? null : leerCantidad(texto);
    if (v !== null && (!Number.isFinite(v) || v < 0)) return aviso('Cantidad no válida', 'error');
    guardarConteo(Number(e.target.dataset.producto), v).catch(error);
  });
  $('#tm-imprimir').addEventListener('click', () => {
    const cols = [
      { titulo: 'Código', texto: (f) => f.codigo || '' },
      { titulo: 'Producto', texto: (f) => nombreProducto(f) },
      { titulo: 'Categoría', texto: (f) => f.categoria },
      { titulo: 'Contado', texto: () => '' },
    ];
    imprimir(documentoTabla(`Hoja de conteo N° ${t.id}`, `${t.bodega} · ${fecha(t.inicio)}`, cols, t.items, config));
  });
  $('#tm-cancelar').addEventListener('click', async () => {
    if (!confirm('¿Cancelar esta toma de inventario? No se ajustará ningún stock.')) return;
    try {
      await llamar('cancelarToma', t.id);
      dibujarToma();
    } catch (e) {
      error(e);
    }
  });
  $('#tm-cerrar').addEventListener('click', async () => {
    const n = tomaActual.items.filter((i) => i.contado !== null).length;
    if (!n) return aviso('Todavía no ha contado ningún producto', 'error');
    if (!confirm(`¿Cerrar la toma?\n\n${n} productos contados quedarán con la cantidad contada.\nLos ${tomaActual.items.length - n} no contados no cambian.`)) return;
    try {
      const cerrada = await llamar('cerrarToma', t.id);
      aviso('Toma cerrada y stock ajustado', 'ok');
      await dibujarToma();
      verTomaCerrada(cerrada);
      actualizarAlertas().catch(() => {});
    } catch (e) {
      error(e);
    }
  });
}

// ---------- bodegas ----------
async function dibujarBodegas() {
  const lista = await llamar('listarBodegas', { incluirInactivas: true });
  const venta = Number(config.bodega_venta) || (lista.find((b) => b.activo) || {}).id;
  $('#b-tabla tbody').innerHTML = lista
    .map(
      (b) => `<tr class="${b.activo ? '' : 'inactivo'}"><td>${esc(b.nombre)}${b.id === venta ? ' <span class="ayuda">(bodega de venta)</span>' : ''}</td>
        <td class="num">${b.productos}</td><td class="num">${pesos(b.valor_costo)}</td><td>${b.activo ? 'Activa' : 'Desactivada'}</td>
        <td class="num"><button class="mini" data-renombrar="${b.id}" data-nombre="${esc(b.nombre)}">Renombrar</button>
          ${b.id === venta ? '' : `<button class="mini" data-activar="${b.id}" data-nombre="${esc(b.nombre)}" data-activo="${b.activo}">${b.activo ? 'Desactivar' : 'Activar'}</button>`}</td></tr>`
    )
    .join('');
}

$('#b-crear').addEventListener('click', async () => {
  try {
    await llamar('guardarBodega', { nombre: $('#b-nombre').value });
    $('#b-nombre').value = '';
    aviso('Bodega creada', 'ok');
    await cargarBodegas();
    dibujarBodegas();
  } catch (e) {
    error(e);
  }
});
$('#b-tabla').addEventListener('click', async (e) => {
  const ren = e.target.closest('[data-renombrar]');
  const act = e.target.closest('[data-activar]');
  try {
    if (ren) {
      // Electron no tiene prompt(): se usa la ventana de detalle.
      const fila = ren.closest('tr');
      mostrarDetalle(
        `<h2>Renombrar bodega</h2><label>Nombre <input id="det-bodega" type="text" value="${esc(ren.dataset.nombre)}"></label>`,
        [
          {
            texto: 'Guardar',
            clase: 'primario',
            accion: async () => {
              try {
                await llamar('guardarBodega', {
                  id: Number(ren.dataset.renombrar),
                  nombre: $('#det-bodega').value,
                  activo: !fila.classList.contains('inactivo'),
                });
                await cargarBodegas();
                dibujarBodegas();
              } catch (err) {
                error(err);
                return true;
              }
            },
          },
        ]
      );
      $('#det-bodega').select();
      return;
    } else if (act) {
      await llamar('guardarBodega', { id: Number(act.dataset.activar), nombre: act.dataset.nombre, activo: act.dataset.activo !== '1' });
    } else {
      return;
    }
    await cargarBodegas();
    dibujarBodegas();
  } catch (err) {
    error(err);
  }
});

alMostrar.stock = async () => {
  await cargarBodegas();
  mostrarSubStock(subStock);
};

// ------------------------------------------------------------------
// CAJA
// ------------------------------------------------------------------
function cifrasCaja(r) {
  return `<div class="cifras">
    ${Object.entries(r.porMedio).map(([m, v]) => `<div><span>${NOMBRE_MEDIO[m]} (${v.cantidad})</span><strong>${pesos(v.total)}</strong></div>`).join('')}
    <div><span>Total ventas (${r.cantidadVentas})</span><strong>${pesos(r.totalVentas)}</strong></div>
    <div><span>Anuladas (${r.anuladas.cantidad})</span><strong>${pesos(r.anuladas.total)}</strong></div>
    <div><span>Monto inicial</span><strong>${pesos(r.caja.monto_inicial)}</strong></div>
    <div><span>Efectivo esperado en caja</span><strong>${pesos(r.efectivoEsperado)}</strong></div>
  </div>`;
}

async function dibujarCaja() {
  const caja = await actualizarEstadoCaja();
  const panel = $('#c-panel');
  if (!caja) {
    panel.innerHTML = `<h2>Abrir caja</h2>
      <p class="ayuda">Cuente el dinero con que parte el día (el sencillo) y escríbalo.</p>
      <label>Monto inicial en efectivo <input id="c-inicial" type="text" inputmode="numeric" placeholder="$0"></label>
      <div class="pie-acciones"><button id="c-abrir" class="primario">Abrir caja</button></div>`;
    $('#c-inicial').focus();
    const abrir = async () => {
      try {
        await pedir(window.caja.abrirCaja, leerPesos($('#c-inicial').value));
        aviso('Caja abierta. ¡Buenas ventas!', 'ok');
        mostrarVista('vender');
      } catch (e) {
        error(e);
      }
    };
    $('#c-abrir').addEventListener('click', abrir);
    $('#c-inicial').addEventListener('keydown', (e) => e.key === 'Enter' && abrir());
  } else {
    const r = await llamar('resumenCaja', caja.id);
    const ventas = await llamar('ventasDeCaja', caja.id);
    panel.innerHTML = `<h2>Caja abierta</h2>
      <p class="ayuda">Desde ${fechaHora(caja.apertura)}${r.caja.nombre_apertura ? `, abierta por ${esc(r.caja.nombre_apertura)}` : ''}</p>
      ${cifrasCaja(r)}
      <h3>Cierre de caja</h3>
      <div class="fila">
        <label>Efectivo contado en caja <input id="c-contado" type="text" inputmode="numeric" placeholder="$0"></label>
        <label>Diferencia <input id="c-dif" type="text" disabled></label>
      </div>
      <label>Notas <input id="c-notas" type="text" placeholder="Opcional"></label>
      <div class="pie-acciones"><button id="c-cerrar" class="primario">Cerrar caja e imprimir</button></div>
      <h3>Ventas de esta caja (${ventas.length})</h3>
      <div class="tabla-contenedor ventas-caja">
        <table class="tabla"><tbody>${ventas
          .map((v) => `<tr class="${v.anulada ? 'inactivo' : ''}"><td>N° ${v.id}</td><td>${fechaHora(v.fecha).slice(11)}</td><td>${esc(v.cajero || '')}</td><td>${NOMBRE_MEDIO[v.medio_pago]}${v.anulada ? ' · ANULADA' : ''}</td><td class="num">${pesos(v.total)}</td><td class="num"><button class="mini" data-venta="${v.id}">Ver</button></td></tr>`)
          .join('')}</tbody></table>
      </div>`;
    $('#c-contado').addEventListener('input', () => {
      const d = leerPesos($('#c-contado').value) - r.efectivoEsperado;
      $('#c-dif').value = `${pesos(d)} ${d === 0 ? '(cuadra)' : d > 0 ? '(sobra)' : '(falta)'}`;
    });
    panel.querySelector('.tabla').addEventListener('click', (e) => {
      const b = e.target.closest('[data-venta]');
      if (b) verVenta(Number(b.dataset.venta)).catch(error);
    });
    $('#c-cerrar').addEventListener('click', async () => {
      const texto = $('#c-contado').value.trim();
      if (!texto) return aviso('Escriba el efectivo contado (aunque sea $0)', 'error');
      const contado = leerPesos(texto);
      const d = contado - r.efectivoEsperado;
      if (!confirm(`¿Cerrar la caja?\n\nEfectivo esperado: ${pesos(r.efectivoEsperado)}\nEfectivo contado: ${pesos(contado)}\nDiferencia: ${pesos(d)}`)) return;
      const res = await window.caja.cerrarCaja({ efectivo_contado: contado, notas: $('#c-notas').value });
      if (!res.ok) return error(res.error);
      const { resumen, respaldo } = res.valor;
      await imprimir(documentoCierre(resumen, config));
      if (respaldo && respaldo.startsWith('ERROR')) aviso(`Caja cerrada, pero el respaldo falló: ${respaldo}`, 'error');
      else aviso('Caja cerrada y respaldo guardado', 'ok');
      dibujarCaja();
    });
  }
  $('#c-anteriores').hidden = !esAdmin();
  if (esAdmin()) await dibujarHistorial();
}

async function dibujarHistorial() {
  const cajas = (await llamar('cajasRecientes', 30)).filter((c) => c.cierre);
  $('#c-historial tbody').innerHTML = cajas.length
    ? cajas
        .map(
          (c) => `<tr><td>${fechaHora(c.apertura)}</td><td>${fechaHora(c.cierre)}</td>
          <td class="num">${c.cantidadVentas}</td><td class="num">${pesos(c.totalVentas)}</td>
          <td class="num ${c.diferencia === 0 ? 'diferencia-ok' : 'diferencia-mal'}">${pesos(c.diferencia)}</td>
          <td class="num"><button class="mini" data-caja="${c.id}">Ver</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="vacio">Todavía no hay cierres.</td></tr>';
}

$('#c-historial').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-caja]');
  if (!b) return;
  try {
    const r = await llamar('resumenCaja', Number(b.dataset.caja));
    mostrarDetalle(
      `<h2>Cierre de caja N° ${r.caja.id}</h2>
       <p class="ayuda">${fechaHora(r.caja.apertura)} → ${fechaHora(r.caja.cierre)}
         ${r.caja.nombre_apertura || r.caja.nombre_cierre ? `<br>Abrió: ${esc(r.caja.nombre_apertura || '-')} · Cerró: ${esc(r.caja.nombre_cierre || '-')}` : ''}</p>
       ${cifrasCaja(r)}
       <div class="cifras"><div><span>Efectivo contado</span><strong>${pesos(r.caja.efectivo_contado)}</strong></div>
       <div><span>Diferencia</span><strong class="${r.diferencia === 0 ? 'diferencia-ok' : 'diferencia-mal'}">${pesos(r.diferencia)}</strong></div></div>
       ${r.caja.notas ? `<p>Notas: ${esc(r.caja.notas)}</p>` : ''}`,
      [{ texto: 'Reimprimir cierre', accion: () => imprimir(documentoCierre(r, config)) }]
    );
  } catch (err) {
    error(err);
  }
});

alMostrar.caja = dibujarCaja;

// ------------------------------------------------------------------
// VENTAS DEL DÍA
// ------------------------------------------------------------------
let ultimoDia = null;

async function dibujarDia() {
  const inp = $('#d-fecha');
  if (!inp.value || !esAdmin()) inp.value = hoyISO();
  inp.disabled = !esAdmin();
  const r = await llamar('ventasDelDia', inp.value);
  ultimoDia = r;
  const dato = (k, v, clase = '') => `<div class="dato ${clase}"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`;
  $('#d-resumen').innerHTML =
    dato('Total vendido', pesos(r.totalVentas), 'destacado') +
    dato('N° de ventas', r.cantidadVentas) +
    dato('Venta promedio', pesos(r.cantidadVentas ? r.totalVentas / r.cantidadVentas : 0)) +
    Object.entries(r.porMedio)
      .map(([m, v]) => dato(`${NOMBRE_MEDIO[m]} (${v.cantidad})`, pesos(v.total)))
      .join('') +
    dato(`Anuladas (${r.anuladas.cantidad})`, pesos(r.anuladas.total));
  $('#d-ventas tbody').innerHTML = r.ventas.length
    ? r.ventas
        .map(
          (v) => `<tr class="${v.anulada ? 'inactivo' : ''}"><td>${v.id}</td><td>${fechaHora(v.fecha).slice(11)}</td>
            <td>${esc(v.cajero || '')}</td><td>${NOMBRE_MEDIO[v.medio_pago]}${v.anulada ? ' · ANULADA' : ''}</td>
            <td class="num">${cantidad(v.unidades)}</td><td class="num"><strong>${pesos(v.total)}</strong></td>
            <td class="num"><button class="mini" data-venta="${v.id}">Ver</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="7" class="vacio">No hay ventas este día.</td></tr>';
  $('#d-productos tbody').innerHTML = r.productos.length
    ? r.productos
        .map((p) => `<tr><td>${esc(p.nombre)}</td><td class="num">${cantidad(p.cantidad)}</td><td class="num">${pesos(p.total)}</td></tr>`)
        .join('')
    : '<tr><td colspan="3" class="vacio">Sin productos vendidos.</td></tr>';
}

$('#d-fecha').addEventListener('change', () => dibujarDia().catch(error));
$('#d-ver').addEventListener('click', () => dibujarDia().catch(error));
$('#d-ventas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-venta]');
  if (b) verVenta(Number(b.dataset.venta)).catch(error);
});
$('#d-imprimir').addEventListener('click', () => ultimoDia && imprimir(documentoDia(ultimoDia, config)));
$('#d-cierre').addEventListener('click', () => mostrarVista('caja'));

alMostrar.dia = dibujarDia;

// ------------------------------------------------------------------
// USUARIOS (configuración, solo administrador)
// ------------------------------------------------------------------
async function dibujarUsuarios() {
  const lista = await llamar('listarUsuarios', { incluirInactivos: true });
  $('#u-tabla tbody').innerHTML = lista
    .map(
      (u) => `<tr class="${u.activo ? '' : 'inactivo'}"><td>${esc(u.nombre)}</td><td>${NOMBRE_ROL[u.rol] || esc(u.rol)}</td>
        <td>${u.activo ? 'Activo' : 'Inactivo'}</td>
        <td class="num"><button class="mini" data-usuario="${u.id}">Editar</button></td></tr>`
    )
    .join('');
  return lista;
}

async function abrirUsuario(id) {
  const form = $('#usu-form');
  form.reset();
  $('#usu-error').textContent = '';
  let u = { id: '', nombre: '', rol: 'cajero', activo: 1 };
  if (id) u = (await llamar('listarUsuarios', { incluirInactivos: true })).find((x) => x.id === id);
  form.id.value = u.id || '';
  form.nombre.value = u.nombre;
  form.rol.value = u.rol;
  form.activo.checked = !!u.activo;
  form.pin.required = !id;
  $('#usu-pin-label').textContent = id ? 'Nuevo PIN (déjelo vacío para no cambiarlo)' : 'PIN (4 a 8 números)';
  $('#usu-titulo').textContent = id ? 'Editar usuario' : 'Nuevo usuario';
  $('#dlg-usuario').showModal();
  form.nombre.focus();
}

$('#usu-form').addEventListener('submit', async (e) => {
  if (e.submitter && e.submitter.value === 'cancelar') return;
  e.preventDefault();
  const form = e.target;
  try {
    const u = await llamar('guardarUsuario', {
      id: form.id.value ? Number(form.id.value) : undefined,
      nombre: form.nombre.value,
      rol: form.rol.value,
      pin: form.pin.value.trim(),
      activo: form.activo.checked,
    });
    $('#dlg-usuario').close();
    aviso(`Usuario ${u.nombre} guardado`, 'ok');
    if (u.id === usuario.id) {
      // Si el administrador se quitó a sí mismo el rol o se desactivó, vuelve a ingresar.
      if (u.rol !== usuario.rol || !u.activo) return cerrarSesion(true);
      usuario.nombre = u.nombre;
      mostrarUsuario();
    }
    dibujarUsuarios();
  } catch (err) {
    $('#usu-error').textContent = err.message;
  }
});
$('#u-nuevo').addEventListener('click', () => abrirUsuario().catch(error));
$('#u-tabla').addEventListener('click', (e) => {
  const b = e.target.closest('[data-usuario]');
  if (b) abrirUsuario(Number(b.dataset.usuario)).catch(error);
});

// ------------------------------------------------------------------
// REPORTES
// ------------------------------------------------------------------
const REPORTES = {
  dia: {
    titulo: 'Ventas por día',
    fechas: true,
    cargar: (d, h) => llamar('reporteVentasPorDia', d, h),
    columnas: [
      { titulo: 'Día', texto: (f) => fecha(f.dia) },
      { titulo: 'Ventas', num: true, texto: (f) => f.ventas },
      { titulo: 'Efectivo', num: true, texto: (f) => pesos(f.efectivo), csv: (f) => f.efectivo },
      { titulo: 'Débito', num: true, texto: (f) => pesos(f.debito), csv: (f) => f.debito },
      { titulo: 'Crédito', num: true, texto: (f) => pesos(f.credito), csv: (f) => f.credito },
      { titulo: 'Transferencia', num: true, texto: (f) => pesos(f.transferencia), csv: (f) => f.transferencia },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
    ],
    resumen: (filas) => {
      const total = filas.reduce((s, f) => s + f.total, 0);
      const ventas = filas.reduce((s, f) => s + f.ventas, 0);
      return [
        ['Total vendido', pesos(total)],
        ['N° de ventas', ventas],
        ['Venta promedio', pesos(ventas ? total / ventas : 0)],
        ['Promedio por día', pesos(filas.length ? total / filas.length : 0)],
      ];
    },
  },
  producto: {
    titulo: 'Ventas por producto',
    fechas: true,
    cargar: (d, h) => llamar('reporteVentasPorProducto', d, h),
    columnas: [
      { titulo: 'Código', texto: (f) => f.codigo || '' },
      { titulo: 'Producto', texto: (f) => f.nombre },
      { titulo: 'Cantidad', num: true, texto: (f) => cantidad(f.cantidad), csv: (f) => String(f.cantidad).replace('.', ',') },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
      { titulo: 'Ganancia estimada', num: true, texto: (f) => pesos(f.ganancia_estimada), csv: (f) => Math.round(f.ganancia_estimada) },
    ],
    resumen: (filas) => [
      ['Productos distintos', filas.length],
      ['Total vendido', pesos(filas.reduce((s, f) => s + f.total, 0))],
      ['Ganancia estimada', pesos(filas.reduce((s, f) => s + f.ganancia_estimada, 0))],
    ],
  },
  bajo: {
    titulo: 'Stock bajo o negativo',
    fechas: false,
    cargar: () => llamar('reporteStockBajo'),
    columnas: [
      { titulo: 'Código', texto: (f) => f.codigo || '' },
      { titulo: 'Producto', texto: (f) => f.nombre },
      { titulo: 'Categoría', texto: (f) => f.categoria },
      { titulo: 'Stock', num: true, texto: (f) => cantidad(f.stock), csv: (f) => String(f.stock).replace('.', ',') },
      { titulo: 'Mínimo', num: true, texto: (f) => cantidad(f.stock_minimo), csv: (f) => String(f.stock_minimo).replace('.', ',') },
    ],
    resumen: (filas) => [
      ['Con stock negativo', filas.filter((f) => f.stock < 0).length],
      ['Bajo el mínimo', filas.filter((f) => f.stock >= 0).length],
    ],
  },
  inventario: {
    titulo: 'Inventario valorizado',
    fechas: false,
    cargar: async () => {
      const r = await llamar('reporteInventario');
      REPORTES.inventario.totales = r;
      return r.filas;
    },
    columnas: [
      { titulo: 'Código', texto: (f) => f.codigo || '' },
      { titulo: 'Producto', texto: (f) => f.nombre },
      { titulo: 'Categoría', texto: (f) => f.categoria },
      { titulo: 'Stock', num: true, texto: (f) => cantidad(f.stock), csv: (f) => String(f.stock).replace('.', ',') },
      { titulo: 'Costo', num: true, texto: (f) => pesos(f.costo), csv: (f) => f.costo },
      { titulo: 'Precio', num: true, texto: (f) => pesos(f.precio), csv: (f) => f.precio },
      { titulo: 'Valor a costo', num: true, texto: (f) => pesos(Math.max(f.stock, 0) * f.costo), csv: (f) => Math.round(Math.max(f.stock, 0) * f.costo) },
    ],
    resumen: (filas) => [
      ['Productos', filas.length],
      ['Valor a costo', pesos(REPORTES.inventario.totales.valorCosto)],
      ['Valor a precio de venta', pesos(REPORTES.inventario.totales.valorVenta)],
    ],
  },
};

let ultimoReporte = null;

async function verReporte() {
  const tipo = $('#r-tipo').value;
  const def = REPORTES[tipo];
  const desde = $('#r-desde').value;
  const hasta = $('#r-hasta').value;
  if (def.fechas && (!desde || !hasta || desde > hasta)) return aviso('Revise las fechas', 'error');
  const filas = await def.cargar(desde, hasta);
  ultimoReporte = { def, filas, subtitulo: def.fechas ? `Del ${fecha(desde)} al ${fecha(hasta)}` : `Al ${fecha(hoyISO())}` };
  $('#r-resumen').innerHTML = def
    .resumen(filas)
    .map(([k, v]) => `<div class="dato"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`)
    .join('');
  $('#r-tabla thead').innerHTML = `<tr>${def.columnas.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.titulo)}</th>`).join('')}</tr>`;
  $('#r-tabla tbody').innerHTML = filas.length
    ? filas
        .map((f) => `<tr>${def.columnas.map((c) => `<td class="${c.num ? 'num' : ''}">${esc(c.texto(f))}</td>`).join('')}</tr>`)
        .join('')
    : `<tr><td colspan="${def.columnas.length}" class="vacio">Sin datos para este período.</td></tr>`;
}

function actualizarFechasReporte() {
  const conFechas = REPORTES[$('#r-tipo').value].fechas;
  for (const l of $$('.r-fechas')) l.hidden = !conFechas;
}

$('#r-tipo').addEventListener('change', () => {
  actualizarFechasReporte();
  verReporte().catch(error);
});
$('#r-ver').addEventListener('click', () => verReporte().catch(error));
$('#r-csv').addEventListener('click', async () => {
  if (!ultimoReporte) return;
  const { def, filas } = ultimoReporte;
  const nombre = `${def.titulo.replace(/\s+/g, '_')}_${hoyISO()}.csv`;
  const r = await window.caja.exportarCSV(nombre, csv(def.columnas, filas));
  if (r.ok) aviso(`Guardado en ${r.valor}`, 'ok');
  else if (r.error !== 'cancelado') error(r.error);
});
$('#r-imprimir').addEventListener('click', () => {
  if (!ultimoReporte) return;
  const { def, filas, subtitulo } = ultimoReporte;
  imprimir(documentoTabla(def.titulo, subtitulo, def.columnas, filas, config));
});

alMostrar.reportes = async () => {
  if (!$('#r-desde').value) $('#r-desde').value = hoyISO(-6);
  if (!$('#r-hasta').value) $('#r-hasta').value = hoyISO();
  actualizarFechasReporte();
  await verReporte();
};

// ------------------------------------------------------------------
// CONFIGURACIÓN
// ------------------------------------------------------------------
const CASILLAS = ['imprimir_al_vender', 'imprimir_sin_preguntar'];

alMostrar.config = async () => {
  await cargarConfig();
  const form = $('#cfg-form');
  const impresoras = await window.caja.impresoras();
  const sel = $('#cfg-impresora');
  sel.innerHTML =
    '<option value="">(Preguntar o usar la predeterminada de Windows)</option>' +
    impresoras.map((p) => `<option value="${esc(p.nombre)}">${esc(p.nombre)}${p.predeterminada ? ' (predeterminada)' : ''}</option>`).join('');
  if (config.impresora && !impresoras.some((p) => p.nombre === config.impresora)) {
    sel.insertAdjacentHTML('beforeend', `<option value="${esc(config.impresora)}">${esc(config.impresora)} (no conectada)</option>`);
  }
  const bodegas = await llamar('listarBodegas');
  $('#cfg-bodega').innerHTML = bodegas.map((b) => `<option value="${b.id}">${esc(b.nombre)}</option>`).join('');
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.name === 'bodega_venta') el.value = config.bodega_venta || (bodegas[0] && bodegas[0].id) || '';
    else if (CASILLAS.includes(el.name)) el.checked = config[el.name] === '1';
    else el.value = config[el.name] ?? '';
  }
  await dibujarUsuarios();
  const info = await window.caja.info();
  $('#cfg-archivo').textContent = info.archivoDatos;
  $('#cfg-respaldos').textContent = info.carpetaRespaldos;
  $('#cfg-version').textContent = `CajaLuz versión ${info.version}`;
};

$('#cfg-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const valores = {};
  for (const el of e.target.elements) {
    if (!el.name) continue;
    valores[el.name] = CASILLAS.includes(el.name) ? (el.checked ? '1' : '0') : el.value;
  }
  try {
    config = await llamar('guardarConfig', valores);
    aviso('Configuración guardada', 'ok');
  } catch (err) {
    error(err);
  }
});
$('#cfg-abrir').addEventListener('click', () => window.caja.abrirCarpetaDatos());
$('#cfg-respaldar').addEventListener('click', async () => {
  const r = await window.caja.respaldarAhora();
  if (r.ok) aviso(`Respaldo guardado en ${r.valor}`, 'ok');
  else if (r.error !== 'cancelado') error(r.error);
});

// ------------------------------------------------------------------
// Atajos de teclado
// ------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  if (!usuario || document.querySelector('dialog[open]')) return;
  if (e.key === 'F1') {
    e.preventDefault();
    mostrarVista('vender');
  } else if (e.key === 'F2') {
    e.preventDefault();
    if (vistaActual === 'vender') $('#v-buscar').focus();
  } else if (e.key === 'F9' && vistaActual === 'vender') {
    e.preventDefault();
    cobrar();
  } else if (e.key === 'Escape' && vistaActual === 'vender' && venta.items.length) {
    if (confirm('¿Cancelar la venta actual?')) limpiarVenta();
  }
});

// ------------------------------------------------------------------
// Ingreso con usuario y PIN
// ------------------------------------------------------------------
let elegidoIngreso = null;

function mostrarUsuario() {
  $('#u-nombre').textContent = usuario.nombre;
  $('#u-nombre').title = NOMBRE_ROL[usuario.rol];
}

async function mostrarIngreso() {
  usuario = null;
  elegidoIngreso = null;
  document.body.classList.remove('rol-admin', 'rol-cajero');
  $('#alertas-btn').hidden = true;
  $('#ingreso').hidden = false;
  for (const d of $$('dialog[open]')) d.close();
  const { hayUsuarios } = await pedir(window.caja.sesion);
  $('#ing-primero').hidden = hayUsuarios;
  $('#ing-usuarios').hidden = !hayUsuarios;
  $('#ing-pin').hidden = true;
  if (!hayUsuarios) {
    $('#ing-primero').reset();
    $('#ing-primero').nombre.focus();
    return;
  }
  const lista = await pedir(window.caja.usuariosIngreso);
  $('#ing-lista').innerHTML = lista
    .map(
      (u) => `<button type="button" data-id="${u.id}" data-nombre="${esc(u.nombre)}">
        <strong>${esc(u.nombre)}</strong><span>${NOMBRE_ROL[u.rol]}</span></button>`
    )
    .join('');
  if (lista.length === 1) elegirIngreso($('#ing-lista button'));
}

function elegirIngreso(boton) {
  elegidoIngreso = Number(boton.dataset.id);
  for (const b of $$('#ing-lista button')) b.classList.toggle('activo', b === boton);
  $('#ing-quien').textContent = boton.dataset.nombre;
  $('#ing-error').textContent = '';
  $('#ing-pin').hidden = false;
  $('#ing-pin-input').value = '';
  $('#ing-pin-input').focus();
}

async function entrar(u) {
  usuario = u;
  document.body.classList.add(`rol-${u.rol}`);
  mostrarUsuario();
  $('#ingreso').hidden = true;
  await cargarConfig();
  limpiarVenta();
  const caja = await actualizarEstadoCaja();
  mostrarVista(caja ? 'vender' : 'caja');
}

async function cerrarSesion(sinPreguntar = false) {
  if (!sinPreguntar && venta.items.length && !confirm('Hay una venta sin cobrar. ¿Salir de todas formas?')) return;
  venta.items = [];
  await window.caja.salir();
  await mostrarIngreso();
}

$('#ing-lista').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-id]');
  if (b) elegirIngreso(b);
});
$('#ing-teclado').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.tecla === 'entrar') return;
  const inp = $('#ing-pin-input');
  if (b.dataset.tecla === 'borrar') inp.value = inp.value.slice(0, -1);
  else if (inp.value.length < 8) inp.value += b.textContent;
  inp.focus();
});
$('#ing-pin').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!elegidoIngreso) return;
  try {
    await entrar(await pedir(window.caja.ingresar, elegidoIngreso, $('#ing-pin-input').value));
  } catch (err) {
    $('#ing-error').textContent = err.message;
    $('#ing-pin-input').value = '';
    $('#ing-pin-input').focus();
  }
});
$('#ing-primero').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.pin.value !== f.pin2.value) {
    $('#ing-primero-error').textContent = 'Los dos PIN no coinciden';
    return;
  }
  try {
    await entrar(await pedir(window.caja.crearPrimerAdmin, { nombre: f.nombre.value, pin: f.pin.value }));
    aviso('Administrador creado. Puede agregar cajeros en Configuración.', 'ok');
  } catch (err) {
    $('#ing-primero-error').textContent = err.message;
  }
});
$('#u-salir').addEventListener('click', () => cerrarSesion().catch(error));
$('#alertas-btn').addEventListener('click', () => {
  subStock = 'alertas';
  mostrarVista('stock');
});

// ------------------------------------------------------------------
// Inicio
// ------------------------------------------------------------------
(async () => {
  try {
    dibujarCarrito();
    const { usuario: u } = await pedir(window.caja.sesion);
    if (u) await entrar(u);
    else await mostrarIngreso();
  } catch (e) {
    error(e);
  }
})();
