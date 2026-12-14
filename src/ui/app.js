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
          <span>${esc(p.nombre)}</span>
          <span class="detalle">${esc(p.codigo || 's/código')} · ${pesos(p.precio)} · stock <span class="${claseStock(p)}">${cantidad(p.stock)}</span></span>
        </li>`
      )
      .join('');
    lista.hidden = resultados.length === 0;
  }

  function separar(texto) {
    const m = conCantidad && texto.match(/^\s*(\d+(?:[.,]\d+)?)\s*\*\s*(.+)$/);
    return m ? { cant: leerCantidad(m[1]), texto: m[2].trim() } : { cant: 1, texto: texto.trim() };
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

  function elegir(p, cant) {
    cerrar();
    input.value = '';
    alElegir(p, cant);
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
      const { cant, texto } = separar(input.value);
      if (!texto) return;
      try {
        // El lector de código de barras escribe el código y presiona Enter: primero se busca exacto.
        const exacto = await llamar('productoPorCodigo', texto);
        if (exacto) return elegir(exacto, cant);
        if (!resultados.length) await buscar();
        if (marcado >= 0 && resultados[marcado]) return elegir(resultados[marcado], cant);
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
    const { cant } = separar(input.value);
    elegir(resultados[Number(li.dataset.i)], cant);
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
}

$('#menu').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b) mostrarVista(b.dataset.vista);
});

async function actualizarEstadoCaja() {
  const caja = await llamar('cajaAbierta');
  const el = $('#estado-caja');
  if (caja) {
    el.textContent = `Caja abierta desde ${fechaHora(caja.apertura)}`;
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
  if (p.stock - enCarrito < 0) aviso(`Atención: "${p.nombre}" queda con stock ${cantidad(p.stock - enCarrito)}`, 'error');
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
        <div class="pedido-nombre">${esc(it.producto.nombre)}<span class="ayuda">${pesos(it.precio)} c/u</span></div>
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

function dibujarBotones() {
  const lista = catalogo.categoria
    ? catalogo.productos.filter((p) => (p.categoria || SIN_CATEGORIA) === catalogo.categoria)
    : catalogo.productos;
  $('#v-botones').innerHTML = lista.length
    ? lista
        .map(
          (p) => `<button class="prod ${claseCategoria(p.categoria)}" data-id="${p.id}">
            <span class="prod-nombre">${esc(p.nombre)}</span>
            <span class="prod-precio">${pesos(p.precio)}</span>
            <span class="prod-stock ${claseStock(p)}">Stock ${cantidad(p.stock)}</span>
            <span class="prod-marca" hidden></span>
          </button>`
        )
        .join('')
    : `<p class="vacio">${esAdmin() ? 'No hay productos. Créelos en la pestaña Productos.' : 'No hay productos cargados. Avise al administrador.'}</p>`;
  marcarBotones();
}

// Muestra sobre cada botón cuántas unidades van en el pedido.
function marcarBotones() {
  const enPedido = new Map(venta.items.map((it) => [it.producto.id, it.cantidad]));
  for (const b of $$('#v-botones .prod')) {
    const c = enPedido.get(Number(b.dataset.id));
    const marca = b.querySelector('.prod-marca');
    marca.hidden = !c;
    marca.textContent = c ? cantidad(c) : '';
    b.classList.toggle('en-pedido', !!c);
  }
}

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
  const p = catalogo.productos.find((x) => x.id === Number(b.dataset.id));
  if (p) agregarAlCarrito(p, 1);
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

crearBuscador($('#v-buscar'), $('#v-sugerencias'), agregarAlCarrito, { conCantidad: true });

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
            <td>${esc(p.nombre)}</td>
            <td>${esc(p.categoria)}</td>
            <td class="num">${pesos(p.costo)}</td>
            <td class="num">${pesos(p.precio)}</td>
            <td class="num ${claseStock(p)}">${cantidad(p.stock)}</td>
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
  let p = { id: '', codigo: '', nombre: '', categoria: '', costo: 0, precio: 0, stock: 0, stock_minimo: 0, activo: 1 };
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
  const TIPOS = { venta: 'Venta', entrada: 'Entrada', ajuste: 'Ajuste', anulacion: 'Anulación', inicial: 'Stock inicial' };
  const filas = movs
    .map(
      (m) => `<tr><td>${fechaHora(m.fecha)}</td><td>${TIPOS[m.tipo] || esc(m.tipo)}</td>
        <td>${esc(m.referencia)}${m.nota ? ` <span class="ayuda">${esc(m.nota)}</span>` : ''}</td>
        <td class="num ${m.cantidad < 0 ? 'negativo' : ''}">${m.cantidad > 0 ? '+' : ''}${cantidad(m.cantidad)}</td>
        <td class="num">${cantidad(m.stock_resultante)}</td></tr>`
    )
    .join('');
  mostrarDetalle(
    `<h2>${esc(p.nombre)}</h2>
     <p class="ayuda">Stock actual: <strong class="${claseStock(p)}">${cantidad(p.stock)}</strong> · últimos ${movs.length} movimientos</p>
     <table class="tabla"><thead><tr><th>Fecha</th><th>Tipo</th><th>Referencia</th><th class="num">Cantidad</th><th class="num">Stock</th></tr></thead>
     <tbody>${filas || '<tr><td colspan="5" class="vacio">Sin movimientos</td></tr>'}</tbody></table>`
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
// STOCK: entradas y ajustes
// ------------------------------------------------------------------
const entrada = [];

function dibujarEntrada() {
  $('#e-tabla tbody').innerHTML = entrada.length
    ? entrada
        .map(
          (it, i) => `<tr>
          <td>${esc(it.producto.nombre)}</td>
          <td class="num ${claseStock(it.producto)}">${cantidad(it.producto.stock)}</td>
          <td class="num"><input class="cant" data-i="${i}" data-campo="cantidad" value="${cantidad(it.cantidad)}"></td>
          <td class="num"><input class="costo" data-i="${i}" data-campo="costo" value="${it.costo}"></td>
          <td class="num"><button class="mini peligro" data-quitar="${i}">✕</button></td>
        </tr>`
        )
        .join('')
    : '<tr><td colspan="5" class="vacio">Escanee los productos que llegaron.</td></tr>';
}

crearBuscador(
  $('#e-buscar'),
  $('#e-sugerencias'),
  (p, cant) => {
    const ya = entrada.find((it) => it.producto.id === p.id);
    if (ya) ya.cantidad += cant;
    else entrada.push({ producto: p, cantidad: cant, costo: p.costo });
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
      items: entrada.map((it) => ({ producto_id: it.producto.id, cantidad: it.cantidad, costo: it.costo })),
    });
    aviso(`Entrada guardada: ${entrada.length} productos`, 'ok');
    entrada.length = 0;
    $('#e-ref').value = '';
    dibujarEntrada();
    dibujarStockBajo();
  } catch (e) {
    error(e);
  }
});

let productoAjuste = null;
crearBuscador($('#a-buscar'), $('#a-sugerencias'), (p) => {
  productoAjuste = p;
  $('#a-detalle').hidden = false;
  $('#a-nombre').textContent = p.nombre;
  $('#a-actual').textContent = cantidad(p.stock);
  $('#a-actual').className = claseStock(p);
  $('#a-contado').value = '';
  $('#a-contado').focus();
});
async function guardarAjuste() {
  if (!productoAjuste) return;
  const contado = leerCantidad($('#a-contado').value);
  if (!Number.isFinite(contado)) return aviso('Escriba la cantidad contada', 'error');
  try {
    const p = await llamar('ajustarStock', {
      producto_id: productoAjuste.id,
      stock_contado: contado,
      nota: $('#a-nota').value,
    });
    aviso(`${p.nombre}: stock ajustado a ${cantidad(p.stock)}`, 'ok');
    productoAjuste = null;
    $('#a-detalle').hidden = true;
    $('#a-buscar').focus();
    dibujarStockBajo();
  } catch (e) {
    error(e);
  }
}
$('#a-guardar').addEventListener('click', guardarAjuste);
$('#a-contado').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') guardarAjuste();
});

async function dibujarStockBajo() {
  const lista = await llamar('reporteStockBajo');
  $('#a-bajo tbody').innerHTML = lista.length
    ? lista
        .map((p) => `<tr><td>${esc(p.nombre)}</td><td class="num ${claseStock(p)}">${cantidad(p.stock)}</td><td class="num">${cantidad(p.stock_minimo)}</td></tr>`)
        .join('')
    : '<tr><td colspan="3" class="vacio">Todo en orden.</td></tr>';
}

alMostrar.stock = async () => {
  dibujarEntrada();
  await dibujarStockBajo();
  $('#e-buscar').focus();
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
  for (const el of form.elements) {
    if (!el.name) continue;
    if (CASILLAS.includes(el.name)) el.checked = config[el.name] === '1';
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
  $('#u-nombre').textContent = `${usuario.nombre} · ${NOMBRE_ROL[usuario.rol]}`;
}

async function mostrarIngreso() {
  usuario = null;
  elegidoIngreso = null;
  document.body.classList.remove('rol-admin', 'rol-cajero');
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
