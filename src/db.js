'use strict';
// Núcleo de CajaLuz: base de datos SQLite (sql.js) y reglas del negocio.
// No depende de Electron, así se puede probar con `npm test`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS config (
  clave TEXT PRIMARY KEY,
  valor TEXT
);
CREATE TABLE IF NOT EXISTS productos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT UNIQUE,
  nombre TEXT NOT NULL,
  categoria TEXT DEFAULT '',
  precio INTEGER NOT NULL DEFAULT 0,
  costo INTEGER NOT NULL DEFAULT 0,
  stock REAL NOT NULL DEFAULT 0,
  stock_minimo REAL NOT NULL DEFAULT 0,
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_productos_nombre ON productos(nombre);
CREATE TABLE IF NOT EXISTS cajas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  apertura TEXT NOT NULL,
  cierre TEXT,
  monto_inicial INTEGER NOT NULL DEFAULT 0,
  efectivo_contado INTEGER,
  notas TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS ventas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  caja_id INTEGER NOT NULL REFERENCES cajas(id),
  total INTEGER NOT NULL,
  medio_pago TEXT NOT NULL,
  pago_con INTEGER NOT NULL DEFAULT 0,
  vuelto INTEGER NOT NULL DEFAULT 0,
  anulada INTEGER NOT NULL DEFAULT 0,
  motivo_anulacion TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_ventas_fecha ON ventas(fecha);
CREATE INDEX IF NOT EXISTS idx_ventas_caja ON ventas(caja_id);
CREATE TABLE IF NOT EXISTS venta_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  producto_id INTEGER REFERENCES productos(id),
  codigo TEXT,
  nombre TEXT NOT NULL,
  cantidad REAL NOT NULL,
  precio INTEGER NOT NULL,
  subtotal INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_venta ON venta_items(venta_id);
CREATE INDEX IF NOT EXISTS idx_items_producto ON venta_items(producto_id);
CREATE TABLE IF NOT EXISTS movimientos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  tipo TEXT NOT NULL,
  cantidad REAL NOT NULL,
  stock_resultante REAL NOT NULL,
  referencia TEXT DEFAULT '',
  nota TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_mov_producto ON movimientos(producto_id, fecha);
CREATE INDEX IF NOT EXISTS idx_mov_referencia ON movimientos(referencia);
CREATE TABLE IF NOT EXISTS bodegas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
  activo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS stock_bodega (
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  bodega_id INTEGER NOT NULL REFERENCES bodegas(id),
  cantidad REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (producto_id, bodega_id)
);
CREATE TABLE IF NOT EXISTS traslados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  origen_id INTEGER NOT NULL REFERENCES bodegas(id),
  destino_id INTEGER NOT NULL REFERENCES bodegas(id),
  nota TEXT DEFAULT '',
  usuario_id INTEGER
);
CREATE TABLE IF NOT EXISTS tomas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inicio TEXT NOT NULL,
  cierre TEXT,
  bodega_id INTEGER NOT NULL REFERENCES bodegas(id),
  categoria TEXT DEFAULT '',
  estado TEXT NOT NULL DEFAULT 'abierta',
  usuario_id INTEGER,
  nota TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS toma_items (
  toma_id INTEGER NOT NULL REFERENCES tomas(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  teorico REAL NOT NULL,
  contado REAL,
  ajuste REAL,
  PRIMARY KEY (toma_id, producto_id)
);
CREATE TABLE IF NOT EXISTS usuarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE COLLATE NOCASE,
  rol TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  pin_sal TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL
);
`;

// Columnas agregadas después de la versión 1.0: se crean al abrir una base antigua.
const COLUMNAS_NUEVAS = [
  ['ventas', 'usuario_id', 'INTEGER REFERENCES usuarios(id)'],
  ['ventas', 'anulada_por', 'INTEGER REFERENCES usuarios(id)'],
  ['cajas', 'usuario_apertura', 'INTEGER REFERENCES usuarios(id)'],
  ['cajas', 'usuario_cierre', 'INTEGER REFERENCES usuarios(id)'],
  ['ventas', 'bodega_id', 'INTEGER'],
  ['productos', 'variante', "TEXT NOT NULL DEFAULT ''"],
  ['productos', 'unidad', "TEXT NOT NULL DEFAULT 'un'"],
  ['productos', 'stock_maximo', 'REAL NOT NULL DEFAULT 0'],
  ['productos', 'vence', 'TEXT'],
  ['movimientos', 'bodega_id', 'INTEGER'],
  ['movimientos', 'usuario_id', 'INTEGER'],
];

const UNIDADES = ['un', 'kg', 'lt', 'mt'];
const MOTIVOS_MERMA = ['vencido', 'dañado', 'robo o pérdida', 'consumo interno', 'otro'];

const ROLES = ['admin', 'cajero'];
const NOMBRE_ROL = { admin: 'Administrador', cajero: 'Cajero' };

// "Polera" + "M azul" -> "Polera M azul"
function nombreCompleto(p) {
  return p.variante ? `${p.nombre} ${p.variante}` : p.nombre;
}

function hashPin(pin, sal) {
  return crypto.scryptSync(String(pin), sal, 32).toString('hex');
}

function validarPin(pin) {
  const t = String(pin ?? '').trim();
  if (!/^\d{4,8}$/.test(t)) throw new Error('El PIN debe tener entre 4 y 8 números');
  return t;
}

const CONFIG_INICIAL = {
  nombre_negocio: 'Mi Negocio',
  direccion: '',
  telefono: '',
  rut: '',
  mensaje_comprobante: 'Gracias por su compra',
  impresora: '',
  imprimir_sin_preguntar: '0',
  imprimir_al_vender: '1',
  carpeta_respaldos: '',
  respaldos_a_guardar: '60',
  bodega_venta: '',
  dias_aviso_vencimiento: '15',
};

const MEDIOS_PAGO = ['efectivo', 'debito', 'credito', 'transferencia'];

function ahora() {
  // Hora local en formato ISO sin zona: "2026-12-14T15:04:05"
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function entero(valor, campo) {
  const n = Number(valor);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${campo}: debe ser un número entero`);
  return n;
}

function numero(valor, campo) {
  const n = Number(valor);
  if (!Number.isFinite(n)) throw new Error(`${campo}: debe ser un número`);
  return Math.round(n * 1000) / 1000;
}

