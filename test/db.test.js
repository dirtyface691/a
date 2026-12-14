'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BaseDatos } = require('../src/db');

async function nueva() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-'));
  const archivo = path.join(dir, 'caja.db');
  return { bd: await BaseDatos.abrir(archivo), archivo };
}

test('crear producto con stock inicial deja un movimiento', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '78019317', nombre: "Galletas D'Onofrio", precio: 1200, costo: 800, stock: 10 });
  assert.strictEqual(p.stock, 10);
  assert.strictEqual(bd.movimientosProducto(p.id).length, 1);
  assert.strictEqual(bd.productoPorCodigo('78019317').nombre, "Galletas D'Onofrio");
  assert.strictEqual(bd.buscarProductos("d'on").length, 1, 'el apóstrofo no debe romper la búsqueda');
});

test('no permite códigos repetidos', async () => {
  const { bd } = await nueva();
  bd.guardarProducto({ codigo: '111', nombre: 'A', precio: 100 });
  assert.throws(() => bd.guardarProducto({ codigo: '111', nombre: 'B', precio: 100 }), /ya lo usa/);
});

test('no se puede vender sin abrir caja', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'A', precio: 100, stock: 5 });
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'efectivo' }), /abrir la caja/);
});

test('venta descuenta stock, calcula vuelto y se guarda en disco', async () => {
  const { bd, archivo } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1990, stock: 10 });
  const b = bd.guardarProducto({ codigo: '2', nombre: 'Leche', precio: 1100, stock: 3 });
  bd.abrirCaja(20000);
  const v = bd.registrarVenta({
    items: [{ producto_id: a.id, cantidad: 2 }, { producto_id: b.id, cantidad: 1 }],
    medio_pago: 'efectivo',
    pago_con: 10000,
  });
  assert.strictEqual(v.total, 5080);
  assert.strictEqual(v.vuelto, 4920);
  assert.strictEqual(bd.productoPorId(a.id).stock, 8);
  assert.strictEqual(bd.productoPorId(b.id).stock, 2);

  // Al reabrir el archivo, los datos siguen ahí.
  bd.cerrar();
  const bd2 = await BaseDatos.abrir(archivo);
  assert.strictEqual(bd2.productoPorId(a.id).stock, 8);
  assert.strictEqual(bd2.obtenerVenta(v.id).items.length, 2);
});

test('el pago en efectivo menor al total se rechaza y no toca el stock', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 10 });
  bd.abrirCaja(0);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 2 }], medio_pago: 'efectivo', pago_con: 500 }), /menor/);
  assert.strictEqual(bd.productoPorId(a.id).stock, 10);
});

test('anular venta devuelve el stock y no cuenta en la caja', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 10 });
  const caja = bd.abrirCaja(5000);
  const v = bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 3 }], medio_pago: 'debito' });
  bd.anularVenta(v.id, 'Error de digitación');
  assert.strictEqual(bd.productoPorId(a.id).stock, 10);
  const r = bd.resumenCaja(caja.id);
  assert.strictEqual(r.totalVentas, 0);
  assert.strictEqual(r.anuladas.cantidad, 1);
  assert.throws(() => bd.anularVenta(v.id), /ya está anulada/);
});

test('cierre de caja calcula efectivo esperado y diferencia', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 100 });
  bd.abrirCaja(10000);
  bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 5 }], medio_pago: 'efectivo' });
  bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 2 }], medio_pago: 'debito' });
  bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 1 }], medio_pago: 'transferencia' });
  const r = bd.cerrarCaja({ efectivo_contado: 14500 });
  assert.strictEqual(r.totalVentas, 8000);
  assert.strictEqual(r.porMedio.efectivo.total, 5000);
  assert.strictEqual(r.porMedio.debito.total, 2000);
  assert.strictEqual(r.efectivoEsperado, 15000);
  assert.strictEqual(r.diferencia, -500);
  assert.strictEqual(bd.cajaAbierta(), null);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 1 }], medio_pago: 'efectivo' }), /abrir la caja/);
});

test('entrada de mercadería y ajuste por inventario', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Cigarros', precio: 4500, costo: 3000, stock: -414 });
  bd.entradaMercaderia({ referencia: 'Factura 123', items: [{ producto_id: a.id, cantidad: 20, costo: 3200 }] });
  let p = bd.productoPorId(a.id);
  assert.strictEqual(p.stock, -394);
  assert.strictEqual(p.costo, 3200);
  p = bd.ajustarStock({ producto_id: a.id, stock_contado: 12, nota: 'Inventario diciembre' });
  assert.strictEqual(p.stock, 12);
  const movs = bd.movimientosProducto(a.id);
  assert.deepStrictEqual(movs.map((m) => m.tipo), ['ajuste', 'entrada', 'inicial']);
  assert.strictEqual(movs[0].cantidad, 406);
});

test('reportes por día, por producto y stock bajo', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, costo: 600, stock: 3, stock_minimo: 5 });
  const b = bd.guardarProducto({ codigo: '2', nombre: 'Leche', precio: 2000, costo: 1500, stock: 50, stock_minimo: 5 });
  bd.abrirCaja(0);
  bd.registrarVenta({ items: [{ producto_id: a.id, cantidad: 2 }, { producto_id: b.id, cantidad: 1 }], medio_pago: 'efectivo' });
  const hoy = new Date();
  const d = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  const dias = bd.reporteVentasPorDia(d, d);
  assert.strictEqual(dias.length, 1);
  assert.strictEqual(dias[0].total, 4000);
  const prods = bd.reporteVentasPorProducto(d, d);
  assert.strictEqual(prods[0].nombre, 'Pan');
  assert.strictEqual(prods[0].ganancia_estimada, 800);
  const bajo = bd.reporteStockBajo();
  assert.deepStrictEqual(bajo.map((p) => p.nombre), ['Pan']);
});

test('importar productos desde CSV con ; y precios con punto de miles', async () => {
  const { bd } = await nueva();
  const r = bd.importarProductosCSV('codigo;nombre;precio;stock\n7802820600100;Bebida 1,5L;$1.990;24\n;Sin código;500;1\n123;;100;1\n');
  assert.strictEqual(r.creados, 2);
  assert.strictEqual(r.errores.length, 1);
  assert.strictEqual(bd.productoPorCodigo('7802820600100').precio, 1990);
  const r2 = bd.importarProductosCSV('codigo;nombre;precio;stock\n7802820600100;Bebida 1,5L;$2.190;30\n');
  assert.strictEqual(r2.actualizados, 1);
  const p = bd.productoPorCodigo('7802820600100');
  assert.strictEqual(p.precio, 2190);
  assert.strictEqual(p.stock, 30);
});

