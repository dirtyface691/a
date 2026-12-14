'use strict';
/* global pesos, cantidad, leerPesos, leerCantidad, esc, fechaHora, fecha, hoyISO, NOMBRE_MEDIO,
   documentoVenta, documentoCierre, documentoTabla, documentoDia, documentoDevolucion, documentoOrden, csv */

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

const NOMBRE_ROL = { admin: 'Administrador', cajero: 'Cajero', bodeguero: 'Bodeguero' };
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
  if (!usuario || (boton && boton.dataset.roles && !boton.dataset.roles.split(' ').includes(usuario.rol))) return;
  vistaActual = nombre;
  for (const b of $$('#menu button')) b.classList.toggle('activo', b.dataset.vista === nombre);
  for (const v of $$('.vista')) v.classList.toggle('activa', v.id === `vista-${nombre}`);
  if (alMostrar[nombre]) alMostrar[nombre]().catch(error);
  actualizarAlertas().catch(() => {});
}

async function actualizarAlertas() {
  const btn = $('#alertas-btn');
  if (!usuario || !['admin', 'bodeguero'].includes(usuario.rol)) {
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
// calc: el cálculo del programa (promociones, descuentos y total) para el pedido actual.
const venta = { items: [], medio: 'efectivo', ultimo: -1, calc: null, cliente: null, descuento: null, pagos: [] };
const catalogo = { productos: [], categoria: '' };
const SIN_CATEGORIA = '\u0000sin';

function totalVenta() {
  return venta.calc ? venta.calc.total : venta.items.reduce((s, it) => s + Math.round(it.cantidad * it.precio), 0);
}

function datosVenta() {
  return {
    items: venta.items.map((it) => ({ producto_id: it.producto.id, cantidad: it.cantidad, descuento_pct: it.descuento_pct || 0 })),
    descuento: venta.descuento,
  };
}

// Pide al programa el cálculo con promociones y descuentos. Si llega una respuesta vieja, se descarta.
let consultaCalculo = 0;
async function recalcular() {
  const n = ++consultaCalculo;
  if (!venta.items.length) {
    venta.calc = null;
    return dibujarTotales();
  }
  try {
    const calc = await llamar('calcularVenta', datosVenta());
    if (n !== consultaCalculo) return;
    venta.calc = calc;
    dibujarLineas();
    dibujarTotales();
  } catch (e) {
    error(e);
  }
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
  // Mientras llega el cálculo, se muestran las líneas sin promociones.
  if (venta.calc && venta.calc.lineas.length !== venta.items.length) venta.calc = null;
  dibujarLineas();
  dibujarTotales();
  marcarBotones();
  recalcular();
}

function dibujarLineas() {
  const ul = $('#v-carrito');
  const lineas = venta.calc && venta.calc.lineas.length === venta.items.length ? venta.calc.lineas : null;
  ul.innerHTML = venta.items
    .map((it, i) => {
      const l = lineas && lineas[i];
      const subtotal = l ? l.subtotal : Math.round(it.cantidad * it.precio);
      const etiqueta = l && l.descuento
        ? `<span class="promo">${l.promocion ? esc(l.promocion) : `Descuento ${it.descuento_pct} %`} · −${pesos(l.descuento)}</span>`
        : '';
      return `<li class="${i === venta.ultimo ? 'reciente' : ''}">
        <div class="pedido-nombre">${esc(nombreProducto(it.producto))}
          <span class="ayuda"><button class="enlace" data-linea="${i}" title="Descuento a este producto">${pesos(it.precio)} ${esGranel(it.producto) ? `por ${UNIDAD[it.producto.unidad]}` : 'c/u'}</button></span>${etiqueta}</div>
        <div class="pedido-cant">
          <button class="paso" data-menos="${i}" title="Uno menos">−</button>
          <input class="cant" data-i="${i}" value="${cantidad(it.cantidad)}">
          <button class="paso" data-mas="${i}" title="Uno más">+</button>
        </div>
        <strong class="pedido-subtotal">${l && l.descuento ? `<s>${pesos(l.bruto)}</s> ` : ''}${pesos(subtotal)}</strong>
        <button class="mini peligro" data-quitar="${i}" title="Quitar">✕</button>
      </li>`;
    })
    .join('');
  const reciente = ul.querySelector('.reciente');
  if (reciente) reciente.scrollIntoView({ block: 'nearest' });
  $('#v-vacio').hidden = venta.items.length > 0;
}

function dibujarTotales() {
  const total = totalVenta();
  $('#v-total').textContent = pesos(total);
  const unidades = venta.items.reduce((s, it) => s + it.cantidad, 0);
  $('#v-items').textContent = `${cantidad(unidades)} ${unidades === 1 ? 'producto' : 'productos'}`;
  const c = venta.calc;
  const desglose = $('#v-desglose');
  const hayDescuentos = c && c.bruto !== c.total;
  desglose.hidden = !hayDescuentos;
  if (hayDescuentos) {
    desglose.innerHTML = `<div><span>Sin descuentos</span><span>${pesos(c.bruto)}</span></div>
      ${c.ahorroPromociones ? `<div><span>Promociones</span><span>−${pesos(c.ahorroPromociones)}</span></div>` : ''}
      ${c.bruto - c.subtotal - c.ahorroPromociones ? `<div><span>Descuentos por producto</span><span>−${pesos(c.bruto - c.subtotal - c.ahorroPromociones)}</span></div>` : ''}
      ${c.descuento ? `<div><span>Descuento a la venta</span><span>−${pesos(c.descuento)}</span></div>` : ''}`;
  }
  $('#v-descuento').textContent = venta.descuento
    ? `Descuento a la venta: ${venta.descuento.tipo === 'porcentaje' ? `${venta.descuento.valor} %` : pesos(venta.descuento.valor)} (cambiar)`
    : 'Descuento a toda la venta…';
  dibujarBilletes(total);
  calcularVuelto();
  dibujarMixto();
}

// Descuento a una línea (en %) y, para el administrador, cambio de precio.
function descuentoLinea(i) {
  const it = venta.items[i];
  if (!it) return;
  mostrarDetalle(
    `<h2>${esc(nombreProducto(it.producto))}</h2>
     <p class="ayuda">Precio de lista ${pesos(it.producto.precio)}. ${esAdmin() ? '' : `Un cajero puede descontar hasta ${esc(config.descuento_max_cajero || '0')} % en total; más que eso pide el PIN del administrador al cobrar.`}</p>
     <label>Descuento a este producto (%) <input id="det-desc" type="text" inputmode="decimal" value="${it.descuento_pct || ''}" placeholder="0"></label>`,
    [
      {
        texto: 'Aplicar',
        clase: 'primario',
        accion: () => {
          const pct = leerCantidad($('#det-desc').value || '0');
          if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
            aviso('El descuento debe estar entre 0 y 100 %', 'error');
            return true;
          }
          it.descuento_pct = pct;
          venta.ultimo = i;
          dibujarCarrito();
        },
      },
    ]
  );
  $('#det-desc').select();
}

function pedirDescuentoVenta() {
  const d = venta.descuento || { tipo: 'porcentaje', valor: '' };
  mostrarDetalle(
    `<h2>Descuento a toda la venta</h2>
     <div class="fila">
       <label>Tipo <select id="det-dtipo"><option value="porcentaje">Porcentaje (%)</option><option value="monto">Monto ($)</option></select></label>
       <label>Valor <input id="det-dvalor" type="text" inputmode="decimal" value="${esc(d.valor)}"></label>
     </div>`,
    [
      { texto: 'Quitar descuento', accion: () => { venta.descuento = null; dibujarCarrito(); } },
      {
        texto: 'Aplicar',
        clase: 'primario',
        accion: () => {
          const tipo = $('#det-dtipo').value;
          const valor = tipo === 'monto' ? leerPesos($('#det-dvalor').value) : leerCantidad($('#det-dvalor').value);
          if (!Number.isFinite(valor) || valor <= 0) {
            venta.descuento = null;
          } else {
            venta.descuento = { tipo, valor };
          }
          dibujarCarrito();
        },
      },
    ]
  );
  $('#det-dtipo').value = d.tipo;
  $('#det-dvalor').select();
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
  venta.calc = null;
  venta.descuento = null;
  venta.pagos = [];
  elegirCliente(null);
  $('#v-pago').value = '';
  $('#v-vale').value = '';
  $('#v-vale-saldo').textContent = '';
  elegirMedio('efectivo');
  dibujarCarrito();
  $('#v-buscar').focus();
}

function elegirMedio(m) {
  venta.medio = m;
  for (const b of $$('#v-medios .medio')) b.classList.toggle('activo', b.dataset.medio === m);
  $('#v-bloque-efectivo').hidden = m !== 'efectivo';
  $('#v-bloque-vale').hidden = m !== 'vale';
  $('#v-bloque-mixto').hidden = m !== 'mixto';
  if (m === 'cuenta' && !venta.cliente) elegirClienteVenta();
  if (m === 'mixto') {
    if (!venta.pagos.length) venta.pagos = [{ medio: 'efectivo', monto: '' }, { medio: 'debito', monto: '' }];
    dibujarMixto(true);
  }
  if (m === 'vale') $('#v-vale').focus();
}

// ---------- pago dividido en varios medios ----------
const MEDIOS_MIXTO = ['efectivo', 'debito', 'credito', 'transferencia', 'vale', 'cuenta'];

function dibujarMixto(rehacer = false) {
  if (venta.medio !== 'mixto') return;
  const cont = $('#v-pagos');
  if (rehacer || cont.children.length !== venta.pagos.length) {
    cont.innerHTML = venta.pagos
      .map(
        (pg, i) => `<div class="pago-fila">
          <select data-i="${i}" data-campo="medio">${MEDIOS_MIXTO.map((m) => `<option value="${m}" ${pg.medio === m ? 'selected' : ''}>${NOMBRE_MEDIO[m]}</option>`).join('')}</select>
          <input data-i="${i}" data-campo="monto" type="text" inputmode="numeric" placeholder="$0" value="${pg.monto === '' ? '' : pg.monto}">
          <input data-i="${i}" data-campo="referencia" type="text" placeholder="Código vale" value="${esc(pg.referencia || '')}" ${pg.medio === 'vale' ? '' : 'hidden'}>
          <button class="mini peligro" data-quitar-pago="${i}" title="Quitar">✕</button>
        </div>`
      )
      .join('');
  }
  const pagado = venta.pagos.reduce((s, pg) => s + (Number(pg.monto) || 0), 0);
  const falta = totalVenta() - pagado;
  const el = $('#v-mixto-estado');
  el.innerHTML = falta > 0 ? `Falta: <strong class="negativo">${pesos(falta)}</strong>` : `Vuelto: <strong>${pesos(-falta)}</strong>`;
}

$('#v-pagos').addEventListener('input', (e) => {
  const el = e.target.closest('[data-campo]');
  if (!el) return;
  const pg = venta.pagos[Number(el.dataset.i)];
  if (el.dataset.campo === 'monto') pg.monto = leerPesos(el.value);
  else if (el.dataset.campo === 'medio') {
    pg.medio = el.value;
    if (pg.medio === 'cuenta' && !venta.cliente) elegirClienteVenta();
    return dibujarMixto(true);
  } else pg.referencia = el.value;
  dibujarMixto();
});
$('#v-pagos').addEventListener('change', (e) => {
  if (e.target.matches('select')) {
    venta.pagos[Number(e.target.dataset.i)].medio = e.target.value;
    dibujarMixto(true);
  }
});
$('#v-pagos').addEventListener('click', (e) => {
  const b = e.target.closest('[data-quitar-pago]');
  if (!b) return;
  venta.pagos.splice(Number(b.dataset.quitarPago), 1);
  dibujarMixto(true);
});
$('#v-pago-agregar').addEventListener('click', () => {
  const pagado = venta.pagos.reduce((s, pg) => s + (Number(pg.monto) || 0), 0);
  venta.pagos.push({ medio: 'efectivo', monto: Math.max(0, totalVenta() - pagado) || '' });
  dibujarMixto(true);
});

// ---------- vale de cambio ----------
let temporizadorVale = null;
$('#v-vale').addEventListener('input', () => {
  clearTimeout(temporizadorVale);
  temporizadorVale = setTimeout(async () => {
    const codigo = $('#v-vale').value.trim();
    if (codigo.length < 4) return ($('#v-vale-saldo').textContent = '');
    try {
      const v = await llamar('consultarVale', codigo);
      $('#v-vale-saldo').textContent = `Saldo del vale: ${pesos(v.saldo)}${v.saldo < totalVenta() ? ' (no alcanza: use "Dividir el pago")' : ''}`;
    } catch (e) {
      $('#v-vale-saldo').textContent = e.message;
    }
  }, 250);
});

// ---------- cliente de la venta ----------
function elegirCliente(c) {
  venta.cliente = c;
  $('#v-cliente-nombre').textContent = c ? `${c.nombre}${c.saldo ? ` (debe ${pesos(c.saldo)})` : ''}` : 'sin cliente';
  $('#v-cliente-quitar').hidden = !c;
}

async function elegirClienteVenta() {
  mostrarDetalle(
    `<h2>Cliente de la venta</h2>
     <input id="det-cbuscar" type="search" placeholder="Nombre, RUT o teléfono">
     <ul id="det-clientes" class="lista-elegir"></ul>
     <details class="nuevo-cliente"><summary>Cliente nuevo</summary>
       <div class="fila"><label>Nombre <input id="det-cnombre" type="text"></label><label>RUT <input id="det-crut" type="text"></label></div>
       <div class="fila"><label>Teléfono <input id="det-ctel" type="text"></label></div>
       <button class="primario" id="det-ccrear">Crear y elegir</button>
       ${esAdmin() ? '' : '<p class="ayuda">El crédito (fiado) para clientes nuevos lo asigna el administrador.</p>'}
     </details>`
  );
  const buscar = async () => {
    const lista = await llamar('listarClientes', $('#det-cbuscar').value);
    $('#det-clientes').innerHTML = lista.length
      ? lista
          .slice(0, 30)
          .map(
            (c) => `<li data-cliente="${c.id}"><strong>${esc(c.nombre)}</strong> <span class="ayuda">${esc(c.rut || '')} ${esc(c.telefono || '')}</span>
              <span class="ayuda">${c.saldo ? `debe ${pesos(c.saldo)}` : ''}${c.limite_credito ? ` · crédito ${pesos(c.limite_credito)}` : ''}</span></li>`
          )
          .join('')
      : '<li class="vacio">Sin resultados</li>';
    $('#det-clientes').onclick = (e) => {
      const li = e.target.closest('[data-cliente]');
      if (!li) return;
      elegirCliente(lista.find((c) => c.id === Number(li.dataset.cliente)));
      $('#dlg-detalle').close();
    };
  };
  $('#det-cbuscar').addEventListener('input', () => buscar().catch(error));
  $('#det-ccrear').addEventListener('click', async () => {
    try {
      const c = await llamar('guardarCliente', { nombre: $('#det-cnombre').value, rut: $('#det-crut').value, telefono: $('#det-ctel').value });
      elegirCliente({ ...c, saldo: 0 });
      $('#dlg-detalle').close();
    } catch (e) {
      error(e);
    }
  });
  await buscar();
  $('#det-cbuscar').focus();
}

$('#v-cliente-elegir').addEventListener('click', () => elegirClienteVenta().catch(error));
$('#v-cliente-quitar').addEventListener('click', () => elegirCliente(null));
$('#v-descuento').addEventListener('click', pedirDescuentoVenta);

// Pide el PIN del administrador en una ventana; devuelve el PIN o null si se cancela.
function pedirPinAdmin(motivo) {
  return new Promise((resolve) => {
    let listo = false;
    const terminar = (v) => {
      if (listo) return;
      listo = true;
      resolve(v);
    };
    mostrarDetalle(
      `<h2>Autorización del administrador</h2><p>${esc(motivo)}</p>
       <label>PIN del administrador <input id="det-pinadm" type="password" inputmode="numeric" autocomplete="off"></label>`,
      [{ texto: 'Autorizar', clase: 'primario', accion: () => terminar($('#det-pinadm').value.trim()) }]
    );
    $('#dlg-detalle').addEventListener('close', () => terminar(null), { once: true });
    $('#det-pinadm').focus();
    $('#det-pinadm').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        terminar($('#det-pinadm').value.trim());
        $('#dlg-detalle').close();
      }
    });
  });
}

