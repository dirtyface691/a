'use strict';
// Pruebas de la auditoría de diciembre 2026: casos límite, datos maliciosos y carga.
// Las pruebas marcadas con { todo } describen fallas encontradas que aún no se corrigen:
// se ejecutan y muestran su resultado, pero no hacen fallar la suite.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BaseDatos } = require('../src/db');

async function nueva() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cajaluz-aud-'));
  const archivo = path.join(dir, 'caja.db');
  return { bd: await BaseDatos.abrir(archivo), archivo };
}

async function conCaja() {
  const r = await nueva();
  const bebida = r.bd.guardarProducto({ codigo: 'B1', nombre: 'Bebida 1.5L', precio: 1500, costo: 900, stock: 50 });
  const pan = r.bd.guardarProducto({ codigo: 'PAN', nombre: 'Pan amasado', precio: 2490, costo: 1200, stock: 30, unidad: 'kg' });
  r.bd.abrirCaja(20000);
  return { ...r, bebida, pan };
}

// ---------- entradas maliciosas o raras ----------

test('textos con comillas, SQL y HTML se guardan tal cual y no rompen búsquedas', async () => {
  const { bd } = await nueva();
  const raros = ["'; DROP TABLE ventas; --", '<img src=x onerror=alert(1)>', '50% off_promo', 'Ñandú "rojo"'];
  for (const [i, nombre] of raros.entries()) bd.guardarProducto({ codigo: `R${i}`, nombre, precio: 100 });
  for (const nombre of raros) assert.strictEqual(bd.buscarProductos(nombre).length, 1, nombre);
  // % y _ no son comodines: solo encuentran el nombre que los contiene
  assert.strictEqual(bd.buscarProductos('%').length, 1);
  assert.strictEqual(bd.buscarProductos('_').length, 1);
  assert.ok(bd.uno("SELECT name FROM sqlite_master WHERE name = 'ventas'"), 'la tabla ventas sigue ahí');
  assert.strictEqual(bd.productoPorId('1 OR 1=1'), null);
});

test('la venta rechaza cantidades, descuentos y pagos no numéricos', async () => {
  const { bd, bebida } = await conCaja();
  const vender = (extra) => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], medio_pago: 'efectivo', ...extra });
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: '2abc' }], medio_pago: 'efectivo' }), /número/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 0.0001 }], medio_pago: 'efectivo' }), /no válida/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: Infinity }], medio_pago: 'efectivo' }), /número/);
  assert.throws(() => vender({ medio_pago: 'bitcoin' }), /Medio de pago/);
  assert.throws(() => vender({ pagos: [{ medio: 'efectivo', monto: -1500 }] }), /negativos/);
  assert.throws(() => vender({ descuento: { tipo: 'monto', valor: 10.5 } }), /entero/);
  assert.throws(() => vender({ descuento: { tipo: 'porcentaje', valor: 150 } }), /100/);
  assert.throws(() => bd.registrarVenta({ items: { length: 1 }, medio_pago: 'efectivo' }), /no tiene productos/);
  assert.strictEqual(bd.productoPorId(bebida.id).stock, 50, 'nada de lo rechazado tocó el stock');
  assert.strictEqual(bd.ventasDeCaja(bd.cajaAbierta().id).length, 0);
});

test('un descuento negativo o de texto no sube el precio', async () => {
  const { bd, bebida } = await conCaja();
  const c1 = bd.calcularVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], descuento: { tipo: 'monto', valor: -500 } });
  const c2 = bd.calcularVenta({ items: [{ producto_id: bebida.id, cantidad: 1, descuento_pct: 'abc' }] });
  assert.strictEqual(c1.total, 1500);
  assert.strictEqual(c2.total, 1500);
  assert.throws(() => bd.calcularVenta({ items: [{ producto_id: bebida.id, cantidad: 1, descuento_pct: -10 }] }), /entre 0 y 100/);
});

// ---------- devoluciones, anulaciones y vales ----------

test('devoluciones de a una con descuento suman exactamente lo pagado', async () => {
  const { bd, bebida } = await conCaja();
  const v = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 3 }], medio_pago: 'efectivo', descuento: { tipo: 'monto', valor: 1 } });
  let devuelto = 0;
  for (let i = 0; i < 3; i++) {
    devuelto += bd.devolver({ venta_id: v.id, items: [{ venta_item_id: v.items[0].id, cantidad: 1 }], medio: 'efectivo', motivo: 'prueba' }).total;
  }
  assert.strictEqual(devuelto, v.total);
  assert.throws(
    () => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: v.items[0].id, cantidad: 1 }], medio: 'efectivo', motivo: 'otra vez' }),
    /como máximo 0/
  );
  assert.ok(bd.verificarIntegridad().ok);
});