test('importar CSV: stock decimal con punto o coma y precios con punto de miles', async () => {
  const { bd } = await nueva();
  const r = bd.importarProductosCSV('codigo;nombre;precio;stock\n1;Queso;$ 1.990;1.5\n2;Jamón;2.500;0,75\n3;Arroz;1000;1.234,5');
  assert.deepStrictEqual(r.errores, []);
  assert.strictEqual(bd.productoPorCodigo('1').stock, 1.5);
  assert.strictEqual(bd.productoPorCodigo('1').precio, 1990);
  assert.strictEqual(bd.productoPorCodigo('2').stock, 0.75);
  assert.strictEqual(bd.productoPorCodigo('2').precio, 2500);
  assert.strictEqual(bd.productoPorCodigo('3').stock, 1234.5);
});

test('importar CSV: nombres entre comillas con el separador adentro', async () => {
  const { bd } = await nueva();
  const r = bd.importarProductosCSV('codigo,nombre,precio,stock\n10,"Queso, gouda",5000,2\n11,"Dice ""hola""",100,1\n');
  assert.deepStrictEqual(r.errores, []);
  assert.strictEqual(bd.productoPorCodigo('10').nombre, 'Queso, gouda');
  assert.strictEqual(bd.productoPorCodigo('10').precio, 5000);
  assert.strictEqual(bd.productoPorCodigo('11').nombre, 'Dice "hola"');
});

test('importar CSV dos veces no duplica productos sin código', async () => {
  const { bd } = await nueva();
  const csv = 'codigo;nombre;precio;stock\n;Pan amasado;1990;10\n;Queso, gouda;5000;1,5\n';
  assert.strictEqual(bd.importarProductosCSV(csv).creados, 2);
  const r = bd.importarProductosCSV(csv.replace('10', '8'));
  assert.strictEqual(r.creados, 0);
  assert.strictEqual(r.actualizados, 2);
  const productos = bd.buscarProductos('pan');
  assert.strictEqual(productos.length, 1);
  assert.strictEqual(productos[0].stock, 8);
});

test('importar CSV: celdas vacías no borran el precio ni el costo de un producto existente', async () => {
  const { bd } = await nueva();
  bd.guardarProducto({ codigo: '5', nombre: 'Leche', precio: 1100, costo: 700, stock: 3 });
  const r = bd.importarProductosCSV('codigo;nombre;precio;stock;costo\n5;Leche;;4;\n');
  assert.deepStrictEqual(r.errores, []);
  const p = bd.productoPorCodigo('5');
  assert.strictEqual(p.precio, 1100);
  assert.strictEqual(p.costo, 700);
  assert.strictEqual(p.stock, 4);
});

// ---------- usuarios, ventas del día y cierre (fase 1) ----------

test('primer administrador, PIN y usuarios', async () => {
  const { bd } = await nueva();
  assert.strictEqual(bd.hayUsuarios(), false);
  const admin = bd.crearPrimerAdmin({ nombre: 'Manuel', pin: '1234' });
  assert.strictEqual(admin.rol, 'admin');
  assert.strictEqual(admin.pin_hash, undefined, 'no debe devolver el PIN');
  assert.throws(() => bd.crearPrimerAdmin({ nombre: 'Otro', pin: '1234' }), /Ya existen/);
  assert.deepStrictEqual(bd.verificarPin(admin.id, '1234'), { id: admin.id, nombre: 'Manuel', rol: 'admin' });
  assert.throws(() => bd.verificarPin(admin.id, '9999'), /PIN incorrecto/);
  assert.throws(() => bd.guardarUsuario({ nombre: 'Ana', rol: 'cajero', pin: '12' }), /entre 4 y 8/);
  const ana = bd.guardarUsuario({ nombre: 'Ana', rol: 'cajero', pin: '5555' });
  assert.throws(() => bd.guardarUsuario({ nombre: 'ana', rol: 'cajero', pin: '5555' }), /Ya existe/);
  assert.strictEqual(bd.administradorConPin('5555'), null, 'el PIN de un cajero no autoriza');
  assert.strictEqual(bd.administradorConPin('1234').id, admin.id);
  // Cambiar nombre sin tocar el PIN.
  bd.guardarUsuario({ id: ana.id, nombre: 'Ana María', rol: 'cajero' });
  assert.strictEqual(bd.verificarPin(ana.id, '5555').nombre, 'Ana María');
  // Usuario inactivo no puede entrar.
  bd.guardarUsuario({ id: ana.id, nombre: 'Ana María', rol: 'cajero', activo: false });
  assert.throws(() => bd.verificarPin(ana.id, '5555'), /PIN incorrecto/);
  assert.strictEqual(bd.listarUsuarios().length, 1);
});

test('siempre queda un administrador activo', async () => {
  const { bd } = await nueva();
  const admin = bd.crearPrimerAdmin({ nombre: 'Manuel', pin: '1234' });
  assert.throws(() => bd.guardarUsuario({ id: admin.id, nombre: 'Manuel', rol: 'cajero' }), /al menos un administrador/);
  assert.throws(() => bd.guardarUsuario({ id: admin.id, nombre: 'Manuel', rol: 'admin', activo: false }), /al menos un administrador/);
  bd.guardarUsuario({ nombre: 'Jefa', rol: 'admin', pin: '4321' });
  bd.guardarUsuario({ id: admin.id, nombre: 'Manuel', rol: 'cajero' });
  assert.strictEqual(bd.verificarPin(admin.id, '1234').rol, 'cajero');
});

test('ventas del día y cierre registran al cajero y los productos', async () => {
  const { bd } = await nueva();
  const admin = bd.crearPrimerAdmin({ nombre: 'Manuel', pin: '1234' });
  const ana = bd.guardarUsuario({ nombre: 'Ana', rol: 'cajero', pin: '5555' });
  const pan = bd.guardarProducto({ codigo: '1', nombre: 'Pan', categoria: 'Panadería', precio: 1000, stock: 50 });
  const bebida = bd.guardarProducto({ codigo: '2', nombre: 'Bebida', categoria: 'Bebidas', precio: 1500, stock: 50 });
  bd.abrirCaja(10000, ana.id);
  const v1 = bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 3 }], medio_pago: 'efectivo', usuario_id: ana.id });
  bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 2 }, { producto_id: pan.id, cantidad: 1 }], medio_pago: 'debito', usuario_id: ana.id });
  const v3 = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], medio_pago: 'efectivo', usuario_id: ana.id });
  bd.anularVenta(v3.id, 'error', admin.id);
  assert.strictEqual(bd.obtenerVenta(v1.id).cajero, 'Ana');
  assert.strictEqual(bd.obtenerVenta(v3.id).nombre_anulo, 'Manuel');

  const { ahora } = require('../src/db');
  const dia = bd.ventasDelDia(ahora().slice(0, 10));
  assert.strictEqual(dia.cantidadVentas, 2);
  assert.strictEqual(dia.totalVentas, 3000 + 4000);
  assert.strictEqual(dia.porMedio.efectivo.total, 3000);
  assert.strictEqual(dia.porMedio.debito.total, 4000);
  assert.deepStrictEqual(dia.anuladas, { cantidad: 1, total: 1500 });
  assert.strictEqual(dia.ventas[0].cajero, 'Ana');
  const panDia = dia.productos.find((p) => p.nombre === 'Pan');
  assert.strictEqual(panDia.cantidad, 4);
  assert.strictEqual(dia.productos.find((p) => p.nombre === 'Bebida').cantidad, 2, 'la anulada no cuenta');

  const r = bd.cerrarCaja({ efectivo_contado: 13000, usuario_id: ana.id });
  assert.strictEqual(r.diferencia, 0);
  assert.strictEqual(r.caja.nombre_apertura, 'Ana');
  assert.strictEqual(r.caja.nombre_cierre, 'Ana');
  assert.deepStrictEqual(r.porCajero, [{ nombre: 'Ana', cantidad: 2, total: 7000 }]);
  assert.strictEqual(r.productos.length, 2);

  const botones = bd.productosParaVenta();
  assert.deepStrictEqual(botones.map((p) => p.categoria), ['Bebidas', 'Panadería']);
  assert.strictEqual(botones[0].costo, undefined, 'los botones no llevan el costo');
});