let cobrando = false;
async function cobrar(pinAdmin = null) {
  if (cobrando || venta.items.length === 0) return;
  cobrando = true;
  $('#v-cobrar').disabled = true;
  let pedirAutorizacion = null;
  try {
    const datos = { ...datosVenta(), cliente_id: venta.cliente ? venta.cliente.id : null };
    if (venta.medio === 'mixto') {
      datos.pagos = venta.pagos.filter((pg) => Number(pg.monto) > 0).map((pg) => ({ medio: pg.medio, monto: Number(pg.monto), referencia: pg.referencia || '' }));
      if (!datos.pagos.length) throw new Error('Escriba los montos de cada medio de pago');
    } else if (venta.medio === 'efectivo') {
      datos.pagos = [{ medio: 'efectivo', monto: leerPesos($('#v-pago').value) || totalVenta() }];
    } else {
      datos.pagos = [{ medio: venta.medio, monto: totalVenta(), referencia: venta.medio === 'vale' ? $('#v-vale').value : '' }];
    }
    const v = await pedir(window.caja.vender, datos, pinAdmin);
    const mensaje = v.vuelto > 0 ? `Venta N° ${v.id} lista. Vuelto: ${pesos(v.vuelto)}` : `Venta N° ${v.id} lista: ${pesos(v.total)}`;
    limpiarVenta();
    aviso(mensaje, 'ok');
    if (config.imprimir_al_vender === '1') imprimir(documentoVenta(v, config));
    dibujarUltimasVentas();
    cargarCatalogo().catch(error);
  } catch (e) {
    if (/Pida autorización/.test(e.message)) pedirAutorizacion = e.message;
    else error(e);
    if (/abrir la caja/.test(e.message)) mostrarVista('caja');
  } finally {
    cobrando = false;
    $('#v-cobrar').disabled = false;
  }
  // Descuento mayor al permitido al cajero: se pide el PIN del administrador y se vuelve a cobrar.
  if (pedirAutorizacion) {
    const pin = await pedirPinAdmin(pedirAutorizacion);
    if (pin) await cobrar(pin);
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
            <span>N° ${v.id} · ${fechaHora(v.fecha).slice(11)} · ${NOMBRE_MEDIO[v.medio_pago] || esc(v.medio_pago)}${v.cliente ? ` · ${esc(v.cliente)}` : ''}</span>
            <span><strong>${pesos(v.total)}</strong> <button class="mini" data-venta="${v.id}">Ver</button></span>
          </li>`
        )
        .join('')
    : '<li><span>Aún no hay ventas en esta caja.</span></li>';
}

async function verVenta(id) {
  const v = await llamar('obtenerVenta', id);
  const filas = v.items
    .map(
      (it) => `<tr><td>${esc(it.nombre)}${it.promocion ? ` <span class="promo">${esc(it.promocion)}</span>` : ''}${it.devuelto ? ` <span class="ayuda">(devuelto ${cantidad(it.devuelto)})</span>` : ''}</td>
        <td class="num">${cantidad(it.cantidad)}</td><td class="num">${pesos(it.precio)}</td>
        <td class="num">${it.descuento ? `−${pesos(it.descuento)}` : ''}</td><td class="num">${pesos(it.subtotal)}</td></tr>`
    )
    .join('');
  const pagos = (v.pagos || []).map((p) => `${NOMBRE_MEDIO[p.medio] || esc(p.medio)} ${pesos(p.monto)}${p.referencia ? ` (${esc(p.referencia)})` : ''}`).join(' + ');
  const devs = (v.devoluciones || [])
    .map((d) => `<li>Devolución N° ${d.id} · ${fechaHora(d.fecha)} · ${pesos(d.total)} en ${NOMBRE_MEDIO[d.medio] || esc(d.medio)}${d.vale_codigo ? ` (vale ${esc(d.vale_codigo)})` : ''} · ${esc(d.motivo)}</li>`)
    .join('');
  const html = `<h2>Venta N° ${v.id} ${v.anulada ? '<span class="negativo">(ANULADA)</span>' : ''}</h2>
    <p class="ayuda">${fechaHora(v.fecha)} · ${pagos}${v.vuelto ? ` · vuelto ${pesos(v.vuelto)}` : ''}
    ${v.cliente ? `<br>Cliente: ${esc(v.cliente)}` : ''}
    ${v.cajero ? `<br>Cajero: ${esc(v.cajero)}` : ''}
    ${v.anulada && v.motivo_anulacion ? `<br>Motivo de anulación: ${esc(v.motivo_anulacion)}` : ''}
    ${v.anulada && v.nombre_anulo ? ` · autorizó ${esc(v.nombre_anulo)}` : ''}</p>
    <table class="tabla"><thead><tr><th>Producto</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Desc.</th><th class="num">Subtotal</th></tr></thead>
    <tbody>${filas}</tbody><tfoot>
    ${v.descuento ? `<tr><td colspan="4">Descuento a la venta</td><td class="num">−${pesos(v.descuento)}</td></tr>` : ''}
    <tr><td colspan="4">Total</td><td class="num">${pesos(v.total)}</td></tr></tfoot></table>
    ${devs ? `<h3>Devoluciones</h3><ul class="ayuda">${devs}</ul>` : ''}
    ${v.anulada || devs ? '' : '<label class="motivo">Motivo, solo si va a anular <input id="det-motivo" type="text" placeholder="Ej.: error al escanear"></label>'}
    ${v.anulada || devs || esAdmin() ? '' : '<label>PIN del administrador para autorizar la anulación <input id="det-pin" type="password" inputmode="numeric" autocomplete="off"></label>'}`;
  const botones = [{ texto: 'Reimprimir', accion: () => imprimir(documentoVenta(v, config)) }];
  const quedan = v.items.some((it) => it.cantidad - it.devuelto > 0);
  if (!v.anulada && quedan) {
    botones.unshift({ texto: 'Devolución o cambio', accion: () => setTimeout(() => abrirDevolucion(v), 0) });
  }
  if (!v.anulada && !devs) {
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

// ---------- devoluciones y cambios ----------
function abrirDevolucion(v) {
  const filas = v.items
    .filter((it) => it.cantidad - it.devuelto > 0)
    .map(
      (it) => `<tr><td>${esc(it.nombre)}</td><td class="num">${cantidad(it.cantidad - it.devuelto)}</td>
        <td class="num"><input class="cant" data-item="${it.id}" value="0"></td>
        <td><label class="check"><input type="checkbox" data-reingresa="${it.id}" checked> Vuelve a la venta</label></td></tr>`
    )
    .join('');
  mostrarDetalle(
    `<h2>Devolución de la venta N° ${v.id}</h2>
     <p class="ayuda">Escriba cuánto devuelve de cada producto. Si viene dañado, desmarque "Vuelve a la venta" (queda como merma).
       Para un <strong>cambio</strong>, elija "Vale de cambio" y use el vale como medio de pago en la nueva venta.</p>
     <table class="tabla"><thead><tr><th>Producto</th><th class="num">Puede devolver</th><th class="num">Devuelve</th><th></th></tr></thead><tbody>${filas}</tbody></table>
     <div class="fila separada">
       <label>Se devuelve en
         <select id="dv-medio">
           <option value="vale">Vale de cambio</option>
           <option value="efectivo">Efectivo de la caja</option>
           <option value="debito">Reverso débito</option>
           <option value="credito">Reverso crédito</option>
           <option value="transferencia">Transferencia</option>
           ${v.cliente_id ? '<option value="cuenta">Rebaja de la cuenta del cliente</option>' : ''}
         </select></label>
       <label>Motivo <input id="dv-motivo" type="text" placeholder="Ej.: talla equivocada"></label>
     </div>
     ${esAdmin() ? '' : '<label>PIN del administrador <input id="dv-pin" type="password" inputmode="numeric" autocomplete="off"></label>'}`,
    [
      {
        texto: 'Registrar devolución',
        clase: 'primario',
        accion: async () => {
          const items = $$('#det-contenido input[data-item]').map((inp) => ({
            venta_item_id: Number(inp.dataset.item),
            cantidad: leerCantidad(inp.value) || 0,
            reingresa: $(`#det-contenido [data-reingresa="${inp.dataset.item}"]`).checked,
          }));
          try {
            const d = await pedir(
              window.caja.devolver,
              { venta_id: v.id, items, medio: $('#dv-medio').value, motivo: $('#dv-motivo').value },
              esAdmin() ? '' : $('#dv-pin').value.trim()
            );
            aviso(`Devolución N° ${d.id}: ${pesos(d.total)}${d.vale_codigo ? `. Vale ${d.vale_codigo}` : ''}`, 'ok');
            imprimir(documentoDevolucion(d, v, config));
            cargarCatalogo().catch(error);
            if (alMostrar[vistaActual]) alMostrar[vistaActual]();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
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
  const linea = e.target.closest('[data-linea]');
  if (linea) return descuentoLinea(Number(linea.dataset.linea));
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
$('#v-cobrar').addEventListener('click', () => cobrar());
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
  mostrarSubProductos('lista');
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
  const dev = r.devoluciones || { cantidad: 0, total: 0, porMedio: {} };
  return `<div class="cifras">
    ${Object.entries(r.porMedio)
      .filter(([m, v]) => v.cantidad || ['efectivo', 'debito', 'credito', 'transferencia'].includes(m))
      .map(([m, v]) => `<div><span>${NOMBRE_MEDIO[m]} (${v.cantidad})</span><strong>${pesos(v.total)}</strong></div>`)
      .join('')}
    <div><span>Total ventas (${r.cantidadVentas})</span><strong>${pesos(r.totalVentas)}</strong></div>
    <div><span>Anuladas (${r.anuladas.cantidad})</span><strong>${pesos(r.anuladas.total)}</strong></div>
    ${dev.cantidad ? `<div><span>Devoluciones (${dev.cantidad})</span><strong>−${pesos(dev.total)}</strong></div>` : ''}
    ${r.descuentos ? `<div><span>Descuentos dados</span><strong>${pesos(r.descuentos)}</strong></div>` : ''}
  </div>
  <h3>Efectivo</h3>
  <div class="cifras">
    <div><span>Monto inicial</span><strong>${pesos(r.caja.monto_inicial)}</strong></div>
    <div><span>+ Ventas en efectivo</span><strong>${pesos(r.porMedio.efectivo.total)}</strong></div>
    ${r.ingresos ? `<div><span>+ Ingresos de dinero</span><strong>${pesos(r.ingresos)}</strong></div>` : ''}
    ${r.abonosEfectivo ? `<div><span>+ Abonos de clientes</span><strong>${pesos(r.abonosEfectivo)}</strong></div>` : ''}
    ${r.egresos ? `<div><span>− Retiros y pagos</span><strong>${pesos(r.egresos)}</strong></div>` : ''}
    ${dev.porMedio.efectivo ? `<div><span>− Devoluciones en efectivo</span><strong>${pesos(dev.porMedio.efectivo)}</strong></div>` : ''}
    <div class="total-fila"><span>Efectivo esperado en caja</span><strong>${pesos(r.efectivoEsperado)}</strong></div>
  </div>
  ${r.iva ? `<p class="ayuda">Venta neta ${pesos(r.iva.neto + r.iva.iva)}: neto ${pesos(r.iva.neto)} + IVA ${String(r.iva.tasa).replace('.', ',')} % ${pesos(r.iva.iva)}</p>` : ''}`;
}