// Lee un CSV respetando comillas: "Queso, gouda" es una sola celda y "" es una comilla.
// Detecta el separador (; o ,) en la primera línea. Cada fila guarda su número de línea.
function leerCSV(texto) {
  const primera = texto.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, '');
  const sep = (primera.match(/;/g) || []).length >= (primera.match(/,/g) || []).length ? ';' : ',';
  const filas = [];
  let fila = [];
  let celda = '';
  let comillas = false;
  let linea = 1;
  let inicioFila = 1;
  const cerrarFila = () => {
    fila.push(celda);
    if (fila.some((c) => c.trim() !== '')) {
      fila.linea = inicioFila;
      filas.push(fila);
    }
    fila = [];
    celda = '';
  };
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (comillas) {
      if (ch === '"') {
        if (texto[i + 1] === '"') {
          celda += '"';
          i++;
        } else {
          comillas = false;
        }
      } else {
        if (ch === '\n') linea++;
        celda += ch;
      }
    } else if (ch === '"' && celda.trim() === '') {
      celda = '';
      comillas = true;
    } else if (ch === sep) {
      fila.push(celda);
      celda = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && texto[i + 1] === '\n') i++;
      cerrarFila();
      linea++;
      inicioFila = linea;
    } else {
      celda += ch;
    }
  }
  if (celda !== '' || fila.length) cerrarFila();
  return filas;
}

// Convierte un número escrito en una planilla chilena o con punto decimal:
// "1.990" y "$ 1.990" -> 1990 (punto de miles), "1,5" -> 1.5, "1.234,5" -> 1234.5, "1.5" -> 1.5.
function numeroCSV(valor) {
  let t = String(valor ?? '').replace(/[$\s]/g, '');
  if (t === '') return 0;
  if (t.includes(',')) {
    t = t.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) {
    t = t.replace(/\./g, '');
  }
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`"${valor}" no es un número`);
  return n;
}

class BaseDatos {
  static async abrir(archivo) {
    const SQL = await initSqlJs({
      locateFile: (f) => path.join(path.dirname(require.resolve('sql.js')), f),
    });
    const existe = fs.existsSync(archivo);
    const db = existe ? new SQL.Database(fs.readFileSync(archivo)) : new SQL.Database();
    const bd = new BaseDatos(db, archivo);
    bd._iniciar();
    if (!existe) bd.guardar();
    return bd;
  }

  constructor(db, archivo) {
    this.db = db;
    this.archivo = archivo;
  }