test('una base de la versión 1.0 se actualiza sin perder datos', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-'));
  const archivo = path.join(dir, 'caja.db');
  const vieja = new DatabaseSync(archivo);
  vieja.exec(`CREATE TABLE cajas (id INTEGER PRIMARY KEY AUTOINCREMENT, apertura TEXT NOT NULL, cierre TEXT,
    monto_inicial INTEGER NOT NULL DEFAULT 0, efectivo_contado INTEGER, notas TEXT DEFAULT '');
    CREATE TABLE ventas (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL, caja_id INTEGER NOT NULL,
    total INTEGER NOT NULL, medio_pago TEXT NOT NULL, pago_con INTEGER NOT NULL DEFAULT 0, vuelto INTEGER NOT NULL DEFAULT 0,
    anulada INTEGER NOT NULL DEFAULT 0, motivo_anulacion TEXT DEFAULT '');
    INSERT INTO cajas (apertura, monto_inicial) VALUES ('2026-12-01T09:00:00', 5000);
    INSERT INTO ventas (fecha, caja_id, total, medio_pago) VALUES ('2026-12-01T10:00:00', 1, 2500, 'efectivo');`);
  vieja.close();
  const bd = await BaseDatos.abrir(archivo);
  assert.strictEqual(bd.hayUsuarios(), false);
  const dia = bd.ventasDelDia('2026-12-01');
  assert.strictEqual(dia.totalVentas, 2500);
  assert.strictEqual(dia.ventas[0].cajero, null);
  assert.strictEqual(bd.resumenCaja(1).caja.nombre_apertura, '');
});

// ---------- inventario y bodegas (fase 2) ----------

test('bodegas: stock por bodega, traslados y venta desde la bodega de venta', async () => {
  const { bd } = await nueva();
  const [tienda] = bd.listarBodegas();
  assert.strictEqual(tienda.nombre, 'Tienda');
  const bodega = bd.guardarBodega({ nombre: 'Bodega trasera' });
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Arroz', precio: 1500, costo: 1000, stock: 5 });
  bd.entradaMercaderia({ referencia: 'F-10', bodega_id: bodega.id, items: [{ producto_id: p.id, cantidad: 20 }] });
  assert.strictEqual(bd.productoPorId(p.id).stock, 25);
  assert.strictEqual(bd.stockEnBodega(p.id, tienda.id), 5);
  assert.strictEqual(bd.stockEnBodega(p.id, bodega.id), 20);

  assert.throws(() => bd.trasladar({ origen_id: bodega.id, destino_id: tienda.id, items: [{ producto_id: p.id, cantidad: 30 }] }), /solo hay 20/);
  const t = bd.trasladar({ origen_id: bodega.id, destino_id: tienda.id, items: [{ producto_id: p.id, cantidad: 8 }] });
  assert.strictEqual(bd.stockEnBodega(p.id, tienda.id), 13);
  assert.strictEqual(bd.stockEnBodega(p.id, bodega.id), 12);
  assert.strictEqual(bd.productoPorId(p.id).stock, 25, 'un traslado no cambia el total');
  assert.strictEqual(bd.movimientosProducto(p.id).filter((m) => m.referencia === `T-${t.id}`).length, 2);

  bd.abrirCaja(0);
  const v = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 3 }], medio_pago: 'debito' });
  assert.strictEqual(bd.stockEnBodega(p.id, tienda.id), 10, 'la venta sale de la tienda');
  assert.strictEqual(bd.stockEnBodega(p.id, bodega.id), 12);
  assert.strictEqual(bd.productosParaVenta()[0].stock, 10, 'los botones muestran el stock de la tienda');
  bd.anularVenta(v.id, 'prueba');
  assert.strictEqual(bd.stockEnBodega(p.id, tienda.id), 13);

  assert.throws(() => bd.guardarBodega({ id: bodega.id, nombre: 'Bodega trasera', activo: false }), /Traslade o ajuste/);
});

test('una base con stock anterior queda todo en la bodega Tienda', async () => {
  const { bd, archivo } = await nueva();
  const p = bd.guardarProducto({ nombre: 'Leche', precio: 1000, stock: 7 });
  // Simula una base 1.0: sin filas de stock por bodega.
  bd.ejecutar('DELETE FROM stock_bodega');
  bd.cerrar();
  const bd2 = await BaseDatos.abrir(archivo);
  assert.strictEqual(bd2.stockEnBodega(p.id, bd2.bodegaVenta().id), 7);
});

test('variantes, unidad a granel y edición que conserva campos', async () => {
  const { bd } = await nueva();
  const m = bd.guardarProducto({ codigo: 'P-M', nombre: 'Polera', variante: 'M azul', categoria: 'Ropa', precio: 9990, stock: 3 });
  bd.guardarProducto({ codigo: 'P-L', nombre: 'Polera', variante: 'L azul', categoria: 'Ropa', precio: 9990, stock: 2 });
  const queso = bd.guardarProducto({ nombre: 'Queso laminado', unidad: 'kg', precio: 9000, stock: 2.5, vence: '2026-12-20' });
  assert.throws(() => bd.guardarProducto({ nombre: 'X', unidad: 'caja', precio: 1 }), /Unidad/);
  assert.strictEqual(bd.buscarProductos('polera l').length, 1);
  bd.abrirCaja(0);
  const v = bd.registrarVenta({ items: [{ producto_id: m.id, cantidad: 1 }, { producto_id: queso.id, cantidad: 0.35 }], medio_pago: 'debito' });
  assert.strictEqual(v.items[0].nombre, 'Polera M azul');
  assert.strictEqual(v.items[1].subtotal, 3150);
  // Editar sin enviar variante, unidad ni vencimiento los conserva (como hace la importación CSV).
  bd.guardarProducto({ id: queso.id, nombre: 'Queso laminado', precio: 9500 });
  const q = bd.productoPorId(queso.id);
  assert.strictEqual(q.unidad, 'kg');
  assert.strictEqual(q.vence, '2026-12-20');
});

