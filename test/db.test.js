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
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const vieja = new SQL.Database();
  vieja.exec(`CREATE TABLE cajas (id INTEGER PRIMARY KEY AUTOINCREMENT, apertura TEXT NOT NULL, cierre TEXT,
    monto_inicial INTEGER NOT NULL DEFAULT 0, efectivo_contado INTEGER, notas TEXT DEFAULT '');
    CREATE TABLE ventas (id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL, caja_id INTEGER NOT NULL,
    total INTEGER NOT NULL, medio_pago TEXT NOT NULL, pago_con INTEGER NOT NULL DEFAULT 0, vuelto INTEGER NOT NULL DEFAULT 0,
    anulada INTEGER NOT NULL DEFAULT 0, motivo_anulacion TEXT DEFAULT '');
    INSERT INTO cajas (apertura, monto_inicial) VALUES ('2026-12-01T09:00:00', 5000);
    INSERT INTO ventas (fecha, caja_id, total, medio_pago) VALUES ('2026-12-01T10:00:00', 1, 2500, 'efectivo');`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-'));
  const archivo = path.join(dir, 'caja.db');
  fs.writeFileSync(archivo, Buffer.from(vieja.export()));
  const bd = await BaseDatos.abrir(archivo);
  assert.strictEqual(bd.hayUsuarios(), false);
  const dia = bd.ventasDelDia('2026-12-01');
  assert.strictEqual(dia.totalVentas, 2500);
  assert.strictEqual(dia.ventas[0].cajero, null);
  assert.strictEqual(bd.resumenCaja(1).caja.nombre_apertura, '');
});
