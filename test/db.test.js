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