test('mermas, alertas de vencimiento y sugerido de compra', async () => {
  const { bd } = await nueva();
  const { ahora } = require('../src/db');
  const hoy = ahora().slice(0, 10);
  const yogur = bd.guardarProducto({ nombre: 'Yogur', precio: 450, costo: 300, stock: 10, stock_minimo: 12, stock_maximo: 40, vence: hoy });
  bd.guardarProducto({ nombre: 'Fideos', precio: 900, stock: 50, stock_minimo: 10, vence: '2099-01-01' });
  const sal = bd.guardarProducto({ nombre: 'Sal', precio: 500, stock: 2, stock_minimo: 5 });
  assert.throws(() => bd.registrarMerma({ producto_id: yogur.id, cantidad: 1, motivo: 'porque sí' }), /Motivo/);
  bd.registrarMerma({ producto_id: yogur.id, cantidad: 2, motivo: 'vencido', nota: 'lote viejo' });
  assert.strictEqual(bd.productoPorId(yogur.id).stock, 8);
  assert.strictEqual(bd.movimientosProducto(yogur.id)[0].tipo, 'merma');

  const a = bd.alertas();
  assert.deepStrictEqual(a.porVencer.map((p) => p.nombre), ['Yogur']);
  assert.deepStrictEqual(a.stockBajo.map((p) => p.nombre).sort(), ['Sal', 'Yogur']);
  const s = bd.sugeridoCompra();
  assert.strictEqual(s.find((p) => p.id === yogur.id).pedir, 32, 'hasta el máximo');
  assert.strictEqual(s.find((p) => p.id === sal.id).pedir, 8, 'sin máximo: hasta el doble del mínimo');
  assert.strictEqual(s.find((p) => p.id === yogur.id).costo_estimado, 9600);
});

test('toma de inventario: ajusta solo lo contado y guarda las diferencias', async () => {
  const { bd } = await nueva();
  const tienda = bd.bodegaVenta();
  const a = bd.guardarProducto({ nombre: 'Azúcar', categoria: 'Abarrotes', precio: 1200, stock: 10 });
  const b = bd.guardarProducto({ nombre: 'Harina', categoria: 'Abarrotes', precio: 1100, stock: 6 });
  bd.guardarProducto({ nombre: 'Bebida', categoria: 'Bebidas', precio: 1500, stock: 4 });
  const t = bd.iniciarToma({ bodega_id: tienda.id, categoria: 'Abarrotes' });
  assert.strictEqual(t.items.length, 2);
  assert.throws(() => bd.iniciarToma({ bodega_id: tienda.id }), /Ya hay una toma/);
  bd.registrarConteo(t.id, a.id, 8);
  const cerrada = bd.cerrarToma(t.id);
  assert.strictEqual(cerrada.estado, 'cerrada');
  assert.strictEqual(bd.productoPorId(a.id).stock, 8);
  assert.strictEqual(bd.productoPorId(b.id).stock, 6, 'lo no contado no cambia');
  assert.strictEqual(cerrada.items.find((i) => i.producto_id === a.id).ajuste, -2);
  assert.throws(() => bd.registrarConteo(t.id, a.id, 1), /no está abierta/);
});

// ---------- caja, descuentos, promociones y devoluciones (fase 3) ----------

async function conCaja() {
  const { bd, archivo } = await nueva();
  const pan = bd.guardarProducto({ codigo: '1', nombre: 'Pan', categoria: 'Panadería', precio: 1000, costo: 600, stock: 100 });
  const bebida = bd.guardarProducto({ codigo: '2', nombre: 'Bebida', categoria: 'Bebidas', precio: 1500, costo: 900, stock: 100 });
  bd.abrirCaja(10000);
  return { bd, archivo, pan, bebida };
}

test('pago mixto con vuelto y totales por medio', async () => {
  const { bd, pan } = await conCaja();
  const v = bd.registrarVenta({
    items: [{ producto_id: pan.id, cantidad: 5 }],
    pagos: [{ medio: 'debito', monto: 3000 }, { medio: 'efectivo', monto: 5000 }],
  });
  assert.strictEqual(v.total, 5000);
  assert.strictEqual(v.medio_pago, 'mixto');
  assert.strictEqual(v.vuelto, 3000);
  assert.deepStrictEqual(v.pagos.map((p) => [p.medio, p.monto]), [['debito', 3000], ['efectivo', 2000]]);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 2000 }] }), /superan el total/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 1 }], pagos: [{ medio: 'debito', monto: 500 }] }), /Faltan 500/);
  const r = bd.resumenCaja(bd.cajaAbierta().id);
  assert.strictEqual(r.porMedio.debito.total, 3000);
  assert.strictEqual(r.porMedio.efectivo.total, 2000);
  assert.strictEqual(r.efectivoEsperado, 12000);
});

test('ingresos y egresos de caja cambian el efectivo esperado', async () => {
  const { bd } = await conCaja();
  bd.movimientoCaja({ tipo: 'egreso', monto: 3000, motivo: 'Pago gas' });
  bd.movimientoCaja({ tipo: 'ingreso', monto: 500, motivo: 'Sencillo' });
  assert.throws(() => bd.movimientoCaja({ tipo: 'egreso', monto: 100, motivo: '' }), /motivo/);
  const r = bd.resumenCaja(bd.cajaAbierta().id);
  assert.strictEqual(r.efectivoEsperado, 7500);
  assert.strictEqual(r.movimientos.length, 2);
});

test('descuentos manuales con tope del cajero y promociones automáticas', async () => {
  const { bd, pan, bebida } = await conCaja();
  bd.guardarPromocion({ nombre: '3x2 bebidas', tipo: 'nxm', categoria: 'Bebidas', lleva: 3, paga: 2 });
  bd.guardarPromocion({ nombre: 'Pan mayorista', tipo: 'mayorista', producto_id: pan.id, desde_cantidad: 10, precio_especial: 800 });
  bd.guardarPromocion({ nombre: 'Vencida', tipo: 'porcentaje', producto_id: pan.id, porcentaje: 50, fin: '2020-01-01' });
  let c = bd.calcularVenta({ items: [{ producto_id: bebida.id, cantidad: 7 }, { producto_id: pan.id, cantidad: 10 }] });
  assert.strictEqual(c.lineas[0].descuento, 3000, '7 bebidas: 2 gratis');
  assert.strictEqual(c.lineas[0].promocion, '3x2 bebidas');
  assert.strictEqual(c.lineas[1].subtotal, 8000, '10 panes a $800');
  assert.strictEqual(c.total, 7500 + 8000);
  assert.strictEqual(c.descuentoManualPct, 0);

  // 20 % manual en el pan (mayor que la promo de $2.000) + $500 de descuento a la venta.
  c = bd.calcularVenta({ items: [{ producto_id: pan.id, cantidad: 10, descuento_pct: 30 }], descuento: { tipo: 'monto', valor: 500 } });
  assert.strictEqual(c.lineas[0].descuento, 3000);
  assert.strictEqual(c.lineas[0].promocion, '');
  assert.strictEqual(c.total, 6500);
  assert.throws(
    () => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 10, descuento_pct: 30 }], medio_pago: 'debito', max_descuento_pct: 10 }),
    /supera el máximo/
  );
  const v = bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 10, descuento_pct: 30 }], descuento: { tipo: 'monto', valor: 500 }, medio_pago: 'debito' });
  assert.strictEqual(v.total, 6500);
  assert.strictEqual(v.descuento, 500);
  assert.strictEqual(v.items[0].costo, 600, 'guarda el costo del momento');
});