test('devolución: cantidades negativas o de texto no se aceptan y la venta anulada no se devuelve', async () => {
  const { bd, bebida } = await conCaja();
  const v = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 2 }], medio_pago: 'efectivo' });
  const item = v.items[0].id;
  for (const cantidad of [-1, 'abc', 0]) {
    assert.throws(() => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: item, cantidad }], medio: 'efectivo', motivo: 'x' }), /Elija/);
  }
  assert.throws(() => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: 999, cantidad: 1 }], medio: 'efectivo', motivo: 'x' }), /no es de esta venta/);
  assert.throws(() => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: item, cantidad: 1 }], medio: 'efectivo', motivo: '  ' }), /motivo/);
  bd.anularVenta(v.id, 'error');
  assert.throws(() => bd.anularVenta(v.id, 'otra vez'), /ya está anulada/);
  assert.throws(() => bd.devolver({ venta_id: v.id, items: [{ venta_item_id: item, cantidad: 1 }], medio: 'efectivo', motivo: 'x' }), /anulada/);
  assert.strictEqual(bd.productoPorId(bebida.id).stock, 50);
});

test('vale: no se puede gastar más que su saldo ni usar uno que no existe; anular la venta lo repone', async () => {
  const { bd, bebida } = await conCaja();
  const v = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], medio_pago: 'debito' });
  const d = bd.devolver({ venta_id: v.id, items: [{ venta_item_id: v.items[0].id, cantidad: 1 }], medio: 'vale', motivo: 'cambio' });
  const codigo = d.vale_codigo;
  assert.match(codigo, /^VC\d{6}$/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 2 }], pagos: [{ medio: 'vale', monto: 3000, referencia: codigo }] }), /saldo/);
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], pagos: [{ medio: 'vale', monto: 1500, referencia: 'VC000000' }] }), /no existe/);
  // minúsculas: el código se normaliza
  const v2 = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], pagos: [{ medio: 'vale', monto: 1500, referencia: codigo.toLowerCase() }] });
  assert.strictEqual(bd.consultarVale(codigo).saldo, 0);
  bd.anularVenta(v2.id, 'error');
  assert.strictEqual(bd.consultarVale(codigo).saldo, 1500);
});

test('caja: no se abren dos, no se cierra sin abrir y no se anula en caja cerrada', async () => {
  const { bd, bebida } = await conCaja();
  assert.throws(() => bd.abrirCaja(0), /Ya hay una caja abierta/);
  const v = bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], medio_pago: 'efectivo' });
  assert.throws(() => bd.cerrarCaja({ efectivo_contado: 'mucho' }), /entero/);
  assert.throws(() => bd.cerrarCaja({ efectivo_contado: -1 }), /negativo/);
  const r = bd.cerrarCaja({ efectivo_contado: 21500 });
  assert.strictEqual(r.diferencia, 0);
  assert.throws(() => bd.cerrarCaja({ efectivo_contado: 0 }), /No hay una caja abierta/);
  assert.throws(() => bd.anularVenta(v.id, 'tarde'), /caja de esa venta ya está cerrada/);
  assert.throws(() => bd.movimientoCaja({ tipo: 'egreso', monto: 100, motivo: 'x' }), /No hay una caja abierta/);
});

test('granel: muchas ventas con decimales no acumulan error de redondeo', async () => {
  const { bd, pan } = await conCaja();
  for (let i = 0; i < 100; i++) bd.registrarVenta({ items: [{ producto_id: pan.id, cantidad: 0.1 }], medio_pago: 'efectivo' });
  assert.strictEqual(bd.productoPorId(pan.id).stock, 20);
  assert.ok(bd.verificarIntegridad().ok);
  const c = bd.calcularVenta({ items: [{ producto_id: pan.id, cantidad: 0.333 }] });
  assert.strictEqual(c.total, Math.round(0.333 * 2490));
});

test('usuarios: PIN con letras o corto se rechaza y el bloqueo de admin se mantiene', async () => {
  const { bd } = await nueva();
  for (const pin of ['12', 'abcd', '123456789', ' ', '12 34']) assert.throws(() => bd.crearPrimerAdmin({ nombre: 'A', pin }), /PIN/);
  const a = bd.crearPrimerAdmin({ nombre: 'Admin', pin: '4321' });
  assert.throws(() => bd.crearPrimerAdmin({ nombre: 'Otro', pin: '1111' }), /Ya existen/);
  assert.throws(() => bd.guardarUsuario({ nombre: 'X', rol: 'superadmin', pin: '1111' }), /Rol/);
  assert.throws(() => bd.verificarPin(a.id, '0000'), /PIN incorrecto/);
  assert.throws(() => bd.verificarPin(999, '4321'), /PIN incorrecto/);
  const fila = bd.uno('SELECT pin_hash, pin_sal FROM usuarios WHERE id = ?', [a.id]);
  assert.ok(!fila.pin_hash.includes('4321') && fila.pin_sal.length === 32, 'el PIN se guarda con hash y sal');
});