function listaMovimientosCaja(r) {
  if (!r.movimientos || !r.movimientos.length) return '';
  return `<table class="tabla"><tbody>${r.movimientos
    .map(
      (m) => `<tr><td>${fechaHora(m.fecha).slice(11)}</td><td>${m.tipo === 'ingreso' ? 'Ingreso' : 'Retiro'}</td><td>${esc(m.motivo)}
        <span class="ayuda">${esc(m.usuario || '')}</span></td><td class="num ${m.tipo === 'egreso' ? 'negativo' : ''}">${m.tipo === 'egreso' ? '−' : '+'}${pesos(m.monto)}</td></tr>`
    )
    .join('')}</tbody></table>`;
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
      <h3>Ingreso o retiro de dinero</h3>
      <p class="ayuda">Para el sencillo que se agrega, un pago a un proveedor con plata de la caja o un retiro.</p>
      <div class="fila">
        <label>Tipo <select id="c-mtipo"><option value="egreso">Retiro o pago (sale dinero)</option><option value="ingreso">Ingreso (entra dinero)</option></select></label>
        <label>Monto <input id="c-mmonto" type="text" inputmode="numeric" placeholder="$0"></label>
        <label>Motivo <input id="c-mmotivo" type="text" placeholder="Ej.: pago del gas"></label>
      </div>
      <div class="pie-acciones"><button id="c-mguardar" class="secundario">Registrar</button></div>
      ${listaMovimientosCaja(r)}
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
          .map((v) => `<tr class="${v.anulada ? 'inactivo' : ''}"><td>N° ${v.id}</td><td>${fechaHora(v.fecha).slice(11)}</td><td>${esc(v.cajero || '')}</td><td>${NOMBRE_MEDIO[v.medio_pago] || esc(v.medio_pago)}${v.anulada ? ' · ANULADA' : ''}</td><td class="num">${pesos(v.total)}</td><td class="num"><button class="mini" data-venta="${v.id}">Ver</button></td></tr>`)
          .join('')}</tbody></table>
      </div>`;
    $('#c-contado').addEventListener('input', () => {
      const d = leerPesos($('#c-contado').value) - r.efectivoEsperado;
      $('#c-dif').value = `${pesos(d)} ${d === 0 ? '(cuadra)' : d > 0 ? '(sobra)' : '(falta)'}`;
    });
    panel.querySelector('.ventas-caja').addEventListener('click', (e) => {
      const b = e.target.closest('[data-venta]');
      if (b) verVenta(Number(b.dataset.venta)).catch(error);
    });
    $('#c-mguardar').addEventListener('click', async () => {
      try {
        await llamar('movimientoCaja', { tipo: $('#c-mtipo').value, monto: leerPesos($('#c-mmonto').value), motivo: $('#c-mmotivo').value });
        aviso('Movimiento registrado', 'ok');
        dibujarCaja();
      } catch (e) {
        error(e);
      }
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
      .filter(([m, v]) => v.cantidad || ['efectivo', 'debito', 'credito', 'transferencia'].includes(m))
      .map(([m, v]) => dato(`${NOMBRE_MEDIO[m]} (${v.cantidad})`, pesos(v.total)))
      .join('') +
    dato(`Anuladas (${r.anuladas.cantidad})`, pesos(r.anuladas.total)) +
    (r.devoluciones.cantidad ? dato(`Devoluciones (${r.devoluciones.cantidad})`, `−${pesos(r.devoluciones.total)}`) + dato('Venta neta', pesos(r.totalNeto), 'destacado') : '') +
    (r.descuentos ? dato('Descuentos dados', pesos(r.descuentos)) : '') +
    (r.iva ? dato(`IVA incluido (${String(r.iva.tasa).replace('.', ',')} %)`, pesos(r.iva.iva)) : '');
  $('#d-ventas tbody').innerHTML = r.ventas.length
    ? r.ventas
        .map(
          (v) => `<tr class="${v.anulada ? 'inactivo' : ''}"><td>${v.id}</td><td>${fechaHora(v.fecha).slice(11)}</td>
            <td>${esc(v.cajero || '')}${v.cliente ? `<br><span class="ayuda">${esc(v.cliente)}</span>` : ''}</td><td>${NOMBRE_MEDIO[v.medio_pago] || esc(v.medio_pago)}${v.anulada ? ' · ANULADA' : ''}</td>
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
$('#d-numero').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const n = leerPesos(e.target.value);
  if (n) verVenta(n).catch(error);
  e.target.value = '';
});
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
// PROMOCIONES (dentro de Productos)
// ------------------------------------------------------------------
const TIPO_PROMO = { porcentaje: 'Porcentaje', nxm: 'Lleva y paga menos', mayorista: 'Precio por cantidad' };