test('devolución parcial con vale de cambio que se usa en otra compra', async () => {
  const { bd, pan, bebida } = await conCaja();
  const v = bd.registrarVenta({
    items: [{ producto_id: pan.id, cantidad: 4 }, { producto_id: bebida.id, cantidad: 2 }],
    descuento: { tipo: 'monto', valor: 700 },
    medio_pago: 'efectivo',
  });
  assert.strictEqual(v.total, 6300);
  const bebidaItem = v.items.find((i) => i.producto_id === bebida.id);
  assert.throws(() => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: bebidaItem.id, cantidad: 3 }], medio: 'efectivo', motivo: 'x' }), /como máximo 2/);
  const d = bd.devolver({ venta_id: v.id, items: [{ venta_item_id: bebidaItem.id, cantidad: 2 }], medio: 'vale', motivo: 'No le gustó' });
  // 3.000 de bebidas menos su parte del descuento (3.000/7.000 * 700 = 300).
  assert.strictEqual(d.total, 2700);
  assert.ok(/^VC\d{6}$/.test(d.vale_codigo));
  assert.strictEqual(bd.productoPorId(bebida.id).stock, 100, 'las bebidas vuelven al stock');
  assert.throws(() => bd.anularVenta(v.id, 'x'), /devoluciones/);

  const v2 = bd.registrarVenta({
    items: [{ producto_id: pan.id, cantidad: 3 }],
    pagos: [{ medio: 'vale', monto: 2700, referencia: d.vale_codigo.toLowerCase() }, { medio: 'efectivo', monto: 300 }],
  });
  assert.strictEqual(v2.total, 3000);
  assert.strictEqual(bd.consultarVale(d.vale_codigo).saldo, 0);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 1 }], pagos: [{ medio: 'vale', monto: 1000, referencia: d.vale_codigo }] }), /saldo 0/);
  bd.anularVenta(v2.id, 'prueba');
  assert.strictEqual(bd.consultarVale(d.vale_codigo).saldo, 2700, 'anular devuelve el saldo al vale');

  const panItem = v.items.find((i) => i.producto_id === pan.id);
  bd.devolver({ venta_id: v.id, items: [{ venta_item_id: panItem.id, cantidad: 1, reingresa: false }], medio: 'efectivo', motivo: 'Venía malo' });
  assert.strictEqual(bd.productoPorId(pan.id).stock, 96, 'el dañado no vuelve al stock');
  const r = bd.resumenCaja(bd.cajaAbierta().id);
  assert.strictEqual(r.devoluciones.porMedio.efectivo, 900);
  assert.strictEqual(r.efectivoEsperado, 10000 + 6300 - 900);
});

// ---------- clientes, proveedores y órdenes de compra (fase 4) ----------

test('cliente con fiado, límite de crédito y abonos', async () => {
  const { bd, pan } = await conCaja();
  const c = bd.guardarCliente({ nombre: 'Doña Rosa', rut: '11.111.111-1', limite_credito: 10000 });
  assert.throws(() => bd.guardarCliente({ nombre: 'Otra', rut: '11.111.111-1' }), /Ya existe/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 1 }], medio_pago: 'cuenta' }), /elija el cliente/);
  bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 8 }], medio_pago: 'cuenta', cliente_id: c.id });
  assert.strictEqual(bd.saldoCliente(c.id), 8000);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 3 }], medio_pago: 'cuenta', cliente_id: c.id }), /límite de crédito/);
  assert.throws(() => bd.registrarAbono({ cliente_id: c.id, monto: 9000 }), /no puede ser mayor/);
  bd.registrarAbono({ cliente_id: c.id, monto: 5000, medio: 'efectivo' });
  assert.strictEqual(bd.saldoCliente(c.id), 3000);
  const ficha = bd.fichaCliente(c.id);
  assert.strictEqual(ficha.totalComprado, 8000);
  assert.strictEqual(ficha.abonos.length, 1);
  assert.strictEqual(bd.cuentasPorCobrar()[0].saldo, 3000);
  assert.strictEqual(bd.resumenCaja(bd.cajaAbierta().id).efectivoEsperado, 15000, 'el abono en efectivo entra a la caja');
});

test('orden de compra, recepción parcial y precios del proveedor', async () => {
  const { bd } = await nueva();
  const bodega = bd.guardarBodega({ nombre: 'Bodega' });
  const leche = bd.guardarProducto({ nombre: 'Leche', precio: 1100, costo: 700, stock: 2, stock_minimo: 10, stock_maximo: 30 });
  const pv = bd.guardarProveedor({ nombre: 'Distribuidora Sur', rut: '76.000.000-1' });
  const o = bd.crearOrden({ proveedor_id: pv.id, bodega_id: bodega.id, items: [{ producto_id: leche.id, cantidad: 24, costo: 720 }] });
  assert.strictEqual(o.estado, 'pendiente');
  assert.strictEqual(o.total, 17280);
  let r = bd.recibirOrden({ oc_id: o.id, referencia: 'F-555', items: [{ producto_id: leche.id, cantidad: 12, costo: 730, vence: '2027-01-15' }] });
  assert.strictEqual(r.estado, 'parcial');
  assert.strictEqual(bd.stockEnBodega(leche.id, bodega.id), 12);
  const p = bd.productoPorId(leche.id);
  // Costo promedio ponderado: (2 x 700 + 12 x 730) / 14 = 725,7 -> 726
  assert.strictEqual(p.costo, 726);
  assert.strictEqual(p.vence, '2027-01-15');
  r = bd.recibirOrden({ oc_id: o.id, items: [{ producto_id: leche.id, cantidad: 12 }] });
  assert.strictEqual(r.estado, 'recibida');
  const ficha = bd.fichaProveedor(pv.id);
  assert.strictEqual(ficha.precios[0].costo, 730);
  assert.strictEqual(ficha.totalComprado, 24 * 730);
  assert.throws(() => bd.recibirOrden({ oc_id: o.id, items: [{ producto_id: leche.id, cantidad: 1 }] }), /no está pendiente/);

  // El sugerido se agrupa por el último proveedor de cada producto.
  bd.ajustarStock({ producto_id: leche.id, stock_contado: 0, bodega_id: bodega.id });
  const grupos = bd.sugeridoPorProveedor();
  assert.strictEqual(grupos[0].proveedor, 'Distribuidora Sur');
  assert.strictEqual(grupos[0].items[0].costo, 730);
});