// ---------- carga ----------

test('carga: 3.000 ventas, se reabre igual y la integridad cuadra', async () => {
  const { bd, archivo } = await nueva();
  const productos = [];
  for (let i = 0; i < 100; i++) productos.push(bd.guardarProducto({ codigo: `C${i}`, nombre: `Producto ${i}`, precio: 500 + i * 10, costo: 300, stock: 1000 }));
  bd.abrirCaja(0);
  // Para que la prueba sea rápida, se guarda en disco una vez al final.
  const guardarOriginal = bd._guardarTrasCambio;
  bd._guardarTrasCambio = () => {};
  let total = 0;
  for (let i = 0; i < 3000; i++) {
    const items = [{ producto_id: productos[i % 100].id, cantidad: 1 + (i % 3) }, { producto_id: productos[(i * 7) % 100].id, cantidad: 1 }];
    total += bd.registrarVenta({ items, medio_pago: i % 2 ? 'efectivo' : 'debito' }).total;
  }
  bd._guardarTrasCambio = guardarOriginal;
  bd.guardar();
  const r = bd.resumenCaja(bd.cajaAbierta().id);
  assert.strictEqual(r.totalVentas, total);
  assert.strictEqual(r.cantidadVentas, 3000);
  assert.ok(bd.verificarIntegridad().ok);
  bd.cerrar();
  const otra = await BaseDatos.abrir(archivo);
  assert.strictEqual(otra.resumenCaja(otra.cajaAbierta().id).totalVentas, total);
  assert.ok(otra.verificarIntegridad().ok);
});

// ---------- fallas encontradas (pendientes de corregir) ----------

test('FALLA: un producto por unidad no debería venderse en fracciones', { todo: 'falta validar unidad en la venta' }, async () => {
  const { bd, bebida } = await conCaja();
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 0.5 }], medio_pago: 'efectivo' }));
});

test('FALLA: un pago en efectivo absurdo (código de barras escaneado en "Pagó con") debería rechazarse', { todo: 'falta tope razonable al monto recibido' }, async () => {
  const { bd, bebida } = await conCaja();
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: bebida.id, cantidad: 1 }], pagos: [{ medio: 'efectivo', monto: 7801234567890 }] }));
});

test('FALLA: un retiro de caja no debería dejar el efectivo esperado en negativo', { todo: 'falta validar el egreso contra el efectivo de la caja' }, async () => {
  const { bd } = await conCaja();
  assert.throws(() => bd.movimientoCaja({ tipo: 'egreso', monto: 999999, motivo: 'retiro' }));
});

test('FALLA: un producto desactivado no debería poder venderse', { todo: 'calcularVenta no revisa activo' }, async () => {
  const { bd } = await conCaja();
  const p = bd.guardarProducto({ codigo: 'X', nombre: 'Descontinuado', precio: 100, stock: 5, activo: 0 });
  assert.throws(() => bd.registrarVenta({ items: [{ producto_id: p.id, cantidad: 1 }], medio_pago: 'efectivo' }));
});

test('FALLA: el conteo de inventario no debería aceptar stock negativo', { todo: 'ajustarStock acepta stock_contado < 0' }, async () => {
  const { bd, bebida } = await conCaja();
  assert.throws(() => bd.ajustarStock({ producto_id: bebida.id, stock_contado: -5 }));
});

test('FALLA: dos usuarios no deberían compartir PIN (el del cajero autorizaría como admin)', { todo: 'falta exigir PIN único' }, async () => {
  const { bd } = await nueva();
  bd.crearPrimerAdmin({ nombre: 'Admin', pin: '1234' });
  assert.throws(() => bd.guardarUsuario({ nombre: 'Cajero', rol: 'cajero', pin: '1234' }));
});

test('FALLA: un costo absurdo en la recepción debería rechazarse', { todo: 'falta tope de costo' }, async () => {
  const { bd, bebida } = await conCaja();
  assert.throws(() => bd.entradaMercaderia({ items: [{ producto_id: bebida.id, cantidad: 1, costo: 1e15 }] }));
});