function textoOferta(pr) {
  if (pr.tipo === 'porcentaje') return `${cantidad(pr.porcentaje)} % de descuento`;
  if (pr.tipo === 'nxm') return `Lleva ${pr.lleva}, paga ${pr.paga}`;
  return `Desde ${cantidad(pr.desde_cantidad)}: ${pesos(pr.precio_especial)} c/u`;
}

function mostrarSubProductos(nombre) {
  for (const b of $$('#p-pestanas button')) b.classList.toggle('activo', b.dataset.sub === nombre);
  for (const d of $$('#vista-productos .sub')) d.classList.toggle('activa', d.id === `psub-${nombre}`);
  if (nombre === 'promos') dibujarPromociones().catch(error);
}
$('#p-pestanas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sub]');
  if (b) mostrarSubProductos(b.dataset.sub);
});

let promociones = [];
async function dibujarPromociones() {
  promociones = await llamar('listarPromociones', { incluirInactivas: $('#pr-inactivas').checked });
  const hoy = hoyISO();
  $('#pr-tabla tbody').innerHTML = promociones.length
    ? promociones
        .map((pr) => {
          const vencida = pr.fin && pr.fin < hoy;
          const futura = pr.inicio && pr.inicio > hoy;
          return `<tr class="${pr.activo && !vencida ? '' : 'inactivo'}"><td>${esc(pr.nombre)}</td>
            <td>${pr.producto_id ? esc(nombreProducto({ nombre: pr.producto, variante: pr.variante })) : `Categoría ${esc(pr.categoria)}`}</td>
            <td>${esc(textoOferta(pr))}</td>
            <td>${pr.inicio ? fecha(pr.inicio) : 'siempre'}${pr.fin ? ` al ${fecha(pr.fin)}` : ''}</td>
            <td>${!pr.activo ? 'Desactivada' : vencida ? 'Terminada' : futura ? 'Programada' : 'Vigente'}</td>
            <td class="num"><button class="mini" data-promo="${pr.id}">Editar</button></td></tr>`;
        })
        .join('')
    : '<tr><td colspan="6" class="vacio">No hay promociones. Ejemplos: 3x2 en bebidas, 10 % en lácteos, pan a $1.800 el kilo desde 5 kilos.</td></tr>';
}