// ---------- reportes (fase 5) ----------

test('reportes: ranking con no vendidos, margen, rotación y cajeros', async () => {
  const { bd, pan, bebida } = await conCaja();
  bd.guardarProducto({ nombre: 'Sin ventas', precio: 100, stock: 5 });
  bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 10 }], medio_pago: 'efectivo' });
  bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 2 }], pagos: [{ medio: 'efectivo', monto: 1000 }, { medio: 'debito', monto: 2000 }] });
  const { ahora } = require('../src/db');
  const hoy = ahora().slice(0, 10);
  const ranking = bd.reporteRanking(hoy, hoy);
  assert.deepStrictEqual(ranking.map((r) => r.nombre), ['Pan', 'Bebida', 'Sin ventas']);
  assert.strictEqual(ranking[0].ganancia, 4000);
  const margen = bd.reporteMargenCategoria(hoy, hoy);
  assert.strictEqual(margen.find((m) => m.categoria === 'Panadería').margen, 40);
  const rot = bd.reporteRotacion(hoy, hoy);
  assert.strictEqual(rot.find((r) => r.nombre === 'Pan').dias_stock, 9);
  const dia = bd.reporteVentasPorDia(hoy, hoy)[0];
  assert.strictEqual(dia.efectivo, 11000);
  assert.strictEqual(dia.debito, 2000);
  assert.strictEqual(bd.reporteVentasPorCajero(hoy, hoy)[0].ventas, 2);
  assert.strictEqual(bd.reporteVentasPorPeriodo(hoy, hoy, 'mes')[0].total, 13000);
});

test('revisarRespaldo reconoce un respaldo y rechaza otros archivos', async () => {
  const { bd, archivo } = await nueva();
  bd.guardarProducto({ nombre: 'Pan', precio: 100, stock: 5 });
  bd.guardar();
  const info = await BaseDatos.revisarRespaldo(archivo);
  assert.strictEqual(info.productos, 1);
  assert.strictEqual(info.ventas, 0);
  const otro = path.join(path.dirname(archivo), 'otro.db');
  fs.writeFileSync(otro, 'no es una base de datos');
  await assert.rejects(BaseDatos.revisarRespaldo(otro), /no es un respaldo/);
});

// ---------- robustez del backend (2.1) ----------

test('cada venta queda en el disco al confirmarse y, si la escritura falla, se deshace completa', async () => {
  const { bd, archivo } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 10 });
  bd.abrirCaja(0);
  const v = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 2 }], medio_pago: 'debito' });
  // Otra conexión (como si el programa se hubiera cortado) ya ve la venta, sin llamar a guardar().
  const { DatabaseSync } = require('node:sqlite');
  const otra = new DatabaseSync(archivo, { readOnly: true });
  assert.strictEqual(otra.prepare('SELECT total FROM ventas WHERE id = ?').get(v.id).total, 2000);
  otra.close();
  // Falla a mitad de la venta (como un disco lleno): no queda nada a medias.
  bd.db.exec("CREATE TEMP TRIGGER falla BEFORE INSERT ON venta_pagos BEGIN SELECT RAISE(ABORT, 'disco lleno'); END");
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 3 }], medio_pago: 'debito' }), /disco lleno/);
  assert.strictEqual(bd.productoPorId(p.id).stock, 8);
  assert.strictEqual(bd.ventasDeCaja(bd.cajaAbierta().id).length, 1);
  assert.deepStrictEqual(bd.estadoGuardado(), { pendiente: false, error: '' });
});

test('respaldo comprimido: ocupa menos, se revisa y se puede recuperar', async () => {
  const { bd, archivo } = await nueva();
  for (let i = 0; i < 300; i++) bd.guardarProducto({ codigo: `C${i}`, nombre: `Producto número ${i}`, precio: 1000 + i });
  const destino = path.join(path.dirname(archivo), 'CajaLuz_prueba.db.gz');
  bd.copiaComprimida(destino);
  assert.ok(fs.statSync(destino).size < fs.statSync(archivo).size / 2, 'el respaldo comprimido es más chico');
  const info = await BaseDatos.revisarRespaldo(destino);
  assert.strictEqual(info.productos, 300);
  // Un .gz cortado (pendrive lleno) se rechaza.
  const cortado = path.join(path.dirname(archivo), 'CajaLuz_cortado.db.gz');
  fs.writeFileSync(cortado, fs.readFileSync(destino).subarray(0, 200));
  await assert.rejects(BaseDatos.revisarRespaldo(cortado), /no es un respaldo/);
  // Recuperar: se descomprime sobre el archivo de datos y abre con todo.
  const { descomprimirRespaldo } = require('../src/db');
  const recuperado = path.join(path.dirname(archivo), 'recuperado.db');
  descomprimirRespaldo(destino, recuperado);
  const otra = await BaseDatos.abrir(recuperado);
  assert.strictEqual(otra.buscarProductos('Producto número 299').length, 1);
});

test('el control de relaciones sigue activo después de guardar', async () => {
  const { bd } = await nueva();
  bd.guardar();
  bd.guardar();
  assert.strictEqual(bd.uno('PRAGMA foreign_keys').foreign_keys, 1);
  assert.throws(() => bd.ejecutar('INSERT INTO venta_items (venta_id, nombre, cantidad, precio, subtotal) VALUES (999, ?, 1, 1, 1)', ['x']), /FOREIGN KEY/);
});

test('una transacción dentro de otra no rompe y un error deshace todo', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 5 });
  assert.throws(() =>
    bd.transaccion(() => {
      bd.ajustarStock({ producto_id: p.id, stock_contado: 50 });
      throw new Error('falla a mitad');
    })
  );
  assert.strictEqual(bd.productoPorId(p.id).stock, 5);
});

test('un archivo dañado se reconoce y no se sobrescribe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-'));
  const archivo = path.join(dir, 'caja.db');
  fs.writeFileSync(archivo, 'esto no es una base de datos '.repeat(200));
  await assert.rejects(BaseDatos.abrir(archivo), (e) => e.code === 'DANADA');
  assert.match(fs.readFileSync(archivo, 'utf8'), /no es una base/);
});

test('si solo quedó el temporal de un guardado, se recupera', async () => {
  const { bd, archivo } = await nueva();
  bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000 });
  fs.renameSync(archivo, archivo + '.tmp');
  const otra = await BaseDatos.abrir(archivo);
  assert.strictEqual(otra.productoPorCodigo('1').nombre, 'Pan');
});