  _iniciar() {
    this.db.run('PRAGMA foreign_keys = ON;');
    this.db.exec(ESQUEMA);
    for (const [tabla, columna, tipo] of COLUMNAS_NUEVAS) {
      const existe = this.todos(`PRAGMA table_info(${tabla})`).some((c) => c.name === columna);
      if (!existe) this.db.run(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
    }
    // Bodega inicial "Tienda": recibe el stock que había antes de usar bodegas.
    if (!this.uno('SELECT id FROM bodegas LIMIT 1')) this.db.run("INSERT INTO bodegas (nombre) VALUES ('Tienda')");
    const principal = this.uno('SELECT MIN(id) AS id FROM bodegas').id;
    this.db.run(
      `INSERT INTO stock_bodega (producto_id, bodega_id, cantidad)
       SELECT id, ?, stock FROM productos
       WHERE stock <> 0 AND id NOT IN (SELECT producto_id FROM stock_bodega)`,
      [principal]
    );
    for (const [clave, valor] of Object.entries(CONFIG_INICIAL)) {
      this.db.run('INSERT OR IGNORE INTO config (clave, valor) VALUES (?, ?)', [clave, valor]);
    }
  }

  // Guarda en disco de forma segura: primero a un archivo temporal y luego lo reemplaza.
  guardar() {
    fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
    const tmp = this.archivo + '.tmp';
    fs.writeFileSync(tmp, Buffer.from(this.db.export()));
    fs.renameSync(tmp, this.archivo);
  }

  cerrar() {
    this.guardar();
    this.db.close();
  }

  // ---------- utilidades SQL ----------
  todos(sql, params = []) {
    const st = this.db.prepare(sql);
    try {
      st.bind(params);
      const filas = [];
      while (st.step()) filas.push(st.getAsObject());
      return filas;
    } finally {
      st.free();
    }
  }

  uno(sql, params = []) {
    return this.todos(sql, params)[0] || null;
  }

  ejecutar(sql, params = []) {
    this.db.run(sql, params);
  }

  ultimoId() {
    return this.uno('SELECT last_insert_rowid() AS id').id;
  }

  // Ejecuta varias operaciones como una sola: o se guardan todas o ninguna.
  transaccion(fn) {
    this.db.run('BEGIN');
    try {
      const r = fn();
      this.db.run('COMMIT');
      this.guardar();
      return r;
    } catch (e) {
      this.db.run('ROLLBACK');
      throw e;
    }
  }

  // ---------- configuración ----------
  obtenerConfig() {
    const cfg = {};
    for (const f of this.todos('SELECT clave, valor FROM config')) cfg[f.clave] = f.valor;
    return cfg;
  }

  guardarConfig(valores) {
    return this.transaccion(() => {
      for (const [clave, valor] of Object.entries(valores)) {
        if (!(clave in CONFIG_INICIAL)) throw new Error(`Opción desconocida: ${clave}`);
        this.ejecutar('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)', [clave, String(valor ?? '')]);
      }
      return this.obtenerConfig();
    });
  }

  // ---------- productos ----------
  buscarProductos(texto = '', { incluirInactivos = false, limite = 200 } = {}) {
    const t = String(texto).trim();
    const filtroActivo = incluirInactivos ? '' : 'AND activo = 1';
    if (!t) {
      return this.todos(`SELECT * FROM productos WHERE 1=1 ${filtroActivo} ORDER BY nombre, variante LIMIT ?`, [limite]);
    }
    const like = `%${t.replace(/[%_]/g, (c) => '\\' + c)}%`;
    return this.todos(
      `SELECT * FROM productos
       WHERE (codigo = ? OR (nombre || ' ' || variante) LIKE ? ESCAPE '\\' OR codigo LIKE ? ESCAPE '\\') ${filtroActivo}
       ORDER BY (codigo = ?) DESC, nombre, variante LIMIT ?`,
      [t, like, like, t, limite]
    );
  }

  productoPorCodigo(codigo) {
    return this.uno('SELECT * FROM productos WHERE codigo = ? AND activo = 1', [String(codigo).trim()]);
  }

  productoPorId(id) {
    return this.uno('SELECT * FROM productos WHERE id = ?', [id]);
  }

  guardarProducto(datos) {
    const nombre = String(datos.nombre || '').trim();
    if (!nombre) throw new Error('El producto necesita un nombre');
    const codigo = String(datos.codigo || '').trim() || null;
    const precio = entero(datos.precio ?? 0, 'Precio');
    const costo = entero(datos.costo ?? 0, 'Costo');
    if (precio < 0 || costo < 0) throw new Error('El precio y el costo no pueden ser negativos');
    const stockMinimo = numero(datos.stock_minimo ?? 0, 'Stock mínimo');
    // Al editar, los campos que no se envían conservan su valor (por ejemplo, desde la importación CSV).
    const actual = datos.id ? this.productoPorId(Number(datos.id)) || {} : {};
    const dato = (campo, porDefecto) => (datos[campo] !== undefined ? datos[campo] : actual[campo] ?? porDefecto);
    const stockMaximo = numero(dato('stock_maximo', 0), 'Stock máximo');
    const categoria = String(datos.categoria || '').trim();
    const variante = String(dato('variante', '') || '').trim();
    const unidad = dato('unidad', 'un') || 'un';
    if (!UNIDADES.includes(unidad)) throw new Error('Unidad no válida');
    const vence = dato('vence', null) ? String(dato('vence', null)) : null;
    if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) throw new Error('Fecha de vencimiento no válida');
    const activo = datos.activo === undefined ? 1 : datos.activo ? 1 : 0;
    const id = datos.id ? Number(datos.id) : null;

    if (codigo) {
      const otro = this.uno('SELECT id, nombre FROM productos WHERE codigo = ?', [codigo]);
      if (otro && otro.id !== id) throw new Error(`El código ${codigo} ya lo usa "${otro.nombre}"`);
    }

    return this.transaccion(() => {
      if (id) {
        this.ejecutar(
          `UPDATE productos SET codigo=?, nombre=?, categoria=?, precio=?, costo=?, stock_minimo=?, activo=?,
             variante=?, unidad=?, stock_maximo=?, vence=? WHERE id=?`,
          [codigo, nombre, categoria, precio, costo, stockMinimo, activo, variante, unidad, stockMaximo, vence, id]
        );
        return this.productoPorId(id);
      }
      const stockInicial = numero(datos.stock ?? 0, 'Stock inicial');
      this.ejecutar(
        `INSERT INTO productos (codigo, nombre, categoria, precio, costo, stock, stock_minimo, activo, creado,
                                variante, unidad, stock_maximo, vence)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        [codigo, nombre, categoria, precio, costo, stockMinimo, activo, ahora(), variante, unidad, stockMaximo, vence]
      );
      const nuevoId = this.ultimoId();
      if (stockInicial !== 0) {
        this._mover(nuevoId, 'inicial', stockInicial, '', 'Stock inicial', { bodegaId: datos.bodega_id, usuarioId: datos.usuario_id });
      }
      return this.productoPorId(nuevoId);
    });
  }

  // ---------- bodegas ----------
  bodegaVenta() {
    const id = Number(this.obtenerConfig().bodega_venta);
    const b = id ? this.uno('SELECT * FROM bodegas WHERE id = ? AND activo = 1', [id]) : null;
    return b || this.uno('SELECT * FROM bodegas WHERE activo = 1 ORDER BY id LIMIT 1');
  }

  _bodega(id) {
    if (!id) return this.bodegaVenta();
    const b = this.uno('SELECT * FROM bodegas WHERE id = ?', [Number(id)]);
    if (!b) throw new Error('Bodega no encontrada');
    if (!b.activo) throw new Error(`La bodega "${b.nombre}" está desactivada`);
    return b;
  }

  listarBodegas({ incluirInactivas = false } = {}) {
    return this.todos(
      `SELECT b.*, COALESCE(SUM(CASE WHEN s.cantidad > 0 THEN s.cantidad * p.costo END), 0) AS valor_costo,
              COUNT(CASE WHEN s.cantidad <> 0 THEN 1 END) AS productos
       FROM bodegas b LEFT JOIN stock_bodega s ON s.bodega_id = b.id LEFT JOIN productos p ON p.id = s.producto_id
       ${incluirInactivas ? '' : 'WHERE b.activo = 1'} GROUP BY b.id ORDER BY b.id`
    );
  }

  guardarBodega({ id, nombre, activo }) {
    const n = String(nombre || '').trim();
    if (!n) throw new Error('La bodega necesita un nombre');
    const otra = this.uno('SELECT id FROM bodegas WHERE nombre = ? COLLATE NOCASE', [n]);
    if (otra && otra.id !== Number(id || 0)) throw new Error(`Ya existe la bodega "${n}"`);
    const act = activo === undefined ? 1 : activo ? 1 : 0;
    return this.transaccion(() => {
      if (id) {
        if (!act) {
          const conStock = this.uno('SELECT COUNT(*) AS n FROM stock_bodega WHERE bodega_id = ? AND cantidad <> 0', [id]).n;
          if (conStock) throw new Error('Traslade o ajuste el stock de esta bodega antes de desactivarla');
          if (this.uno('SELECT COUNT(*) AS n FROM bodegas WHERE activo = 1 AND id <> ?', [id]).n === 0) {
            throw new Error('Debe quedar al menos una bodega activa');
          }
        }
        this.ejecutar('UPDATE bodegas SET nombre = ?, activo = ? WHERE id = ?', [n, act, id]);
        return this.uno('SELECT * FROM bodegas WHERE id = ?', [id]);
      }
      this.ejecutar('INSERT INTO bodegas (nombre, activo) VALUES (?, ?)', [n, act]);
      return this.uno('SELECT * FROM bodegas WHERE id = ?', [this.ultimoId()]);
    });
  }

  stockEnBodega(productoId, bodegaId) {
    const f = this.uno('SELECT cantidad FROM stock_bodega WHERE producto_id = ? AND bodega_id = ?', [productoId, bodegaId]);
    return f ? f.cantidad : 0;
  }

  stockPorBodega(productoId) {
    return this.todos(
      `SELECT b.id AS bodega_id, b.nombre, COALESCE(s.cantidad, 0) AS cantidad
       FROM bodegas b LEFT JOIN stock_bodega s ON s.bodega_id = b.id AND s.producto_id = ?
       WHERE b.activo = 1 OR s.cantidad <> 0 ORDER BY b.id`,
      [productoId]
    );
  }

  // Cambia el stock de una bodega (por defecto la de venta), recalcula el total del producto
  // y deja el registro en movimientos. Debe llamarse dentro de una transacción.
  _mover(productoId, tipo, cantidad, referencia = '', nota = '', { bodegaId = null, usuarioId = null } = {}) {
    const p = this.uno('SELECT stock FROM productos WHERE id = ?', [productoId]);
    if (!p) throw new Error('Producto no encontrado');
    const bodega = this._bodega(bodegaId);
    const enBodega = Math.round((this.stockEnBodega(productoId, bodega.id) + cantidad) * 1000) / 1000;
    this.ejecutar('INSERT OR REPLACE INTO stock_bodega (producto_id, bodega_id, cantidad) VALUES (?, ?, ?)', [
      productoId,
      bodega.id,
      enBodega,
    ]);
    const nuevo = Math.round((p.stock + cantidad) * 1000) / 1000;
    this.ejecutar('UPDATE productos SET stock = ? WHERE id = ?', [nuevo, productoId]);
    this.ejecutar(
      `INSERT INTO movimientos (fecha, producto_id, tipo, cantidad, stock_resultante, referencia, nota, bodega_id, usuario_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ahora(), productoId, tipo, cantidad, nuevo, referencia, nota, bodega.id, usuarioId]
    );
    return enBodega;
  }

  // Entrada de mercadería: suma stock en la bodega elegida. Opcionalmente actualiza el costo.
  entradaMercaderia({ referencia = '', nota = '', items, bodega_id = null, usuario_id = null }) {
    if (!Array.isArray(items) || items.length === 0) throw new Error('Agregue al menos un producto');
    return this.transaccion(() => {
      for (const it of items) {
        const cantidad = numero(it.cantidad, 'Cantidad');
        if (cantidad <= 0) throw new Error('La cantidad de una entrada debe ser mayor que cero');
        this._mover(it.producto_id, 'entrada', cantidad, String(referencia).trim(), nota, {
          bodegaId: bodega_id,
          usuarioId: usuario_id,
        });
        if (it.costo !== undefined && it.costo !== '' && it.costo !== null) {
          this.ejecutar('UPDATE productos SET costo = ? WHERE id = ?', [entero(it.costo, 'Costo'), it.producto_id]);
        }
        if (it.vence) {
          // Si llega un lote que vence antes, se guarda esa fecha como la próxima.
          this.ejecutar('UPDATE productos SET vence = ? WHERE id = ? AND (vence IS NULL OR vence > ?)', [
            String(it.vence),
            it.producto_id,
            String(it.vence),
          ]);
        }
      }
      return { ok: true, items: items.length };
    });
  }

  // Deja el stock de una bodega en la cantidad contada. Debe llamarse dentro de una transacción.
  _ajustarA(productoId, contado, bodegaId, nota, referencia = '', usuarioId = null) {
    const bodega = this._bodega(bodegaId);
    const diferencia = Math.round((contado - this.stockEnBodega(productoId, bodega.id)) * 1000) / 1000;
    if (diferencia !== 0) this._mover(productoId, 'ajuste', diferencia, referencia, nota, { bodegaId: bodega.id, usuarioId });
    return diferencia;
  }

  // Ajuste por inventario: deja el stock de la bodega en la cantidad contada.
  ajustarStock({ producto_id, stock_contado, nota = '', bodega_id = null, usuario_id = null }) {
    const contado = numero(stock_contado, 'Stock contado');
    return this.transaccion(() => {
      if (!this.productoPorId(producto_id)) throw new Error('Producto no encontrado');
      this._ajustarA(producto_id, contado, bodega_id, nota || 'Ajuste por inventario', '', usuario_id);
      return this.productoPorId(producto_id);
    });
  }

  // Traslado entre bodegas: sale de una y entra en la otra con la misma referencia.
  trasladar({ origen_id, destino_id, items, nota = '', usuario_id = null }) {
    const origen = this._bodega(origen_id);
    const destino = this._bodega(destino_id);
    if (origen.id === destino.id) throw new Error('El origen y el destino deben ser distintos');
    if (!Array.isArray(items) || items.length === 0) throw new Error('Agregue al menos un producto');
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO traslados (fecha, origen_id, destino_id, nota, usuario_id) VALUES (?, ?, ?, ?, ?)', [
        ahora(),
        origen.id,
        destino.id,
        String(nota),
        usuario_id,
      ]);
      const id = this.ultimoId();
      for (const it of items) {
        const cantidad = numero(it.cantidad, 'Cantidad');
        if (cantidad <= 0) throw new Error('La cantidad a trasladar debe ser mayor que cero');
        const p = this.productoPorId(it.producto_id);
        if (!p) throw new Error('Producto no encontrado');
        const hay = this.stockEnBodega(p.id, origen.id);
        if (hay < cantidad) throw new Error(`En ${origen.nombre} solo hay ${hay} de "${p.nombre}"`);
        const ref = `T-${id}`;
        this._mover(p.id, 'traslado', -cantidad, ref, `A ${destino.nombre}`, { bodegaId: origen.id, usuarioId: usuario_id });
        this._mover(p.id, 'traslado', cantidad, ref, `Desde ${origen.nombre}`, { bodegaId: destino.id, usuarioId: usuario_id });
      }
      return { id, items: items.length };
    });
  }

  // Merma: producto vencido, dañado, perdido o de consumo interno. Descuenta stock.
  registrarMerma({ producto_id, cantidad, motivo, nota = '', bodega_id = null, usuario_id = null }) {
    const c = numero(cantidad, 'Cantidad');
    if (c <= 0) throw new Error('La cantidad debe ser mayor que cero');
    if (!MOTIVOS_MERMA.includes(motivo)) throw new Error('Motivo de merma no válido');
    return this.transaccion(() => {
      if (!this.productoPorId(producto_id)) throw new Error('Producto no encontrado');
      this._mover(producto_id, 'merma', -c, motivo, nota, { bodegaId: bodega_id, usuarioId: usuario_id });
      return this.productoPorId(producto_id);
    });
  }

  // ---------- toma de inventario ----------
  // Guarda el stock teórico de cada producto al empezar. Al cerrar, el stock de la bodega queda en lo contado.
  iniciarToma({ bodega_id, categoria = '', nota = '', usuario_id = null }) {
    const bodega = this._bodega(bodega_id);
    if (this.uno("SELECT id FROM tomas WHERE bodega_id = ? AND estado = 'abierta'", [bodega.id])) {
      throw new Error(`Ya hay una toma de inventario abierta en ${bodega.nombre}`);
    }
    const cat = String(categoria || '');
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO tomas (inicio, bodega_id, categoria, usuario_id, nota) VALUES (?, ?, ?, ?, ?)', [
        ahora(),
        bodega.id,
        cat,
        usuario_id,
        String(nota),
      ]);
      const id = this.ultimoId();
      this.ejecutar(
        `INSERT INTO toma_items (toma_id, producto_id, teorico)
         SELECT ?, p.id, COALESCE(s.cantidad, 0) FROM productos p
         LEFT JOIN stock_bodega s ON s.producto_id = p.id AND s.bodega_id = ?
         WHERE p.activo = 1 ${cat ? 'AND p.categoria = ?' : ''}`,
        cat ? [id, bodega.id, cat] : [id, bodega.id]
      );
      return this.obtenerToma(id);
    });
  }

  tomasRecientes(limite = 20) {
    return this.todos(
      `SELECT t.*, b.nombre AS bodega,
              (SELECT COUNT(*) FROM toma_items i WHERE i.toma_id = t.id) AS total_items,
              (SELECT COUNT(*) FROM toma_items i WHERE i.toma_id = t.id AND i.contado IS NOT NULL) AS contados
       FROM tomas t JOIN bodegas b ON b.id = t.bodega_id ORDER BY t.id DESC LIMIT ?`,
      [limite]
    );
  }

  obtenerToma(id) {
    const toma = this.uno('SELECT t.*, b.nombre AS bodega FROM tomas t JOIN bodegas b ON b.id = t.bodega_id WHERE t.id = ?', [id]);
    if (!toma) throw new Error('Toma de inventario no encontrada');
    toma.items = this.todos(
      `SELECT i.*, p.codigo, p.nombre, p.variante, p.unidad, p.costo, p.categoria
       FROM toma_items i JOIN productos p ON p.id = i.producto_id
       WHERE i.toma_id = ? ORDER BY p.categoria, p.nombre, p.variante`,
      [id]
    );
    return toma;
  }

  // contado = null borra el conteo de ese producto.
  registrarConteo(tomaId, productoId, contado) {
    const toma = this.uno('SELECT * FROM tomas WHERE id = ?', [tomaId]);
    if (!toma || toma.estado !== 'abierta') throw new Error('La toma de inventario no está abierta');
    const valor = contado === null || contado === '' ? null : numero(contado, 'Cantidad contada');
    if (valor !== null && valor < 0) throw new Error('La cantidad contada no puede ser negativa');
    return this.transaccion(() => {
      const existe = this.uno('SELECT 1 AS x FROM toma_items WHERE toma_id = ? AND producto_id = ?', [tomaId, productoId]);
      if (existe) {
        this.ejecutar('UPDATE toma_items SET contado = ? WHERE toma_id = ? AND producto_id = ?', [valor, tomaId, productoId]);
      } else {
        // Producto que no estaba en la lista (por ejemplo, de otra categoría o recién creado).
        const p = this.productoPorId(productoId);
        if (!p) throw new Error('Producto no encontrado');
        this.ejecutar('INSERT INTO toma_items (toma_id, producto_id, teorico, contado) VALUES (?, ?, ?, ?)', [
          tomaId,
          productoId,
          this.stockEnBodega(productoId, toma.bodega_id),
          valor,
        ]);
      }
      return { ok: true };
    });
  }

  // Cierra la toma: cada producto contado queda con esa cantidad. Los no contados no cambian.
  cerrarToma(id, { usuario_id = null } = {}) {
    const toma = this.uno('SELECT * FROM tomas WHERE id = ?', [id]);
    if (!toma || toma.estado !== 'abierta') throw new Error('La toma de inventario no está abierta');
    this.transaccion(() => {
      for (const it of this.todos('SELECT * FROM toma_items WHERE toma_id = ? AND contado IS NOT NULL', [id])) {
        const ajuste = this._ajustarA(it.producto_id, it.contado, toma.bodega_id, 'Toma de inventario', `I-${id}`, usuario_id);
        this.ejecutar('UPDATE toma_items SET ajuste = ? WHERE toma_id = ? AND producto_id = ?', [ajuste, id, it.producto_id]);
      }
      this.ejecutar("UPDATE tomas SET estado = 'cerrada', cierre = ? WHERE id = ?", [ahora(), id]);
    });
    return this.obtenerToma(id);
  }

  cancelarToma(id) {
    const toma = this.uno('SELECT * FROM tomas WHERE id = ?', [id]);
    if (!toma || toma.estado !== 'abierta') throw new Error('La toma de inventario no está abierta');
    this.transaccion(() => this.ejecutar("UPDATE tomas SET estado = 'cancelada', cierre = ? WHERE id = ?", [ahora(), id]));
    return { ok: true };
  }

  // ---------- alertas y reposición ----------
  alertas() {
    const dias = Math.max(0, Number(this.obtenerConfig().dias_aviso_vencimiento) || 0);
    const hoy = ahora().slice(0, 10);
    const limite = new Date(`${hoy}T12:00:00`);
    limite.setDate(limite.getDate() + dias);
    const hasta = limite.toISOString().slice(0, 10);
    const porVencer = this.todos(
      `SELECT * FROM productos WHERE activo = 1 AND vence IS NOT NULL AND vence <> '' AND vence <= ? AND stock > 0
       ORDER BY vence`,
      [hasta]
    ).map((p) => ({ ...p, vencido: p.vence < hoy }));
    const stockBajo = this.reporteStockBajo();
    return { stockBajo, porVencer, total: stockBajo.length + porVencer.length, dias };
  }

  // Lo que conviene pedir: hasta el stock máximo o, si no hay máximo, hasta el doble del mínimo.
  sugeridoCompra() {
    return this.todos(
      `SELECT * FROM productos WHERE activo = 1 AND stock_minimo > 0 AND stock <= stock_minimo
       ORDER BY categoria, nombre, variante`
    ).map((p) => {
      const meta = p.stock_maximo > p.stock_minimo ? p.stock_maximo : p.stock_minimo * 2;
      const pedir = Math.max(0, Math.ceil((meta - Math.max(p.stock, 0)) * 1000) / 1000);
      return { ...p, meta, pedir, costo_estimado: Math.round(pedir * p.costo) };
    });
  }

  movimientosProducto(productoId, limite = 500) {
    return this.todos(
      `SELECT m.*, b.nombre AS bodega, u.nombre AS usuario FROM movimientos m
       LEFT JOIN bodegas b ON b.id = m.bodega_id LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.producto_id = ? ORDER BY m.id DESC LIMIT ?`,
      [productoId, limite]
    );
  }

  // Carga productos desde texto CSV (separado por ; o ,). Columnas: codigo, nombre, precio, stock, costo, categoria
  importarProductosCSV(texto) {
    const filas = leerCSV(String(texto).replace(/^\uFEFF/, ''));
    if (filas.length === 0) throw new Error('El archivo está vacío');
    let cabecera = filas[0].map((c) => c.trim().toLowerCase());
    let inicio = 1;
    if (!cabecera.includes('nombre')) {
      cabecera = ['codigo', 'nombre', 'precio', 'stock', 'costo', 'categoria'];
      inicio = 0;
    }
    const col = (nombre) => cabecera.indexOf(nombre);
    const resultado = { creados: 0, actualizados: 0, errores: [] };

    for (let i = inicio; i < filas.length; i++) {
      const c = filas[i];
      const linea = c.linea;
      const valor = (n) => (col(n) >= 0 && c[col(n)] !== undefined ? c[col(n)].trim() : undefined);
      const vacio = (n) => valor(n) === undefined || valor(n) === '';
      try {
        const codigo = valor('codigo') || '';
        const nombre = valor('nombre') || '';
        // Sin código, el producto se reconoce por su nombre (sin distinguir mayúsculas),
        // para que reimportar la misma planilla no lo duplique.
        const existente = codigo
          ? this.uno('SELECT * FROM productos WHERE codigo = ?', [codigo])
          : nombre
            ? this.uno(
              "SELECT * FROM productos WHERE (codigo IS NULL OR codigo = '') AND LOWER(TRIM(nombre)) = LOWER(?) ORDER BY id LIMIT 1",
              [nombre]
            )
            : null;
        const numeroCelda = (n, anterior) => (vacio(n) && existente ? anterior : numeroCSV(valor(n)));
        const datos = {
          id: existente ? existente.id : undefined,
          codigo,
          nombre,
          precio: Math.round(numeroCelda('precio', existente && existente.precio)),
          costo: Math.round(numeroCelda('costo', existente && existente.costo)),
          categoria: valor('categoria') || (existente ? existente.categoria : ''),
          stock_minimo: existente ? existente.stock_minimo : 0,
          stock: vacio('stock') ? 0 : numeroCSV(valor('stock')),
        };
        this.guardarProducto(datos);
        if (existente) {
          if (!vacio('stock')) {
            this.ajustarStock({ producto_id: existente.id, stock_contado: datos.stock, nota: 'Importación CSV' });
          }
          resultado.actualizados++;
        } else {
          resultado.creados++;
        }
      } catch (e) {
        resultado.errores.push(`Línea ${linea}: ${e.message}`);
      }
    }
    return resultado;
  }

  // ---------- caja ----------
  cajaAbierta() {
    return this.uno('SELECT * FROM cajas WHERE cierre IS NULL ORDER BY id DESC LIMIT 1');
  }

  abrirCaja(montoInicial, usuarioId = null) {
    const monto = entero(montoInicial || 0, 'Monto inicial');
    if (monto < 0) throw new Error('El monto inicial no puede ser negativo');
    if (this.cajaAbierta()) throw new Error('Ya hay una caja abierta');
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO cajas (apertura, monto_inicial, usuario_apertura) VALUES (?, ?, ?)', [
        ahora(),
        monto,
        usuarioId,
      ]);
      return this.uno('SELECT * FROM cajas WHERE id = ?', [this.ultimoId()]);
    });
  }

  resumenCaja(cajaId) {
    const caja = this.uno('SELECT * FROM cajas WHERE id = ?', [cajaId]);
    if (!caja) throw new Error('Caja no encontrada');
    const porMedio = {};
    for (const m of MEDIOS_PAGO) porMedio[m] = { cantidad: 0, total: 0 };
    for (const f of this.todos(
      `SELECT medio_pago, COUNT(*) AS cantidad, SUM(total) AS total
       FROM ventas WHERE caja_id = ? AND anulada = 0 GROUP BY medio_pago`,
      [cajaId]
    )) {
      porMedio[f.medio_pago] = { cantidad: f.cantidad, total: f.total };
    }
    const tot = this.uno(
      'SELECT COUNT(*) AS ventas, COALESCE(SUM(total),0) AS total FROM ventas WHERE caja_id = ? AND anulada = 0',
      [cajaId]
    );
    const anuladas = this.uno(
      'SELECT COUNT(*) AS cantidad, COALESCE(SUM(total),0) AS total FROM ventas WHERE caja_id = ? AND anulada = 1',
      [cajaId]
    );
    const efectivoEsperado = caja.monto_inicial + porMedio.efectivo.total;
    caja.nombre_apertura = this._nombreUsuario(caja.usuario_apertura);
    caja.nombre_cierre = this._nombreUsuario(caja.usuario_cierre);
    return {
      caja,
      porMedio,
      productos: this._productosVendidos('v.caja_id = ?', [cajaId]),
      porCajero: this.todos(
        `SELECT COALESCE(u.nombre, '(sin usuario)') AS nombre, COUNT(*) AS cantidad, SUM(v.total) AS total
         FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.caja_id = ? AND v.anulada = 0 GROUP BY v.usuario_id ORDER BY total DESC`,
        [cajaId]
      ),
      cantidadVentas: tot.ventas,
      totalVentas: tot.total,
      anuladas,
      efectivoEsperado,
      diferencia: caja.efectivo_contado === null ? null : caja.efectivo_contado - efectivoEsperado,
    };
  }

  cerrarCaja({ efectivo_contado, notas = '', usuario_id = null }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('No hay una caja abierta');
    const contado = entero(efectivo_contado, 'Efectivo contado');
    if (contado < 0) throw new Error('El efectivo contado no puede ser negativo');
    this.transaccion(() => {
      this.ejecutar('UPDATE cajas SET cierre = ?, efectivo_contado = ?, notas = ?, usuario_cierre = ? WHERE id = ?', [
        ahora(),
        contado,
        String(notas),
        usuario_id,
        caja.id,
      ]);
    });
    return this.resumenCaja(caja.id);
  }

  cajasRecientes(limite = 30) {
    return this.todos('SELECT * FROM cajas ORDER BY id DESC LIMIT ?', [limite]).map((c) => {
      const r = this.resumenCaja(c.id);
      return { ...c, totalVentas: r.totalVentas, cantidadVentas: r.cantidadVentas, diferencia: r.diferencia };
    });
  }

  // ---------- ventas ----------
  registrarVenta({ items, medio_pago, pago_con = 0, usuario_id = null }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('Debe abrir la caja antes de vender');
    if (!MEDIOS_PAGO.includes(medio_pago)) throw new Error('Medio de pago no válido');
    if (!Array.isArray(items) || items.length === 0) throw new Error('La venta no tiene productos');

    const bodega = this.bodegaVenta();
    const lineas = items.map((it) => {
      const p = this.productoPorId(it.producto_id);
      if (!p) throw new Error('Producto no encontrado');
      const cantidad = numero(it.cantidad, 'Cantidad');
      if (cantidad <= 0) throw new Error(`Cantidad no válida para ${p.nombre}`);
      // El precio se toma de la base, no de la pantalla, salvo que se haya cambiado a mano.
      const precio = it.precio === undefined ? p.precio : entero(it.precio, 'Precio');
      if (precio < 0) throw new Error('El precio no puede ser negativo');
      return { p, cantidad, precio, subtotal: Math.round(cantidad * precio) };
    });
    const total = lineas.reduce((s, l) => s + l.subtotal, 0);
    let pagoCon = entero(pago_con || 0, 'Pagó con');
    let vuelto = 0;
    if (medio_pago === 'efectivo') {
      if (pagoCon === 0) pagoCon = total;
      if (pagoCon < total) throw new Error('El monto recibido es menor que el total');
      vuelto = pagoCon - total;
    } else {
      pagoCon = total;
    }

    const ventaId = this.transaccion(() => {
      this.ejecutar(
        `INSERT INTO ventas (fecha, caja_id, total, medio_pago, pago_con, vuelto, usuario_id, bodega_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [ahora(), caja.id, total, medio_pago, pagoCon, vuelto, usuario_id, bodega.id]
      );
      const id = this.ultimoId();
      for (const l of lineas) {
        this.ejecutar(
          `INSERT INTO venta_items (venta_id, producto_id, codigo, nombre, cantidad, precio, subtotal)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, l.p.id, l.p.codigo, nombreCompleto(l.p), l.cantidad, l.precio, l.subtotal]
        );
        this._mover(l.p.id, 'venta', -l.cantidad, `V-${id}`, '', { bodegaId: bodega.id, usuarioId: usuario_id });
      }
      return id;
    });
    return this.obtenerVenta(ventaId);
  }

  obtenerVenta(id) {
    const venta = this.uno('SELECT * FROM ventas WHERE id = ?', [id]);
    if (!venta) throw new Error('Venta no encontrada');
    venta.items = this.todos('SELECT * FROM venta_items WHERE venta_id = ? ORDER BY id', [id]);
    venta.cajero = this._nombreUsuario(venta.usuario_id);
    venta.nombre_anulo = this._nombreUsuario(venta.anulada_por);
    return venta;
  }

  anularVenta(id, motivo = '', usuarioId = null) {
    const venta = this.obtenerVenta(id);
    if (venta.anulada) throw new Error('La venta ya está anulada');
    const caja = this.uno('SELECT * FROM cajas WHERE id = ?', [venta.caja_id]);
    if (caja.cierre) throw new Error('No se puede anular: la caja de esa venta ya está cerrada');
    this.transaccion(() => {
      this.ejecutar('UPDATE ventas SET anulada = 1, motivo_anulacion = ?, anulada_por = ? WHERE id = ?', [
        String(motivo),
        usuarioId,
        id,
      ]);
      for (const it of venta.items) {
        if (it.producto_id) {
          // Vuelve a la bodega de donde salió (las ventas antiguas, a la bodega de venta).
          const b = venta.bodega_id && this.uno('SELECT id FROM bodegas WHERE id = ? AND activo = 1', [venta.bodega_id]);
          this._mover(it.producto_id, 'anulacion', it.cantidad, `V-${id}`, motivo, {
            bodegaId: b ? b.id : null,
            usuarioId,
          });
        }
      }
    });
    return this.obtenerVenta(id);
  }

  ventasDeCaja(cajaId) {
    return this.todos(
      `SELECT v.*, u.nombre AS cajero FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.caja_id = ? ORDER BY v.id DESC`,
      [cajaId]
    );
  }

  // Lo vendido en un día ("AAAA-MM-DD"): cada venta, totales por medio de pago y productos.
  ventasDelDia(dia) {
    const [a, b] = this._rango(dia, dia);
    const ventas = this.todos(
      `SELECT v.*, u.nombre AS cajero,
              (SELECT SUM(cantidad) FROM venta_items i WHERE i.venta_id = v.id) AS unidades
       FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.fecha BETWEEN ? AND ? ORDER BY v.id DESC`,
      [a, b]
    );
    const validas = ventas.filter((v) => !v.anulada);
    const porMedio = {};
    for (const m of MEDIOS_PAGO) porMedio[m] = { cantidad: 0, total: 0 };
    for (const v of validas) {
      porMedio[v.medio_pago].cantidad++;
      porMedio[v.medio_pago].total += v.total;
    }
    const anuladas = ventas.filter((v) => v.anulada);
    return {
      dia,
      ventas,
      porMedio,
      cantidadVentas: validas.length,
      totalVentas: validas.reduce((s, v) => s + v.total, 0),
      anuladas: { cantidad: anuladas.length, total: anuladas.reduce((s, v) => s + v.total, 0) },
      productos: this._productosVendidos('v.fecha BETWEEN ? AND ?', [a, b]),
    };
  }

  _productosVendidos(filtro, params) {
    return this.todos(
      `SELECT i.producto_id, i.nombre, SUM(i.cantidad) AS cantidad, SUM(i.subtotal) AS total
       FROM venta_items i JOIN ventas v ON v.id = i.venta_id
       WHERE v.anulada = 0 AND ${filtro}
       GROUP BY i.producto_id, i.nombre ORDER BY cantidad DESC, i.nombre`,
      params
    );
  }

  // Productos activos para los botones de la pantalla de venta, ordenados por categoría.
  productosParaVenta() {
    return this.todos(
      `SELECT p.id, p.codigo, p.nombre, p.variante, p.unidad, p.categoria, p.precio, p.stock_minimo,
              COALESCE(s.cantidad, 0) AS stock
       FROM productos p LEFT JOIN stock_bodega s ON s.producto_id = p.id AND s.bodega_id = ?
       WHERE p.activo = 1 ORDER BY p.categoria = '', p.categoria, p.nombre, p.variante`,
      [this.bodegaVenta().id]
    );
  }

  // ---------- usuarios ----------
  _nombreUsuario(id) {
    if (!id) return '';
    const u = this.uno('SELECT nombre FROM usuarios WHERE id = ?', [id]);
    return u ? u.nombre : '';
  }

  hayUsuarios() {
    return !!this.uno('SELECT id FROM usuarios LIMIT 1');
  }

  // Lista para la pantalla de ingreso: sin datos del PIN.
  listarUsuarios({ incluirInactivos = false } = {}) {
    return this.todos(
      `SELECT id, nombre, rol, activo, creado FROM usuarios ${incluirInactivos ? '' : 'WHERE activo = 1'}
       ORDER BY rol = 'cajero', nombre`
    );
  }

  _adminsActivos(excepto = null) {
    return this.uno("SELECT COUNT(*) AS n FROM usuarios WHERE rol = 'admin' AND activo = 1 AND id <> ?", [
      excepto || 0,
    ]).n;
  }

  // Crea o modifica un usuario. El PIN solo cambia si se envía uno.
  guardarUsuario({ id, nombre, rol, pin, activo }) {
    const n = String(nombre || '').trim();
    if (!n) throw new Error('El usuario necesita un nombre');
    if (!ROLES.includes(rol)) throw new Error('Rol no válido');
    const act = activo === undefined ? 1 : activo ? 1 : 0;
    const uid = id ? Number(id) : null;
    const otro = this.uno('SELECT id FROM usuarios WHERE nombre = ? COLLATE NOCASE', [n]);
    if (otro && otro.id !== uid) throw new Error(`Ya existe un usuario llamado "${n}"`);
    if (uid) {
      const actual = this.uno('SELECT * FROM usuarios WHERE id = ?', [uid]);
      if (!actual) throw new Error('Usuario no encontrado');
      const dejaDeSerAdmin = actual.rol === 'admin' && actual.activo && (rol !== 'admin' || !act);
      if (dejaDeSerAdmin && this._adminsActivos(uid) === 0) {
        throw new Error('Debe quedar al menos un administrador activo');
      }
    } else if (pin === undefined || pin === null || pin === '') {
      throw new Error('El usuario nuevo necesita un PIN');
    }
    const nuevoPin = pin === undefined || pin === null || pin === '' ? null : validarPin(pin);
    return this.transaccion(() => {
      let idFinal = uid;
      if (uid) {
        this.ejecutar('UPDATE usuarios SET nombre = ?, rol = ?, activo = ? WHERE id = ?', [n, rol, act, uid]);
      } else {
        this.ejecutar(
          "INSERT INTO usuarios (nombre, rol, pin_hash, pin_sal, activo, creado) VALUES (?, ?, '', '', ?, ?)",
          [n, rol, act, ahora()]
        );
        idFinal = this.ultimoId();
      }
      if (nuevoPin) {
        const sal = crypto.randomBytes(16).toString('hex');
        this.ejecutar('UPDATE usuarios SET pin_hash = ?, pin_sal = ? WHERE id = ?', [hashPin(nuevoPin, sal), sal, idFinal]);
      }
      return this.uno('SELECT id, nombre, rol, activo, creado FROM usuarios WHERE id = ?', [idFinal]);
    });
  }

  // Primer uso: crea el administrador. Solo funciona si todavía no hay usuarios.
  crearPrimerAdmin({ nombre, pin }) {
    if (this.hayUsuarios()) throw new Error('Ya existen usuarios');
    return this.guardarUsuario({ nombre, rol: 'admin', pin });
  }

  _pinCorrecto(u, pin) {
    if (!u || !u.pin_sal) return false;
    const a = Buffer.from(hashPin(String(pin ?? '').trim(), u.pin_sal), 'hex');
    const b = Buffer.from(u.pin_hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  // Devuelve el usuario si el PIN es correcto; si no, lanza un error.
  verificarPin(usuarioId, pin) {
    const u = this.uno('SELECT * FROM usuarios WHERE id = ? AND activo = 1', [usuarioId]);
    if (!this._pinCorrecto(u, pin)) throw new Error('PIN incorrecto');
    return { id: u.id, nombre: u.nombre, rol: u.rol };
  }

  // Busca un administrador activo con ese PIN (para autorizar desde la caja).
  administradorConPin(pin) {
    for (const u of this.todos("SELECT * FROM usuarios WHERE rol = 'admin' AND activo = 1")) {
      if (this._pinCorrecto(u, pin)) return { id: u.id, nombre: u.nombre, rol: u.rol };
    }
    return null;
  }

  // ---------- reportes ----------
  // desde / hasta: "AAAA-MM-DD" (ambos incluidos)
  _rango(desde, hasta) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
      throw new Error('Fechas no válidas');
    }
    return [`${desde}T00:00:00`, `${hasta}T23:59:59`];
  }

  reporteVentasPorDia(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT substr(fecha, 1, 10) AS dia,
              COUNT(*) AS ventas,
              SUM(total) AS total,
              SUM(CASE WHEN medio_pago='efectivo' THEN total ELSE 0 END) AS efectivo,
              SUM(CASE WHEN medio_pago='debito' THEN total ELSE 0 END) AS debito,
              SUM(CASE WHEN medio_pago='credito' THEN total ELSE 0 END) AS credito,
              SUM(CASE WHEN medio_pago='transferencia' THEN total ELSE 0 END) AS transferencia
       FROM ventas WHERE anulada = 0 AND fecha BETWEEN ? AND ?
       GROUP BY dia ORDER BY dia`,
      [a, b]
    );
  }

  reporteVentasPorProducto(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT i.producto_id, i.codigo, i.nombre,
              SUM(i.cantidad) AS cantidad,
              SUM(i.subtotal) AS total,
              SUM(i.subtotal) - SUM(i.cantidad * COALESCE(p.costo, 0)) AS ganancia_estimada
       FROM venta_items i
       JOIN ventas v ON v.id = i.venta_id
       LEFT JOIN productos p ON p.id = i.producto_id
       WHERE v.anulada = 0 AND v.fecha BETWEEN ? AND ?
       GROUP BY i.producto_id, i.nombre
       ORDER BY total DESC`,
      [a, b]
    );
  }

  reporteStockBajo() {
    return this.todos(
      `SELECT * FROM productos WHERE activo = 1 AND (stock <= stock_minimo OR stock < 0)
       ORDER BY (stock < 0) DESC, stock - stock_minimo`
    );
  }

  reporteInventario() {
    const filas = this.todos('SELECT * FROM productos WHERE activo = 1 ORDER BY categoria, nombre');
    const valorCosto = filas.reduce((s, p) => s + Math.max(p.stock, 0) * p.costo, 0);
    const valorVenta = filas.reduce((s, p) => s + Math.max(p.stock, 0) * p.precio, 0);
    return { filas, valorCosto: Math.round(valorCosto), valorVenta: Math.round(valorVenta) };
  }

  categorias() {
    return this.todos(
      "SELECT DISTINCT categoria FROM productos WHERE categoria <> '' ORDER BY categoria"
    ).map((f) => f.categoria);
  }
}

module.exports = { BaseDatos, MEDIOS_PAGO, ROLES, NOMBRE_ROL, UNIDADES, MOTIVOS_MERMA, ahora };