async function abrirPromocion(pr) {
  const cats = await llamar('categorias');
  const p = pr && pr.producto_id ? await llamar('productoPorId', pr.producto_id) : null;
  const d = pr || { tipo: 'porcentaje', activo: 1 };
  mostrarDetalle(
    `<h2>${pr ? 'Editar promoción' : 'Nueva promoción'}</h2>
     <label>Nombre (sale en la boleta) <input id="pf-nombre" type="text" value="${esc(d.nombre || '')}" placeholder="Ej.: 3x2 bebidas"></label>
     <div class="fila">
       <label>Aplica a <select id="pf-a"><option value="categoria">Una categoría</option><option value="producto">Un producto</option></select></label>
       <label id="pf-cat-l">Categoría <select id="pf-cat">${cats.map((c) => `<option ${c === d.categoria ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
       <label id="pf-prod-l" hidden>Producto <span class="buscador"><input id="pf-prod" type="text" autocomplete="off" value="${p ? esc(nombreProducto(p)) : ''}" placeholder="Busque el producto"><ul id="pf-sug" class="sugerencias" hidden></ul></span></label>
     </div>
     <div class="fila">
       <label>Tipo <select id="pf-tipo">${Object.entries(TIPO_PROMO).map(([k, v]) => `<option value="${k}" ${k === d.tipo ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
       <label data-t="porcentaje">Descuento (%) <input id="pf-pct" type="text" inputmode="decimal" value="${d.porcentaje || ''}"></label>
       <label data-t="nxm">Lleva <input id="pf-lleva" type="text" inputmode="numeric" value="${d.lleva || ''}" placeholder="3"></label>
       <label data-t="nxm">Paga <input id="pf-paga" type="text" inputmode="numeric" value="${d.paga || ''}" placeholder="2"></label>
       <label data-t="mayorista">Desde cantidad <input id="pf-desde" type="text" inputmode="decimal" value="${d.desde_cantidad || ''}"></label>
       <label data-t="mayorista">Precio especial c/u <input id="pf-precio" type="text" inputmode="numeric" value="${d.precio_especial || ''}"></label>
     </div>
     <div class="fila">
       <label>Desde (opcional) <input id="pf-inicio" type="date" value="${d.inicio || ''}"></label>
       <label>Hasta (opcional) <input id="pf-fin" type="date" value="${d.fin || ''}"></label>
     </div>
     <label class="check"><input id="pf-activo" type="checkbox" ${d.activo ? 'checked' : ''}> Activa</label>`,
    [
      {
        texto: 'Guardar',
        clase: 'primario',
        accion: async () => {
          try {
            await llamar('guardarPromocion', {
              id: pr ? pr.id : undefined,
              nombre: $('#pf-nombre').value,
              tipo: $('#pf-tipo').value,
              producto_id: $('#pf-a').value === 'producto' ? productoPromo && productoPromo.id : null,
              categoria: $('#pf-a').value === 'categoria' ? $('#pf-cat').value : '',
              porcentaje: leerCantidad($('#pf-pct').value),
              lleva: leerPesos($('#pf-lleva').value),
              paga: leerPesos($('#pf-paga').value),
              desde_cantidad: leerCantidad($('#pf-desde').value),
              precio_especial: leerPesos($('#pf-precio').value),
              inicio: $('#pf-inicio').value || null,
              fin: $('#pf-fin').value || null,
              activo: $('#pf-activo').checked,
            });
            aviso('Promoción guardada', 'ok');
            dibujarPromociones();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
  let productoPromo = p;
  const actualizar = () => {
    const a = $('#pf-a').value;
    $('#pf-cat-l').hidden = a !== 'categoria';
    $('#pf-prod-l').hidden = a !== 'producto';
    for (const l of $$('#det-contenido [data-t]')) l.hidden = l.dataset.t !== $('#pf-tipo').value;
  };
  $('#pf-a').value = p ? 'producto' : 'categoria';
  $('#pf-a').addEventListener('change', actualizar);
  $('#pf-tipo').addEventListener('change', actualizar);
  actualizar();
  crearBuscador($('#pf-prod'), $('#pf-sug'), (x) => {
    productoPromo = x;
    $('#pf-prod').value = nombreProducto(x);
  });
}

$('#pr-nueva').addEventListener('click', () => abrirPromocion(null).catch(error));
$('#pr-inactivas').addEventListener('change', () => dibujarPromociones().catch(error));
$('#pr-tabla').addEventListener('click', (e) => {
  const b = e.target.closest('[data-promo]');
  if (b) abrirPromocion(promociones.find((p) => p.id === Number(b.dataset.promo))).catch(error);
});

// ------------------------------------------------------------------
// CLIENTES
// ------------------------------------------------------------------
async function dibujarClientes() {
  const lista = await llamar('listarClientes', $('#cl-buscar').value);
  $('#cl-tabla tbody').innerHTML = lista.length
    ? lista
        .map(
          (c) => `<tr><td>${esc(c.nombre)}</td><td>${esc(c.rut || '')}</td><td>${esc(c.telefono || '')}</td>
          <td class="num ${c.saldo > 0 ? 'negativo' : ''}">${c.saldo ? pesos(c.saldo) : '-'}</td>
          <td class="num">${c.limite_credito ? pesos(c.limite_credito) : 'Sin crédito'}</td>
          <td class="num"><button class="mini" data-ficha="${c.id}">Ficha</button>
            ${c.saldo > 0 ? `<button class="mini" data-abono="${c.id}">Abonar</button>` : ''}
            ${esAdmin() ? `<button class="mini" data-editar-cliente="${c.id}">Editar</button>` : ''}</td></tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="vacio">No hay clientes. Use "Nuevo cliente".</td></tr>';
  return lista;
}

function formularioCliente(c = {}) {
  mostrarDetalle(
    `<h2>${c.id ? 'Editar cliente' : 'Nuevo cliente'}</h2>
     <div class="fila"><label>Nombre <input id="cf-nombre" type="text" value="${esc(c.nombre || '')}"></label>
       <label>RUT <input id="cf-rut" type="text" value="${esc(c.rut || '')}"></label></div>
     <div class="fila"><label>Teléfono <input id="cf-tel" type="text" value="${esc(c.telefono || '')}"></label>
       <label>Email <input id="cf-email" type="text" value="${esc(c.email || '')}"></label></div>
     <label>Dirección <input id="cf-dir" type="text" value="${esc(c.direccion || '')}"></label>
     <label>Notas <input id="cf-notas" type="text" value="${esc(c.notas || '')}"></label>
     ${esAdmin() ? `<label>Límite de crédito para fiado ($0 = no puede comprar fiado) <input id="cf-limite" type="text" inputmode="numeric" value="${c.limite_credito || ''}"></label>
       <label class="check"><input id="cf-activo" type="checkbox" ${c.activo === 0 ? '' : 'checked'}> Activo</label>` : '<p class="ayuda">El crédito (fiado) lo asigna el administrador.</p>'}`,
    [
      {
        texto: 'Guardar',
        clase: 'primario',
        accion: async () => {
          try {
            await llamar('guardarCliente', {
              id: c.id,
              nombre: $('#cf-nombre').value,
              rut: $('#cf-rut').value,
              telefono: $('#cf-tel').value,
              email: $('#cf-email').value,
              direccion: $('#cf-dir').value,
              notas: $('#cf-notas').value,
              limite_credito: esAdmin() ? leerPesos($('#cf-limite').value) : 0,
              activo: esAdmin() ? $('#cf-activo').checked : true,
            });
            aviso('Cliente guardado', 'ok');
            dibujarClientes();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
  $('#cf-nombre').focus();
}

async function fichaCliente(id) {
  const c = await llamar('fichaCliente', id);
  mostrarDetalle(
    `<h2>${esc(c.nombre)}</h2>
     <p class="ayuda">${[c.rut && `RUT ${esc(c.rut)}`, c.telefono && esc(c.telefono), c.email && esc(c.email), c.direccion && esc(c.direccion)].filter(Boolean).join(' · ')}</p>
     <div class="cifras">
       <div><span>Total comprado</span><strong>${pesos(c.totalComprado)}</strong></div>
       <div><span>Debe</span><strong class="${c.saldo > 0 ? 'negativo' : ''}">${pesos(c.saldo)}</strong></div>
       <div><span>Límite de crédito</span><strong>${pesos(c.limite_credito)}</strong></div>
       <div><span>Disponible para fiado</span><strong>${pesos(Math.max(0, c.limite_credito - c.saldo))}</strong></div>
     </div>
     <h3>Compras</h3>
     <table class="tabla"><thead><tr><th>N°</th><th>Fecha</th><th class="num">Total</th><th class="num">Fiado</th><th></th></tr></thead><tbody>
     ${c.ventas.map((v) => `<tr class="${v.anulada ? 'inactivo' : ''}"><td>${v.id}</td><td>${fechaHora(v.fecha)}</td><td class="num">${pesos(v.total)}</td>
       <td class="num">${v.a_cuenta ? pesos(v.a_cuenta) : ''}</td><td class="num"><button class="mini" data-venta="${v.id}">Ver</button></td></tr>`).join('') || '<tr><td colspan="5" class="vacio">Sin compras</td></tr>'}
     </tbody></table>
     ${c.abonos.length ? `<h3>Abonos</h3><table class="tabla"><tbody>${c.abonos
       .map((a) => `<tr><td>${fechaHora(a.fecha)}</td><td>${NOMBRE_MEDIO[a.medio]}</td><td>${esc(a.nota || '')}</td><td class="num">${pesos(a.monto)}</td></tr>`)
       .join('')}</tbody></table>` : ''}
     ${c.productos.length ? `<h3>Lo que más compra</h3><p class="ayuda">${c.productos.slice(0, 8).map((p) => `${esc(p.nombre)} (${cantidad(p.cantidad)})`).join(' · ')}</p>` : ''}`,
    c.saldo > 0 ? [{ texto: 'Registrar abono', clase: 'primario', accion: () => setTimeout(() => abonar(c), 0) }] : []
  );
  $('#det-contenido').onclick = (e) => {
    const b = e.target.closest('[data-venta]');
    if (b) verVenta(Number(b.dataset.venta)).catch(error);
  };
}

function abonar(c) {
  mostrarDetalle(
    `<h2>Abono de ${esc(c.nombre)}</h2><p>Debe <strong>${pesos(c.saldo)}</strong>.</p>
     <div class="fila"><label>Monto <input id="ab-monto" type="text" inputmode="numeric" value="${c.saldo}"></label>
       <label>Medio <select id="ab-medio"><option value="efectivo">Efectivo</option><option value="debito">Débito</option>
       <option value="credito">Crédito</option><option value="transferencia">Transferencia</option></select></label></div>
     <label>Nota <input id="ab-nota" type="text" placeholder="Opcional"></label>`,
    [
      {
        texto: 'Registrar abono',
        clase: 'primario',
        accion: async () => {
          try {
            const r = await llamar('registrarAbono', { cliente_id: c.id, monto: leerPesos($('#ab-monto').value), medio: $('#ab-medio').value, nota: $('#ab-nota').value });
            aviso(`Abono registrado. Queda debiendo ${pesos(r.saldo)}`, 'ok');
            if (vistaActual === 'clientes') dibujarClientes();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
  $('#ab-monto').select();
}

let temporizadorClientes = null;
$('#cl-buscar').addEventListener('input', () => {
  clearTimeout(temporizadorClientes);
  temporizadorClientes = setTimeout(() => dibujarClientes().catch(error), 200);
});
$('#cl-nuevo').addEventListener('click', () => formularioCliente());
$('#cl-tabla').addEventListener('click', async (e) => {
  const f = e.target.closest('[data-ficha]');
  const a = e.target.closest('[data-abono]');
  const ed = e.target.closest('[data-editar-cliente]');
  try {
    if (f) await fichaCliente(Number(f.dataset.ficha));
    if (a) abonar(await llamar('fichaCliente', Number(a.dataset.abono)));
    if (ed) formularioCliente(await llamar('fichaCliente', Number(ed.dataset.editarCliente)));
  } catch (err) {
    error(err);
  }
});
alMostrar.clientes = async () => {
  await dibujarClientes();
  $('#cl-buscar').focus();
};

// ------------------------------------------------------------------
// COMPRAS: órdenes de compra y proveedores
// ------------------------------------------------------------------
const ESTADO_OC = { pendiente: 'Pendiente', parcial: 'Recibida en parte', recibida: 'Recibida', anulada: 'Anulada' };

function mostrarSubCompras(nombre) {
  for (const b of $$('#co-pestanas button')) b.classList.toggle('activo', b.dataset.sub === nombre);
  for (const d of $$('#vista-compras .sub')) d.classList.toggle('activa', d.id === `cosub-${nombre}`);
  (nombre === 'ordenes' ? dibujarOrdenes() : dibujarProveedores()).catch(error);
}
$('#co-pestanas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sub]');
  if (b) mostrarSubCompras(b.dataset.sub);
});

async function dibujarOrdenes() {
  const lista = await llamar('listarOrdenes', { estado: $('#oc-estado').value });
  $('#oc-tabla tbody').innerHTML = lista.length
    ? lista
        .map(
          (o) => `<tr class="${o.estado === 'anulada' ? 'inactivo' : ''}"><td>${o.id}</td><td>${fecha(o.fecha)}</td><td>${esc(o.proveedor)}</td>
          <td>${esc(o.bodega)}</td><td class="num">${o.productos}</td><td class="num">${pesos(o.total)}</td><td>${ESTADO_OC[o.estado] || esc(o.estado)}</td>
          <td class="num"><button class="mini" data-oc="${o.id}">${['pendiente', 'parcial'].includes(o.estado) ? 'Ver o recibir' : 'Ver'}</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="8" class="vacio">No hay órdenes.</td></tr>';
}

// Formulario de orden nueva. items: [{ producto, cantidad, costo }]
async function nuevaOrden(proveedorId = null, items = []) {
  const [proveedores] = await Promise.all([llamar('listarProveedores'), cargarBodegas()]);
  if (!proveedores.length) {
    aviso('Primero cree un proveedor', 'error');
    return mostrarSubCompras('proveedores');
  }
  const lineas = items.slice();
  mostrarDetalle(
    `<h2>Nueva orden de compra</h2>
     <div class="fila">
       <label>Proveedor <select id="of-prov">${proveedores.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('')}</select></label>
       <label>Recibir en <select id="of-bodega">${bodegas.map((b) => `<option value="${b.id}">${esc(b.nombre)}</option>`).join('')}</select></label>
     </div>
     <div class="buscador"><input id="of-buscar" type="text" autocomplete="off" placeholder="Escanee o busque el producto (ej.: 24*código)">
       <ul id="of-sug" class="sugerencias" hidden></ul></div>
     <table class="tabla" id="of-tabla"><thead><tr><th>Producto</th><th class="num">Stock</th><th class="num">Cantidad</th><th class="num">Costo unit.</th><th class="num">Total</th><th></th></tr></thead><tbody></tbody></table>
     <label>Nota <input id="of-nota" type="text" placeholder="Opcional"></label>`,
    [
      {
        texto: 'Guardar orden',
        clase: 'primario',
        accion: async () => {
          try {
            const o = await llamar('crearOrden', {
              proveedor_id: Number($('#of-prov').value),
              bodega_id: Number($('#of-bodega').value),
              nota: $('#of-nota').value,
              items: lineas.map((l) => ({ producto_id: l.producto.id, cantidad: l.cantidad, costo: l.costo })),
            });
            aviso(`Orden N° ${o.id} guardada`, 'ok');
            if (confirm('¿Imprimir la orden de compra?')) imprimir(documentoOrden(o, config));
            if (vistaActual === 'compras') dibujarOrdenes();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
  if (proveedorId) $('#of-prov').value = proveedorId;
  $('#of-bodega').value = config.bodega_venta || (bodegas[0] && bodegas[0].id);
  const dibujar = () => {
    $('#of-tabla tbody').innerHTML = lineas.length
      ? lineas
          .map(
            (l, i) => `<tr><td>${esc(nombreProducto(l.producto))}</td><td class="num">${cantidad(l.producto.stock)}</td>
            <td class="num"><input class="cant" data-i="${i}" data-campo="cantidad" value="${cantidad(l.cantidad)}"></td>
            <td class="num"><input class="costo" data-i="${i}" data-campo="costo" value="${l.costo}"></td>
            <td class="num">${pesos(l.cantidad * l.costo)}</td><td class="num"><button class="mini peligro" data-quitar="${i}">✕</button></td></tr>`
          )
          .join('') + `<tr><td colspan="4"><strong>Total</strong></td><td class="num"><strong>${pesos(lineas.reduce((s, l) => s + l.cantidad * l.costo, 0))}</strong></td><td></td></tr>`
      : '<tr><td colspan="6" class="vacio">Agregue los productos a pedir.</td></tr>';
  };
  crearBuscador(
    $('#of-buscar'),
    $('#of-sug'),
    (p, cant) => {
      const ya = lineas.find((l) => l.producto.id === p.id);
      if (ya) ya.cantidad += cant;
      else lineas.push({ producto: p, cantidad: cant, costo: p.costo });
      dibujar();
    },
    { conCantidad: true }
  );
  $('#of-tabla').addEventListener('change', (e) => {
    const inp = e.target.closest('[data-campo]');
    if (!inp) return;
    const l = lineas[Number(inp.dataset.i)];
    if (inp.dataset.campo === 'cantidad') {
      const c = leerCantidad(inp.value);
      if (Number.isFinite(c) && c > 0) l.cantidad = c;
    } else l.costo = leerPesos(inp.value);
    dibujar();
  });
  $('#of-tabla').addEventListener('click', (e) => {
    const b = e.target.closest('[data-quitar]');
    if (!b) return;
    lineas.splice(Number(b.dataset.quitar), 1);
    dibujar();
  });
  dibujar();
  $('#of-buscar').focus();
}

async function verOrden(id) {
  const o = await llamar('obtenerOrden', id);
  const abierta = ['pendiente', 'parcial'].includes(o.estado);
  mostrarDetalle(
    `<h2>Orden de compra N° ${o.id} · ${ESTADO_OC[o.estado]}</h2>
     <p class="ayuda">${esc(o.proveedor)} · ${fechaHora(o.fecha)} · recibir en ${esc(o.bodega)}${o.nota ? ` · ${esc(o.nota)}` : ''}</p>
     <table class="tabla"><thead><tr><th>Producto</th><th class="num">Pedido</th><th class="num">Recibido</th><th class="num">Costo</th>
       ${abierta ? '<th class="num">Llegó ahora</th><th class="num">Costo factura</th><th>Vence</th>' : ''}</tr></thead><tbody>
     ${o.items
       .map(
         (i) => `<tr><td>${esc(i.nombre)}</td><td class="num">${cantidad(i.cantidad)}</td><td class="num ${i.recibido < i.cantidad ? 'bajo-stock' : ''}">${cantidad(i.recibido)}</td>
         <td class="num">${pesos(i.costo)}</td>
         ${abierta ? `<td class="num"><input class="cant" data-rec="${i.producto_id}" value="${cantidad(Math.max(0, i.cantidad - i.recibido))}"></td>
           <td class="num"><input class="costo" data-reccosto="${i.producto_id}" value="${i.costo}"></td>
           <td><input class="fecha" type="date" data-recvence="${i.producto_id}"></td>` : ''}</tr>`
       )
       .join('')}</tbody>
     <tfoot><tr><td colspan="3">Total pedido</td><td class="num">${pesos(o.total)}</td>${abierta ? '<td colspan="3"></td>' : ''}</tr></tfoot></table>
     ${abierta ? '<label>N° de factura o guía del proveedor <input id="rec-ref" type="text"></label><p class="ayuda">Revise lo que realmente llegó: si falta algo, la orden queda "recibida en parte".</p>' : ''}
     ${o.recepciones.length ? `<p class="ayuda">Recepciones: ${o.recepciones.map((r) => `${fechaHora(r.fecha)}${r.referencia ? ` (${esc(r.referencia)})` : ''}`).join(' · ')}</p>` : ''}`,
    [
      { texto: 'Imprimir', accion: () => (imprimir(documentoOrden(o, config)), true) },
      ...(abierta && esAdmin() && o.estado === 'pendiente'
        ? [{ texto: 'Anular orden', clase: 'peligro', accion: async () => {
            if (!confirm('¿Anular la orden?')) return true;
            await llamar('cerrarOrden', o.id, { anular: true }).catch(error);
            dibujarOrdenes();
          } }]
        : []),
      ...(abierta && esAdmin() && o.estado === 'parcial'
        ? [{ texto: 'Cerrar (lo que falta no llegará)', accion: async () => {
            await llamar('cerrarOrden', o.id).catch(error);
            dibujarOrdenes();
          } }]
        : []),
      ...(abierta
        ? [{
            texto: 'Guardar recepción',
            clase: 'primario',
            accion: async () => {
              const items = $$('#det-contenido [data-rec]').map((inp) => ({
                producto_id: Number(inp.dataset.rec),
                cantidad: leerCantidad(inp.value) || 0,
                costo: leerPesos($(`#det-contenido [data-reccosto="${inp.dataset.rec}"]`).value),
                vence: $(`#det-contenido [data-recvence="${inp.dataset.rec}"]`).value || undefined,
              }));
              try {
                const r = await llamar('recibirOrden', { oc_id: o.id, items, referencia: $('#rec-ref').value });
                aviso(`Recepción guardada. Orden ${ESTADO_OC[r.estado].toLowerCase()}`, 'ok');
                dibujarOrdenes();
                actualizarAlertas().catch(() => {});
              } catch (e) {
                error(e);
                return true;
              }
            },
          }]
        : []),
    ]
  );
}

async function ordenesDesdeSugerido() {
  const grupos = await llamar('sugeridoPorProveedor');
  if (!grupos.length) return aviso('No hay productos bajo su stock mínimo', 'ok');
  mostrarDetalle(
    `<h2>Sugerido de compra por proveedor</h2>
     <p class="ayuda">Cada producto se asigna al último proveedor que se lo vendió. Elija un grupo para armar la orden; podrá cambiar cantidades antes de guardar.</p>
     ${grupos
       .map(
         (g, i) => `<div class="grupo-sugerido"><div class="acciones"><h3>${esc(g.proveedor)}</h3><span class="espacio"></span>
           <span class="ayuda">${g.items.length} productos · ${pesos(g.items.reduce((s, p) => s + p.pedir * p.costo, 0))}</span>
           <button class="mini primario" data-grupo="${i}">Armar orden</button></div>
           <p class="ayuda">${g.items.map((p) => `${esc(nombreProducto(p))} (${cantidad(p.pedir)})`).join(' · ')}</p></div>`
       )
       .join('')}`
  );
  $('#det-contenido').onclick = (e) => {
    const b = e.target.closest('[data-grupo]');
    if (!b) return;
    const g = grupos[Number(b.dataset.grupo)];
    $('#dlg-detalle').close();
    nuevaOrden(g.proveedor_id, g.items.map((p) => ({ producto: p, cantidad: p.pedir, costo: p.costo }))).catch(error);
  };
}

let proveedores = [];
async function dibujarProveedores() {
  proveedores = await llamar('listarProveedores', $('#pv-buscar').value, { incluirInactivos: true });
  $('#pv-tabla tbody').innerHTML = proveedores.length
    ? proveedores
        .map(
          (p) => `<tr class="${p.activo ? '' : 'inactivo'}"><td>${esc(p.nombre)}</td><td>${esc(p.rut || '')}</td><td>${esc(p.contacto || '')}</td>
          <td>${esc(p.telefono || '')}</td><td class="num">${p.ordenes_abiertas || ''}</td>
          <td class="num"><button class="mini" data-pficha="${p.id}">Ficha</button> <button class="mini" data-peditar="${p.id}">Editar</button></td></tr>`
        )
        .join('')
    : '<tr><td colspan="6" class="vacio">No hay proveedores.</td></tr>';
}

function formularioProveedor(p = {}) {
  mostrarDetalle(
    `<h2>${p.id ? 'Editar proveedor' : 'Nuevo proveedor'}</h2>
     <div class="fila"><label>Nombre o razón social <input id="vf-nombre" type="text" value="${esc(p.nombre || '')}"></label>
       <label>RUT <input id="vf-rut" type="text" value="${esc(p.rut || '')}"></label></div>
     <div class="fila"><label>Contacto (vendedor) <input id="vf-contacto" type="text" value="${esc(p.contacto || '')}"></label>
       <label>Teléfono <input id="vf-tel" type="text" value="${esc(p.telefono || '')}"></label></div>
     <div class="fila"><label>Email <input id="vf-email" type="text" value="${esc(p.email || '')}"></label>
       <label>Dirección <input id="vf-dir" type="text" value="${esc(p.direccion || '')}"></label></div>
     <label>Notas (días de visita, condiciones de pago) <input id="vf-notas" type="text" value="${esc(p.notas || '')}"></label>
     <label class="check"><input id="vf-activo" type="checkbox" ${p.activo === 0 ? '' : 'checked'}> Activo</label>`,
    [
      {
        texto: 'Guardar',
        clase: 'primario',
        accion: async () => {
          try {
            await llamar('guardarProveedor', {
              id: p.id,
              nombre: $('#vf-nombre').value,
              rut: $('#vf-rut').value,
              contacto: $('#vf-contacto').value,
              telefono: $('#vf-tel').value,
              email: $('#vf-email').value,
              direccion: $('#vf-dir').value,
              notas: $('#vf-notas').value,
              activo: $('#vf-activo').checked,
            });
            aviso('Proveedor guardado', 'ok');
            dibujarProveedores();
          } catch (e) {
            error(e);
            return true;
          }
        },
      },
    ]
  );
}

async function fichaProveedor(id) {
  const p = await llamar('fichaProveedor', id);
  mostrarDetalle(
    `<h2>${esc(p.nombre)}</h2>
     <p class="ayuda">${[p.rut && `RUT ${esc(p.rut)}`, p.contacto && esc(p.contacto), p.telefono && esc(p.telefono), p.email && esc(p.email)].filter(Boolean).join(' · ')}
       ${p.notas ? `<br>${esc(p.notas)}` : ''}</p>
     <div class="cifras"><div><span>Total comprado</span><strong>${pesos(p.totalComprado)}</strong></div>
       <div><span>Órdenes</span><strong>${p.ordenes.length}</strong></div></div>
     <h3>Precios de abastecimiento (último costo)</h3>
     <table class="tabla"><thead><tr><th>Producto</th><th class="num">Costo proveedor</th><th class="num">Costo actual</th><th>Fecha</th></tr></thead><tbody>
     ${p.precios.map((x) => `<tr><td>${esc(nombreProducto(x))}</td><td class="num">${pesos(x.costo)}</td><td class="num">${pesos(x.costo_actual)}</td><td>${fecha(x.fecha)}</td></tr>`).join('') || '<tr><td colspan="4" class="vacio">Aún no hay compras recibidas.</td></tr>'}
     </tbody></table>
     <h3>Historial de órdenes</h3>
     <table class="tabla"><tbody>${p.ordenes.map((o) => `<tr><td>N° ${o.id}</td><td>${fecha(o.fecha)}</td><td>${ESTADO_OC[o.estado]}</td><td class="num">${pesos(o.total)}</td></tr>`).join('') || '<tr><td class="vacio">Sin órdenes</td></tr>'}</tbody></table>`,
    [{ texto: 'Nueva orden', clase: 'primario', accion: () => setTimeout(() => nuevaOrden(p.id).catch(error), 0) }]
  );
}

$('#oc-estado').addEventListener('change', () => dibujarOrdenes().catch(error));
$('#oc-nueva').addEventListener('click', () => nuevaOrden().catch(error));
$('#oc-sugerido').addEventListener('click', () => ordenesDesdeSugerido().catch(error));
$('#oc-tabla').addEventListener('click', (e) => {
  const b = e.target.closest('[data-oc]');
  if (b) verOrden(Number(b.dataset.oc)).catch(error);
});
$('#pv-nuevo').addEventListener('click', () => formularioProveedor());
$('#pv-buscar').addEventListener('input', () => dibujarProveedores().catch(error));
$('#pv-tabla').addEventListener('click', (e) => {
  const f = e.target.closest('[data-pficha]');
  const ed = e.target.closest('[data-peditar]');
  if (f) fichaProveedor(Number(f.dataset.pficha)).catch(error);
  if (ed) formularioProveedor(proveedores.find((p) => p.id === Number(ed.dataset.peditar)));
});
alMostrar.compras = async () => {
  await cargarBodegas();
  mostrarSubCompras('ordenes');
};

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
      { titulo: 'Vales', num: true, texto: (f) => pesos(f.vale), csv: (f) => f.vale },
      { titulo: 'Fiado', num: true, texto: (f) => pesos(f.cuenta), csv: (f) => f.cuenta },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
      { titulo: 'Devoluciones', num: true, texto: (f) => pesos(f.devoluciones), csv: (f) => f.devoluciones },
      { titulo: 'Neto', num: true, texto: (f) => pesos(f.neto), csv: (f) => f.neto },
      { titulo: 'Neto sin IVA', num: true, texto: (f) => pesos(f.neto_sin_iva), csv: (f) => f.neto_sin_iva },
      { titulo: 'IVA', num: true, texto: (f) => pesos(f.iva), csv: (f) => f.iva },
    ],
    resumen: (filas) => {
      const total = filas.reduce((s, f) => s + f.total, 0);
      const ventas = filas.reduce((s, f) => s + f.ventas, 0);
      return [
        ['Total vendido', pesos(total)],
        ['Venta neta (menos devoluciones)', pesos(filas.reduce((s, f) => s + f.neto, 0))],
        ['IVA débito estimado', pesos(filas.reduce((s, f) => s + f.iva, 0))],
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

const porcentaje = (n) => (n === null || n === undefined ? '-' : `${String(n).replace('.', ',')} %`);
const columnasPeriodo = [
  { titulo: 'Período', texto: (f) => f.periodo },
  { titulo: 'Desde', texto: (f) => fecha(f.desde) },
  { titulo: 'Hasta', texto: (f) => fecha(f.hasta) },
  { titulo: 'Ventas', num: true, texto: (f) => f.ventas },
  { titulo: 'Promedio', num: true, texto: (f) => pesos(f.promedio), csv: (f) => f.promedio },
  { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
];
const resumenPeriodo = (filas) => [
  ['Total vendido', pesos(filas.reduce((s, f) => s + f.total, 0))],
  ['N° de ventas', filas.reduce((s, f) => s + f.ventas, 0)],
];
Object.assign(REPORTES, {
  semana: { titulo: 'Ventas por semana', fechas: true, cargar: (d, h) => llamar('reporteVentasPorPeriodo', d, h, 'semana'), columnas: columnasPeriodo, resumen: resumenPeriodo },
  mes: { titulo: 'Ventas por mes', fechas: true, cargar: (d, h) => llamar('reporteVentasPorPeriodo', d, h, 'mes'), columnas: columnasPeriodo, resumen: resumenPeriodo },
  cajero: {
    titulo: 'Ventas por cajero',
    fechas: true,
    cargar: (d, h) => llamar('reporteVentasPorCajero', d, h),
    columnas: [
      { titulo: 'Cajero', texto: (f) => f.cajero },
      { titulo: 'Ventas', num: true, texto: (f) => f.ventas },
      { titulo: 'Promedio', num: true, texto: (f) => pesos(f.promedio), csv: (f) => f.promedio },
      { titulo: 'Descuentos dados', num: true, texto: (f) => pesos(f.descuentos), csv: (f) => f.descuentos },
      { titulo: 'Anuladas', num: true, texto: (f) => f.anuladas },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
    ],
    resumen: (filas) => [['Cajeros', filas.length], ['Total vendido', pesos(filas.reduce((s, f) => s + f.total, 0))]],
  },
  ranking: {
    titulo: 'Más y menos vendidos',
    fechas: true,
    cargar: (d, h) => llamar('reporteRanking', d, h),
    columnas: [
      { titulo: 'N°', texto: (f, i) => i + 1 },
      { titulo: 'Producto', texto: (f) => nombreProducto(f) },
      { titulo: 'Categoría', texto: (f) => f.categoria },
      { titulo: 'Cantidad', num: true, texto: (f) => cantidad(f.cantidad), csv: (f) => String(f.cantidad).replace('.', ',') },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
      { titulo: 'Ganancia', num: true, texto: (f) => pesos(f.ganancia), csv: (f) => Math.round(f.ganancia) },
      { titulo: 'Stock', num: true, texto: (f) => cantidad(f.stock), csv: (f) => String(f.stock).replace('.', ',') },
    ],
    resumen: (filas) => [
      ['Productos', filas.length],
      ['Sin ventas en el período', filas.filter((f) => !f.cantidad).length],
      ['Más vendido', filas[0] && filas[0].cantidad ? nombreProducto(filas[0]) : '-'],
    ],
  },
  margen: {
    titulo: 'Margen por categoría',
    fechas: true,
    cargar: (d, h) => llamar('reporteMargenCategoria', d, h),
    columnas: [
      { titulo: 'Categoría', texto: (f) => f.categoria },
      { titulo: 'Unidades', num: true, texto: (f) => cantidad(f.cantidad), csv: (f) => String(f.cantidad).replace('.', ',') },
      { titulo: 'Venta', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
      { titulo: 'Costo', num: true, texto: (f) => pesos(f.costo), csv: (f) => Math.round(f.costo) },
      { titulo: 'Ganancia', num: true, texto: (f) => pesos(f.ganancia), csv: (f) => Math.round(f.ganancia) },
      { titulo: 'Margen', num: true, texto: (f) => porcentaje(f.margen), csv: (f) => String(f.margen).replace('.', ',') },
    ],
    resumen: (filas) => {
      const total = filas.reduce((s, f) => s + f.total, 0);
      const gan = filas.reduce((s, f) => s + f.ganancia, 0);
      return [['Venta', pesos(total)], ['Ganancia', pesos(gan)], ['Margen promedio', porcentaje(total ? Math.round((gan / total) * 1000) / 10 : 0)]];
    },
  },
  devoluciones: {
    titulo: 'Devoluciones',
    fechas: true,
    cargar: (d, h) => llamar('reporteDevoluciones', d, h),
    columnas: [
      { titulo: 'N°', texto: (f) => f.id },
      { titulo: 'Fecha', texto: (f) => fechaHora(f.fecha) },
      { titulo: 'Venta', texto: (f) => f.venta_id },
      { titulo: 'Medio', texto: (f) => NOMBRE_MEDIO[f.medio] || f.medio },
      { titulo: 'Motivo', texto: (f) => f.motivo },
      { titulo: 'Usuario', texto: (f) => f.usuario || '' },
      { titulo: 'Total', num: true, texto: (f) => pesos(f.total), csv: (f) => f.total },
    ],
    resumen: (filas) => [['Devoluciones', filas.length], ['Total devuelto', pesos(filas.reduce((s, f) => s + f.total, 0))]],
  },
  rotacion: {
    titulo: 'Rotación de inventario',
    fechas: true,
    cargar: (d, h) => llamar('reporteRotacion', d, h),
    columnas: [
      { titulo: 'Producto', texto: (f) => nombreProducto(f) },
      { titulo: 'Vendido', num: true, texto: (f) => cantidad(f.cantidad), csv: (f) => String(f.cantidad).replace('.', ',') },
      { titulo: 'Stock', num: true, texto: (f) => cantidad(f.stock), csv: (f) => String(f.stock).replace('.', ',') },
      { titulo: 'Rotación', num: true, texto: (f) => (f.rotacion === null ? '-' : `${cantidad(f.rotacion)} veces`), csv: (f) => (f.rotacion === null ? '' : String(f.rotacion).replace('.', ',')) },
      { titulo: 'Alcanza para', num: true, texto: (f) => (f.dias_stock === null ? 'sin ventas' : `${f.dias_stock} días`), csv: (f) => f.dias_stock ?? '' },
    ],
    resumen: (filas) => [
      ['Sin ventas (stock detenido)', filas.filter((f) => !f.cantidad && f.stock > 0).length],
      ['Alcanzan para menos de 7 días', filas.filter((f) => f.dias_stock !== null && f.dias_stock < 7).length],
    ],
  },
  bodegas: {
    titulo: 'Valorización por bodega',
    fechas: false,
    cargar: () => llamar('listarBodegas'),
    columnas: [
      { titulo: 'Bodega', texto: (f) => f.nombre },
      { titulo: 'Productos con stock', num: true, texto: (f) => f.productos },
      { titulo: 'Valor a costo', num: true, texto: (f) => pesos(f.valor_costo), csv: (f) => Math.round(f.valor_costo) },
    ],
    resumen: (filas) => [['Valor total a costo', pesos(filas.reduce((s, f) => s + f.valor_costo, 0))]],
  },
  mermas: {
    titulo: 'Mermas',
    fechas: true,
    cargar: (d, h) => llamar('reporteMermas', d, h),
    columnas: [
      { titulo: 'Fecha', texto: (f) => fechaHora(f.fecha) },
      { titulo: 'Producto', texto: (f) => nombreProducto(f) },
      { titulo: 'Motivo', texto: (f) => `${f.motivo}${f.nota ? ` (${f.nota})` : ''}` },
      { titulo: 'Bodega', texto: (f) => f.bodega || '' },
      { titulo: 'Cantidad', num: true, texto: (f) => cantidad(f.cantidad), csv: (f) => String(f.cantidad).replace('.', ',') },
      { titulo: 'Valor a costo', num: true, texto: (f) => pesos(f.valor), csv: (f) => f.valor },
    ],
    resumen: (filas) => [['Registros', filas.length], ['Pérdida a costo', pesos(filas.reduce((s, f) => s + f.valor, 0))]],
  },
  auditoria: {
    titulo: 'Registro de cambios',
    fechas: true,
    cargar: (d, h) => llamar('reporteAuditoria', d, h),
    columnas: [
      { titulo: 'Fecha', texto: (f) => fechaHora(f.fecha) },
      { titulo: 'Usuario', texto: (f) => f.usuario || '' },
      { titulo: 'Acción', texto: (f) => f.accion },
      { titulo: 'Detalle', texto: (f) => f.detalle || '' },
    ],
    resumen: (filas) => [
      ['Registros', filas.length],
      ['Anulaciones', filas.filter((f) => f.accion === 'Venta anulada').length],
      ['Cambios de precio', filas.filter((f) => /precio/i.test(f.detalle) && f.accion.startsWith('Producto') || f.accion === 'Precio cambiado en venta').length],
      ['PIN incorrectos', filas.filter((f) => f.accion === 'PIN incorrecto').length],
    ],
  },
  cobrar: {
    titulo: 'Cuentas por cobrar',
    fechas: false,
    cargar: () => llamar('cuentasPorCobrar'),
    columnas: [
      { titulo: 'Cliente', texto: (f) => f.nombre },
      { titulo: 'RUT', texto: (f) => f.rut || '' },
      { titulo: 'Teléfono', texto: (f) => f.telefono || '' },
      { titulo: 'Límite', num: true, texto: (f) => pesos(f.limite_credito), csv: (f) => f.limite_credito },
      { titulo: 'Debe', num: true, texto: (f) => pesos(f.saldo), csv: (f) => f.saldo },
    ],
    resumen: (filas) => [['Clientes con deuda', filas.length], ['Total por cobrar', pesos(filas.reduce((s, f) => s + f.saldo, 0))]],
  },
});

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
        .map((f, i) => `<tr>${def.columnas.map((c) => `<td class="${c.num ? 'num' : ''}">${esc(c.texto(f, i))}</td>`).join('')}</tr>`)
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
const CASILLAS = ['imprimir_al_vender', 'imprimir_sin_preguntar', 'permitir_stock_negativo'];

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
$('#cfg-revisar').addEventListener('click', async () => {
  try {
    const r = await llamar('repararIntegridad');
    const lista = r.problemas.map((p) => `<li>${esc(p.detalle)}</li>`).join('');
    $('#cfg-integridad').innerHTML = r.ok
      ? `<p class="integridad-ok">Todo cuadra.${r.reparados ? ` Se corrigió el stock total de ${r.reparados} productos.` : ''}</p>`
      : `<p class="integridad-mal">Hay datos que revisar:</p><ul class="ayuda">${lista}</ul>`;
  } catch (err) {
    error(err);
  }
});

// Si el disco falla (lleno, pendrive, antivirus), el programa sigue funcionando y avisa en rojo
// hasta que pueda guardar.
setInterval(async () => {
  try {
    const e = await window.caja.estadoDatos();
    const el = $('#alerta-disco');
    el.hidden = !e.pendiente;
    if (e.pendiente) el.textContent = `Atención: los últimos cambios aún no se pudieron guardar en el disco (${e.error}). No cierre el programa; se reintenta solo.`;
  } catch {
    /* sin respuesta: se intenta de nuevo */
  }
}, 10000);
$('#cfg-extra-elegir').addEventListener('click', async () => {
  const r = await window.caja.elegirCarpeta();
  if (r.ok) $('#cfg-extra').value = r.valor;
});
$('#cfg-respaldar').addEventListener('click', async () => {
  const r = await window.caja.respaldarAhora();
  if (r.ok) aviso(`Respaldo guardado en ${r.valor}`, 'ok');
  else if (r.error !== 'cancelado') error(r.error);
});

$('#cfg-restaurar').addEventListener('click', async () => {
  if (venta.items.length) return error('Hay una venta sin cobrar. Termínela o vacíe el pedido antes de restaurar.');
  const r = await window.caja.restaurarRespaldo();
  if (r.ok) {
    await mostrarIngreso();
    aviso(`Respaldo restaurado. Los datos anteriores quedaron guardados en ${r.valor}`, 'ok');
  } else if (r.error !== 'cancelado') error(r.error);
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
  document.body.classList.remove('rol-admin', 'rol-cajero', 'rol-bodeguero');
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
  if (u.rol === 'bodeguero') {
    $('#estado-caja').hidden = true;
    mostrarVista('stock');
    return;
  }
  $('#estado-caja').hidden = false;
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