test('bloqueo: otro computador no puede abrir los mismos datos, salvo que el bloqueo esté abandonado', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-'));
  const archivo = path.join(dir, 'caja.db');
  const { tomarBloqueo } = require('../src/db');
  const caja1 = tomarBloqueo(archivo, { equipo: 'CAJA-1', pid: 111, ahoraMs: 1_000_000 });
  assert.throws(() => tomarBloqueo(archivo, { equipo: 'CAJA-2', pid: 222, ahoraMs: 1_060_000 }), (e) => e.code === 'BLOQUEADO' && /CAJA-1/.test(e.message));
  // 6 minutos sin latido: abandonado.
  const caja2 = tomarBloqueo(archivo, { equipo: 'CAJA-2', pid: 222, ahoraMs: 1_000_000 + 6 * 60_000 });
  caja1.soltar(); // no borra el bloqueo de otro
  assert.ok(fs.existsSync(archivo + '.lock'));
  caja2.soltar();
  assert.ok(!fs.existsSync(archivo + '.lock'));
});

test('stock negativo: se puede prohibir vender o mermar más de lo que hay', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 3 });
  bd.abrirCaja(0);
  // Por defecto se permite (el conteo puede estar atrasado).
  bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 4 }], medio_pago: 'debito' });
  assert.strictEqual(bd.productoPorId(p.id).stock, -1);
  bd.guardarConfig({ permitir_stock_negativo: '0' });
  bd.ajustarStock({ producto_id: p.id, stock_contado: 2 });
  assert.throws(
    () => bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }, { producto_id: p.id, cantidad: 2 }], medio_pago: 'debito' }),
    /No hay stock suficiente de "Pan" \(quedan 2\)/
  );
  assert.throws(() => bd.registrarMerma({ producto_id: p.id, cantidad: 5, motivo: 'vencido' }), /No hay stock suficiente/);
  bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 2 }], medio_pago: 'debito' });
  assert.strictEqual(bd.productoPorId(p.id).stock, 0);
  assert.throws(() => bd.guardarConfig({ permitir_stock_negativo: 'quizas' }), /no válida/);
});

test('costo: promedio ponderado por defecto o último costo, y el kardex guarda el valor', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Arroz', precio: 1500, costo: 1000, stock: 10 });
  bd.entradaMercaderia({ items: [{ producto_id: p.id, cantidad: 10, costo: 1200 }] });
  assert.strictEqual(bd.productoPorId(p.id).costo, 1100);
  bd.guardarConfig({ metodo_costo: 'ultimo' });
  bd.entradaMercaderia({ items: [{ producto_id: p.id, cantidad: 5, costo: 1300 }] });
  assert.strictEqual(bd.productoPorId(p.id).costo, 1300);
  const k = bd.reporteKardex(p.id, '2000-01-01', '2999-12-31');
  assert.deepStrictEqual(k.map((m) => [m.tipo, m.cantidad, m.costo]), [['inicial', 10, 1000], ['entrada', 10, 1100], ['entrada', 5, 1300]]);
  assert.strictEqual(k[1].valor, 11000);
  assert.ok(bd.reporteAuditoria('2000-01-01', '2999-12-31', 'Costo').length >= 2);
});

test('vales: usar el mismo vale dos veces en una venta no pasa de su saldo', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Polera', precio: 10000, stock: 10 });
  bd.abrirCaja(50000);
  const v = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'efectivo', pago_con: 10000 });
  const d = bd.devolver({ venta_id: v.id, items: [{ venta_item_id: v.items[0].id, cantidad: 1 }], medio: 'vale', motivo: 'talla' });
  const codigo = d.vale_codigo;
  assert.throws(
    () => bd.registrarVenta({
      items: [{ producto_id: p.id, cantidad: 2 }],
      pagos: [{ medio: 'vale', monto: 10000, referencia: codigo }, { medio: 'vale', monto: 10000, referencia: codigo }],
    }),
    /tiene saldo 10000/
  );
});

test('devoluciones: nunca se devuelve más de lo pagado y el efectivo debe alcanzar', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Lápiz', precio: 333, stock: 10 });
  bd.abrirCaja(0);
  const v = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 3 }], medio_pago: 'debito', descuento: { tipo: 'monto', valor: 100 } });
  assert.strictEqual(v.total, 899);
  // Se devuelve de a uno: la suma de las tres devoluciones es exactamente lo pagado.
  const ops = [];
  for (let i = 0; i < 3; i++) {
    ops.push(bd.devolver({ venta_id: v.id, items: [{ venta_item_id: v.items[0].id, cantidad: 1 }], medio: 'debito', motivo: 'x' }).total);
  }
  assert.strictEqual(ops.reduce((s, x) => s + x, 0), 899);
  // Efectivo: la caja tiene 0, no puede devolver efectivo.
  const v2 = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'debito' });
  assert.throws(() => bd.devolver({ venta_id: v2.id, items: [{ venta_item_id: v2.items[0].id, cantidad: 1 }], medio: 'efectivo', motivo: 'x' }), /no alcanza/);
});

test('IVA: los totales muestran neto e IVA según la tasa configurada', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Bebida', precio: 1190, stock: 10 });
  const caja = bd.abrirCaja(0);
  bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 10 }], medio_pago: 'debito' });
  assert.deepStrictEqual(bd.resumenCaja(caja.id).iva, { tasa: 19, neto: 10000, iva: 1900 });
  const hoy = new Date().toISOString().slice(0, 10);
  const dia = bd.ventasDelDia(require('../src/db').ahora().slice(0, 10));
  assert.strictEqual(dia.iva.iva, 1900);
  assert.throws(() => bd.guardarConfig({ tasa_iva: '-1' }), /IVA/);
  void hoy;
});

test('auditoría: precios, anulaciones, devoluciones, caja y usuarios quedan registrados con el usuario', async () => {
  const { bd } = await nueva();
  const admin = bd.crearPrimerAdmin({ nombre: 'Ana', pin: '1234' });
  bd.usuarioActual = admin.id;
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 10 });
  bd.guardarProducto({ ...p, precio: 1100 });
  bd.abrirCaja(5000, admin.id);
  const v = bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'efectivo', pago_con: 1100, usuario_id: admin.id });
  bd.anularVenta(v.id, 'error de digitación', admin.id);
  bd.guardarUsuario({ nombre: 'Beto', rol: 'cajero', pin: '5555' });
  bd.cerrarCaja({ efectivo_contado: 5000, usuario_id: admin.id });
  const log = bd.reporteAuditoria('2000-01-01', '2999-12-31');
  const acciones = log.map((x) => x.accion);
  for (const a of ['Producto creado', 'Producto modificado', 'Caja abierta', 'Venta anulada', 'Usuario creado', 'Caja cerrada']) {
    assert.ok(acciones.includes(a), `falta ${a}`);
  }
  assert.match(log.find((x) => x.accion === 'Producto modificado').detalle, /precio 1000 -> 1100/);
  // Todo lo que se hizo después de ingresar queda a nombre de Ana (la creación de Ana fue antes de ingresar).
  assert.ok(log.filter((x) => !x.detalle.startsWith('"Ana"')).every((x) => x.usuario === 'Ana'));
  assert.match(log.find((x) => x.accion === 'Caja cerrada').detalle, /diferencia 0/);
});

test('revisión de integridad: detecta y repara un stock total que no cuadra con las bodegas', async () => {
  const { bd } = await nueva();
  const p = bd.guardarProducto({ codigo: '1', nombre: 'Pan', precio: 1000, stock: 7 });
  assert.strictEqual(bd.verificarIntegridad().ok, true);
  bd.ejecutar('UPDATE productos SET stock = 99 WHERE id = ?', [p.id]);
  const r = bd.verificarIntegridad();
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.problemas[0].tipo, 'stock');
  const rep = bd.repararIntegridad();
  assert.strictEqual(rep.reparados, 1);
  assert.strictEqual(rep.ok, true);
  assert.strictEqual(bd.productoPorId(p.id).stock, 7);
});

test('recepción de compra rechaza cantidades o costos negativos', async () => {
  const { bd } = await nueva();
  const pv = bd.guardarProveedor({ nombre: 'Prov' });
  const p = bd.guardarProducto({ nombre: 'Leche', precio: 1100, costo: 700 });
  const o = bd.crearOrden({ proveedor_id: pv.id, items: [{ producto_id: p.id, cantidad: 5 }] });
  assert.throws(() => bd.recibirOrden({ oc_id: o.id, items: [{ producto_id: p.id, cantidad: 2, costo: -5 }] }), /negativo/);
  assert.strictEqual(bd.productoPorId(p.id).stock, 0, 'no quedó nada a medias');
});

// ---------- lista de compras automática y resumen diario (2.2) ----------

test('pedidos automáticos: una orden por proveedor, sin repetir lo ya pedido, y aviso de productos sin proveedor', async () => {
  const { bd } = await nueva();
  const bebidas = bd.guardarProveedor({ nombre: 'Bebidas SA', telefono: '+56911112222' });
  const pan = bd.guardarProveedor({ nombre: 'Panadería' });
  const coca = bd.guardarProducto({ nombre: 'COCA COLA 1.5L', precio: 2190, costo: 1500, stock: 2, stock_minimo: 6, stock_maximo: 24, proveedor_id: bebidas.id });
  const agua = bd.guardarProducto({ nombre: 'VITAL 1.5L', precio: 1300, costo: 930, stock: 0, stock_minimo: 4, proveedor_id: bebidas.id });
  const hall = bd.guardarProducto({ nombre: 'HALLULLA', precio: 2990, costo: 1700, unidad: 'kg', stock: 1.5, stock_minimo: 5, proveedor_id: pan.id });
  const sin = bd.guardarProducto({ nombre: 'HIELO', precio: 1500, costo: 700, stock: 0, stock_minimo: 3 });
  bd.guardarProducto({ nombre: 'TIENE STOCK', precio: 100, stock: 50, stock_minimo: 3, proveedor_id: bebidas.id });

  const r = bd.crearPedidosAutomaticos({});
  assert.strictEqual(r.ordenes.length, 2);
  const ocBebidas = r.ordenes.find((o) => o.proveedor === 'Bebidas SA');
  assert.deepStrictEqual(ocBebidas.items.map((i) => [i.producto_id, i.cantidad]).sort(), [[coca.id, 22], [agua.id, 8]].sort());
  assert.strictEqual(r.ordenes.find((o) => o.proveedor === 'Panadería').items[0].cantidad, 8.5);
  assert.deepStrictEqual(r.sinProveedor.map((p) => p.id), [sin.id]);
  void hall;

  // Lo pedido no se vuelve a pedir mientras no llegue.
  const otra = bd.crearPedidosAutomaticos({});
  assert.strictEqual(otra.ordenes.length, 0);
  // Llega la mitad de la Coca-Cola: sigue pedida la otra mitad, no se repite.
  bd.recibirOrden({ oc_id: ocBebidas.id, items: [{ producto_id: coca.id, cantidad: 11 }] });
  assert.strictEqual(bd.crearPedidosAutomaticos({}).ordenes.length, 0);

  const texto = bd.textoOrden(ocBebidas.id);
  assert.match(texto, /orden N° \d+/);
  assert.match(texto, /COCA COLA 1.5L: 11 un/);
  assert.match(texto, /VITAL 1.5L: 8 un/);
  assert.ok(bd.reporteAuditoria('2000-01-01', '2999-12-31', 'Pedidos automáticos').length >= 1);
});

test('el proveedor habitual del producto manda sobre el último que lo vendió', async () => {
  const { bd } = await nueva();
  const a = bd.guardarProveedor({ nombre: 'A' });
  const b = bd.guardarProveedor({ nombre: 'B' });
  const p = bd.guardarProducto({ nombre: 'X', precio: 100, costo: 50, stock: 0, stock_minimo: 2 });
  const o = bd.crearOrden({ proveedor_id: a.id, items: [{ producto_id: p.id, cantidad: 1 }] });
  bd.recibirOrden({ oc_id: o.id, items: [{ producto_id: p.id, cantidad: 1 }] });
  assert.strictEqual(bd.sugeridoPorProveedor()[0].proveedor, 'A');
  bd.guardarProducto({ ...bd.productoPorId(p.id), proveedor_id: b.id });
  assert.strictEqual(bd.sugeridoPorProveedor()[0].proveedor, 'B');
  assert.throws(() => bd.guardarProducto({ nombre: 'Y', precio: 1, proveedor_id: 999 }), /Proveedor no encontrado/);
});

test('resumen diario al cerrar la caja: ventas, medios, cierre y lo que falta reponer', async () => {
  const { bd } = await nueva();
  const pv = bd.guardarProveedor({ nombre: 'Bebidas SA' });
  const p = bd.guardarProducto({ nombre: 'COCA COLA 1.5L', precio: 2190, costo: 1500, stock: 7, stock_minimo: 6, proveedor_id: pv.id });
  bd.guardarConfig({ nombre_negocio: 'Minimarket Luz' });
  const caja = bd.abrirCaja(10000);
  bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 2 }], medio_pago: 'efectivo', pago_con: 5000 });
  bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'debito' });
  bd.cerrarCaja({ efectivo_contado: 14380 });
  const r = bd.resumenDiario(caja.id);
  assert.match(r.asunto, /Minimarket Luz: resumen del .* \$6\.570/);
  assert.match(r.texto, /Venta neta: \$6\.570 en 2 ventas/);
  assert.match(r.texto, /Efectivo: \$4\.380 \(1\)/);
  assert.match(r.texto, /Débito: \$2\.190 \(1\)/);
  assert.match(r.texto, /Caja N° \d+ .*diferencia \$0/);
  assert.match(r.texto, /Falta reponer:\n  Bebidas SA:\n    - COCA COLA 1.5L: quedan 4, pedir 8/);
  assert.strictEqual(r.porReponer, 1);
});
