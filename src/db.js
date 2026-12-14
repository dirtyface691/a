'use strict';
// Núcleo de CajaLuz: base de datos SQLite (node:sqlite, incluido en Electron) y reglas del negocio.
// No depende de Electron, así se puede probar con `npm test`.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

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
CREATE TABLE IF NOT EXISTS venta_pagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  medio TEXT NOT NULL,
  monto INTEGER NOT NULL,
  referencia TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pagos_venta ON venta_pagos(venta_id);
CREATE TABLE IF NOT EXISTS caja_movimientos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  caja_id INTEGER NOT NULL REFERENCES cajas(id),
  fecha TEXT NOT NULL,
  tipo TEXT NOT NULL,
  monto INTEGER NOT NULL,
  motivo TEXT NOT NULL,
  usuario_id INTEGER
);
CREATE TABLE IF NOT EXISTS promociones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  tipo TEXT NOT NULL,
  producto_id INTEGER REFERENCES productos(id),
  categoria TEXT DEFAULT '',
  porcentaje REAL DEFAULT 0,
  lleva INTEGER DEFAULT 0,
  paga INTEGER DEFAULT 0,
  desde_cantidad REAL DEFAULT 0,
  precio_especial INTEGER DEFAULT 0,
  inicio TEXT,
  fin TEXT,
  activo INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS devoluciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  venta_id INTEGER NOT NULL REFERENCES ventas(id),
  caja_id INTEGER NOT NULL REFERENCES cajas(id),
  usuario_id INTEGER,
  autoriza_id INTEGER,
  total INTEGER NOT NULL,
  medio TEXT NOT NULL,
  motivo TEXT DEFAULT '',
  vale_codigo TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS devolucion_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  devolucion_id INTEGER NOT NULL REFERENCES devoluciones(id),
  venta_item_id INTEGER NOT NULL REFERENCES venta_items(id),
  producto_id INTEGER,
  nombre TEXT NOT NULL,
  cantidad REAL NOT NULL,
  monto INTEGER NOT NULL,
  reingresa INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS vales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE,
  monto INTEGER NOT NULL,
  saldo INTEGER NOT NULL,
  creado TEXT NOT NULL,
  devolucion_id INTEGER,
  cliente_id INTEGER
);
CREATE TABLE IF NOT EXISTS clientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  rut TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  email TEXT DEFAULT '',
  direccion TEXT DEFAULT '',
  notas TEXT DEFAULT '',
  limite_credito INTEGER NOT NULL DEFAULT 0,
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS abonos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cliente_id INTEGER NOT NULL REFERENCES clientes(id),
  fecha TEXT NOT NULL,
  monto INTEGER NOT NULL,
  medio TEXT NOT NULL,
  caja_id INTEGER,
  usuario_id INTEGER,
  nota TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS proveedores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  rut TEXT DEFAULT '',
  contacto TEXT DEFAULT '',
  telefono TEXT DEFAULT '',
  email TEXT DEFAULT '',
  direccion TEXT DEFAULT '',
  notas TEXT DEFAULT '',
  activo INTEGER NOT NULL DEFAULT 1,
  creado TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proveedor_precios (
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  costo INTEGER NOT NULL,
  fecha TEXT NOT NULL,
  PRIMARY KEY (proveedor_id, producto_id)
);
CREATE TABLE IF NOT EXISTS ordenes_compra (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  proveedor_id INTEGER NOT NULL REFERENCES proveedores(id),
  fecha TEXT NOT NULL,
  estado TEXT NOT NULL,
  bodega_id INTEGER NOT NULL REFERENCES bodegas(id),
  nota TEXT DEFAULT '',
  usuario_id INTEGER
);
CREATE TABLE IF NOT EXISTS oc_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  oc_id INTEGER NOT NULL REFERENCES ordenes_compra(id),
  producto_id INTEGER NOT NULL REFERENCES productos(id),
  nombre TEXT NOT NULL,
  cantidad REAL NOT NULL,
  costo INTEGER NOT NULL,
  recibido REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS recepciones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  oc_id INTEGER NOT NULL REFERENCES ordenes_compra(id),
  fecha TEXT NOT NULL,
  referencia TEXT DEFAULT '',
  usuario_id INTEGER
);
CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fecha TEXT NOT NULL,
  usuario_id INTEGER,
  accion TEXT NOT NULL,
  detalle TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_auditoria_fecha ON auditoria(fecha);
-- Estado interno (intentos de PIN, último respaldo externo). No es configuración editable.
CREATE TABLE IF NOT EXISTS estado (
  clave TEXT PRIMARY KEY,
  valor TEXT
);
CREATE INDEX IF NOT EXISTS idx_devitems_ventaitem ON devolucion_items(venta_item_id);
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
  ['ventas', 'subtotal', 'INTEGER'],
  ['ventas', 'descuento', 'INTEGER NOT NULL DEFAULT 0'],
  ['ventas', 'cliente_id', 'INTEGER'],
  ['ventas', 'autoriza_descuento', 'INTEGER'],
  ['venta_items', 'descuento', 'INTEGER NOT NULL DEFAULT 0'],
  ['venta_items', 'promocion', "TEXT NOT NULL DEFAULT ''"],
  ['venta_items', 'costo', 'INTEGER'],
  ['movimientos', 'costo', 'INTEGER'],
  ['productos', 'proveedor_id', 'INTEGER'],
];

const UNIDADES = ['un', 'kg', 'lt', 'mt'];
const MOTIVOS_MERMA = ['vencido', 'dañado', 'robo o pérdida', 'consumo interno', 'otro'];

const ROLES = ['admin', 'cajero', 'bodeguero'];
const NOMBRE_ROL = { admin: 'Administrador', cajero: 'Cajero', bodeguero: 'Bodeguero' };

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
  descuento_max_cajero: '10',
  respaldo_cada_minutos: '30',
  carpeta_respaldo_extra: '',
  // 1 = se puede vender aunque el sistema diga que no hay stock (el conteo puede estar atrasado).
  permitir_stock_negativo: '1',
  // promedio = costo promedio ponderado (lo habitual en Chile). ultimo = costo de la última compra.
  metodo_costo: 'promedio',
  // Los precios incluyen IVA; los reportes muestran el neto y el IVA con esta tasa.
  tasa_iva: '19',
  // Resumen diario al cerrar la caja.
  enviar_resumen_correo: '0',
  correo_destino: '',
  smtp_servidor: '',
  smtp_puerto: '465',
  smtp_usuario: '',
  smtp_clave_cifrada: '',
  whatsapp_resumen: '',
  abrir_whatsapp_al_cerrar: '0',
};

// "vale": vale de cambio por una devolución. "cuenta": fiado a la cuenta corriente del cliente.
const MEDIOS_PAGO = ['efectivo', 'debito', 'credito', 'transferencia', 'vale', 'cuenta'];
const MEDIOS_DEVOLUCION = ['efectivo', 'debito', 'credito', 'transferencia', 'vale', 'cuenta'];
// porcentaje: X % de descuento. nxm: lleva N paga M. mayorista: desde X unidades, precio especial.
const TIPOS_PROMO = ['porcentaje', 'nxm', 'mayorista'];

function ahora() {
  // Hora local en formato ISO sin zona: "2026-12-14T15:04:05"
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// Topes de sentido común: un precio o costo mayor es casi seguro un error de tipeo o un código escaneado donde no iba.
const MONTO_MAXIMO = 100000000; // $100 millones
const CANTIDAD_MAXIMA = 100000;
const VUELTO_MAXIMO = 200000;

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

// Error de datos dañados: el programa ofrece recuperar el último respaldo.
class DatosDanados extends Error {
  constructor(mensaje) {
    super(mensaje);
    this.code = 'DANADA';
  }
}

// Espera sin ocupar el procesador (para reintentar cuando Windows o el antivirus bloquean un archivo).
function pausa(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Reemplaza un archivo por otro. En Windows el antivirus o OneDrive pueden tenerlo tomado
// un instante: se reintenta varias veces antes de rendirse.
function reemplazar(origen, destino) {
  let ultimo;
  for (let i = 0; i < 8; i++) {
    try {
      fs.renameSync(origen, destino);
      return;
    } catch (e) {
      ultimo = e;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      pausa(60 * (i + 1));
    }
  }
  throw ultimo;
}

// SQLite que viene incluido en Electron (node:sqlite). Escribe en el disco solo lo que cambia
// en cada operación, en vez de reescribir el archivo completo como hacía sql.js.
function motorSQL() {
  // eslint-disable-next-line global-require
  return require('node:sqlite').DatabaseSync;
}

// node:sqlite no acepta undefined ni true/false como parámetros (sql.js sí): se convierten.
function parametro(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

// Abre un archivo SQLite y revisa que no esté dañado. Lanza DatosDanados si no sirve.
function abrirArchivo(archivo, { soloLectura = false } = {}) {
  const DatabaseSync = motorSQL();
  let db;
  try {
    db = new DatabaseSync(archivo, soloLectura ? { readOnly: true } : {});
    const filas = db.prepare('PRAGMA quick_check').all();
    const estado = filas.length ? filas.map((f) => Object.values(f)[0]).join('; ') : 'sin respuesta';
    if (estado !== 'ok') throw new Error(estado);
    return db;
  } catch (e) {
    try {
      if (db) db.close();
    } catch {
      /* ya estaba cerrada */
    }
    throw new DatosDanados(`El archivo de datos ${path.basename(archivo)} está dañado (${e.message})`);
  }
}

// Los respaldos se guardan comprimidos (.db.gz): ocupan cerca de un tercio.
const esComprimido = (archivo) => /\.gz$/i.test(archivo);

// Deja en "destino" una copia normal (.db) de un respaldo, comprimido o no.
function descomprimirRespaldo(origen, destino) {
  const datos = fs.readFileSync(origen);
  fs.writeFileSync(destino, esComprimido(origen) ? zlib.gunzipSync(datos) : datos);
  return destino;
}

// ---------- bloqueo: un solo computador a la vez con el mismo archivo ----------
// Si la carpeta de datos está en una red compartida u OneDrive, dos cajas podrían abrir el mismo
// archivo y pisarse los datos. El bloqueo lo impide. Se renueva cada minuto; si no se renovó en
// 5 minutos (el programa se cortó), se considera abandonado.
const BLOQUEO_VENCE_MS = 5 * 60 * 1000;

function procesoVivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function tomarBloqueo(archivo, { equipo = require('os').hostname(), pid = process.pid, ahoraMs = Date.now() } = {}) {
  const lock = archivo + '.lock';
  if (fs.existsSync(lock)) {
    let otro = null;
    try {
      otro = JSON.parse(fs.readFileSync(lock, 'utf8'));
    } catch {
      otro = null;
    }
    const mismoProceso = otro && otro.equipo === equipo && otro.pid === pid;
    const abandonado =
      !otro ||
      ahoraMs - Number(otro.latido || 0) > BLOQUEO_VENCE_MS ||
      (otro.equipo === equipo && !procesoVivo(otro.pid));
    if (!mismoProceso && !abandonado) {
      const e = new Error(
        `Los datos de CajaLuz ya están abiertos en el computador "${otro.equipo}". ` +
          'Cierre CajaLuz allá antes de abrirlo aquí (si ese equipo se apagó de golpe, espere 5 minutos).'
      );
      e.code = 'BLOQUEADO';
      throw e;
    }
  }
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ equipo, pid, desde: new Date(ahoraMs).toISOString(), latido: ahoraMs }));
  return {
    renovar(ms = Date.now()) {
      try {
        fs.writeFileSync(lock, JSON.stringify({ equipo, pid, desde: new Date(ahoraMs).toISOString(), latido: ms }));
      } catch {
        /* se reintenta en el próximo latido */
      }
    },
    soltar() {
      try {
        const actual = JSON.parse(fs.readFileSync(lock, 'utf8'));
        if (actual.equipo === equipo && actual.pid === pid) fs.unlinkSync(lock);
      } catch {
        /* ya no estaba */
      }
    },
  };
}

class BaseDatos {
  static async abrir(archivo) {
    const tmp = archivo + '.tmp';
    // Si una versión anterior (sql.js) se cortó justo al guardar por primera vez, puede quedar solo el temporal.
    if (!fs.existsSync(archivo) && fs.existsSync(tmp)) {
      try {
        abrirArchivo(tmp, { soloLectura: true }).close();
        reemplazar(tmp, archivo);
      } catch {
        /* el temporal está incompleto: se ignora */
      }
    }
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    const existe = fs.existsSync(archivo) && fs.statSync(archivo).size > 0;
    const db = existe ? abrirArchivo(archivo) : new (motorSQL())(archivo);
    const bd = new BaseDatos(db, archivo);
    try {
      // Diario clásico (no WAL): el archivo .db queda siempre completo, así se puede copiar como respaldo
      // y funciona en carpetas de OneDrive o de red. FULL: cada venta queda en el disco antes de confirmarse.
      db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000;');
      bd._iniciar();
    } catch (e) {
      try {
        db.close();
      } catch {
        /* ya estaba cerrada */
      }
      throw new DatosDanados(`No se pudo preparar el archivo de datos (${e.message})`);
    }
    return bd;
  }

  // Revisa que un archivo sea un respaldo de CajaLuz antes de restaurarlo, sin modificarlo.
  // Acepta respaldos normales (.db) y comprimidos (.db.gz).
  static async revisarRespaldo(archivo) {
    let db;
    let temporal = null;
    try {
      let ruta = archivo;
      if (esComprimido(archivo)) {
        temporal = path.join(require('os').tmpdir(), `cajaluz-revisar-${process.pid}-${Date.now()}.db`);
        ruta = descomprimirRespaldo(archivo, temporal);
      }
      db = abrirArchivo(ruta, { soloLectura: true });
      const nombres = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((f) => f.name));
      if (!['productos', 'ventas', 'config'].every((t) => nombres.has(t))) throw new Error('falta información');
      const uno = (sql) => {
        const f = db.prepare(sql).get();
        return f ? Object.values(f)[0] : null;
      };
      return {
        productos: uno('SELECT COUNT(*) FROM productos'),
        ventas: uno('SELECT COUNT(*) FROM ventas'),
        ultimaVenta: uno('SELECT MAX(fecha) FROM ventas'),
      };
    } catch (e) {
      throw new Error('El archivo elegido no es un respaldo de CajaLuz o está dañado');
    } finally {
      if (db) db.close();
      if (temporal) fs.rmSync(temporal, { force: true });
    }
  }

  // Copia completa y comprimida de los datos, para los respaldos. Verifica que se pueda leer de vuelta.
  copiaComprimida(destino) {
    const datos = fs.readFileSync(this.archivo);
    const comprimido = zlib.gzipSync(datos, { level: 1 });
    const tmp = destino + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, comprimido);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Un pendrive lleno o desconectado deja copias cortadas: se revisa antes de darla por buena.
    if (zlib.gunzipSync(fs.readFileSync(tmp)).length !== datos.length) {
      fs.rmSync(tmp, { force: true });
      throw new Error(`La copia en ${destino} quedó incompleta`);
    }
    reemplazar(tmp, destino);
    return destino;
  }

  constructor(db, archivo) {
    this.db = db;
    this.archivo = archivo;
    // Usuario que está usando el programa: queda en la auditoría de lo que hace.
    this.usuarioActual = null;
    // Se mantienen por compatibilidad: con SQLite cada operación se escribe al confirmarse,
    // y si el disco falla la operación completa se deshace y se informa (no queda nada a medias).
    this.pendienteGuardar = false;
    this.errorGuardado = '';
    this._enTransaccion = false;
  }

  _iniciar() {
    this.ejecutar('PRAGMA foreign_keys = ON');
    this.db.exec(ESQUEMA);
    for (const [tabla, columna, tipo] of COLUMNAS_NUEVAS) {
      const existe = this.todos(`PRAGMA table_info(${tabla})`).some((c) => c.name === columna);
      if (!existe) this.ejecutar(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${tipo}`);
    }
    // Ventas anteriores a los pagos mixtos: un pago por el total con su medio.
    this.ejecutar(
      `INSERT INTO venta_pagos (venta_id, medio, monto)
       SELECT id, medio_pago, total FROM ventas WHERE id NOT IN (SELECT venta_id FROM venta_pagos)`
    );
    // Bodega inicial "Tienda": recibe el stock que había antes de usar bodegas.
    if (!this.uno('SELECT id FROM bodegas LIMIT 1')) this.ejecutar("INSERT INTO bodegas (nombre) VALUES ('Tienda')");
    const principal = this.uno('SELECT MIN(id) AS id FROM bodegas').id;
    this.ejecutar(
      `INSERT INTO stock_bodega (producto_id, bodega_id, cantidad)
       SELECT id, ?, stock FROM productos
       WHERE stock <> 0 AND id NOT IN (SELECT producto_id FROM stock_bodega)`,
      [principal]
    );
    for (const [clave, valor] of Object.entries(CONFIG_INICIAL)) {
      this.ejecutar('INSERT OR IGNORE INTO config (clave, valor) VALUES (?, ?)', [clave, valor]);
    }
  }

  // Con SQLite los cambios ya están en el disco al confirmarse. Queda para cerrar el programa
  // o antes de un respaldo: revisa que no haya una operación a medias.
  guardar() {
    if (this.db.isTransaction) throw new Error('Hay una operación en curso');
  }

  _guardarTrasCambio() {}

  estadoGuardado() {
    return { pendiente: false, error: '' };
  }

  cerrar() {
    if (this.db.isOpen) this.db.close();
  }

  // ---------- utilidades SQL ----------
  todos(sql, params = []) {
    // Objetos normales (node:sqlite los entrega sin prototipo).
    return this.db
      .prepare(sql)
      .all(...params.map(parametro))
      .map((f) => ({ ...f }));
  }

  uno(sql, params = []) {
    return this.todos(sql, params)[0] || null;
  }

  ejecutar(sql, params = []) {
    return this.db.prepare(sql).run(...params.map(parametro));
  }

  ultimoId() {
    return this.uno('SELECT last_insert_rowid() AS id').id;
  }

  // Ejecuta varias operaciones como una sola: o se guardan todas o ninguna.
  // Si se llama dentro de otra transacción, forma parte de ella.
  transaccion(fn) {
    if (this._enTransaccion) return fn();
    this._enTransaccion = true;
    this.db.exec('BEGIN IMMEDIATE');
    let r;
    try {
      r = fn();
      this.db.exec('COMMIT');
    } catch (e) {
      try {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
      } catch {
        /* SQLite ya la deshizo */
      }
      throw e;
    } finally {
      this._enTransaccion = false;
    }
    return r;
  }

  // ---------- auditoría ----------
  // Deja constancia de quién hizo qué: cambios de precio, anulaciones, devoluciones, cierres, usuarios...
  auditar(accion, detalle = '', usuarioId = null) {
    this.ejecutar('INSERT INTO auditoria (fecha, usuario_id, accion, detalle) VALUES (?, ?, ?, ?)', [
      ahora(),
      usuarioId || this.usuarioActual || null,
      String(accion),
      typeof detalle === 'string' ? detalle : JSON.stringify(detalle),
    ]);
  }

  // Para registrar algo fuera de otra operación (por ejemplo, un ingreso al programa).
  registrarAuditoria(accion, detalle = '', usuarioId = null) {
    this.transaccion(() => this.auditar(accion, detalle, usuarioId));
  }

  reporteAuditoria(desde, hasta, texto = '') {
    const [a, b] = this._rango(desde, hasta);
    const t = String(texto || '').trim();
    const like = `%${t.replace(/[%_]/g, (c) => '\\' + c)}%`;
    return this.todos(
      `SELECT x.*, u.nombre AS usuario FROM auditoria x LEFT JOIN usuarios u ON u.id = x.usuario_id
       WHERE x.fecha BETWEEN ? AND ? ${t ? "AND (x.accion LIKE ? ESCAPE '\\' OR x.detalle LIKE ? ESCAPE '\\')" : ''}
       ORDER BY x.id DESC LIMIT 2000`,
      t ? [a, b, like, like] : [a, b]
    );
  }

  // ---------- revisión de integridad ----------
  // Busca datos que no cuadran. No cambia nada.
  verificarIntegridad() {
    const problemas = [];
    for (const f of this.todos(
      `SELECT p.id, p.nombre, p.stock, COALESCE(SUM(s.cantidad), 0) AS bodegas FROM productos p
       LEFT JOIN stock_bodega s ON s.producto_id = p.id GROUP BY p.id
       HAVING ABS(p.stock - COALESCE(SUM(s.cantidad), 0)) > 0.0005`
    )) {
      problemas.push({ tipo: 'stock', reparable: true, detalle: `"${f.nombre}": stock total ${f.stock}, suma de bodegas ${f.bodegas}`, id: f.id });
    }
    for (const f of this.todos(
      `SELECT v.id, v.total, (SELECT COALESCE(SUM(monto), 0) FROM venta_pagos p WHERE p.venta_id = v.id) AS pagado
       FROM ventas v WHERE pagado <> v.total`
    )) {
      problemas.push({ tipo: 'pagos', reparable: false, detalle: `Venta N° ${f.id}: total ${f.total}, pagos ${f.pagado}`, id: f.id });
    }
    for (const f of this.todos(
      `SELECT v.id, v.total, v.descuento, (SELECT COALESCE(SUM(subtotal), 0) FROM venta_items i WHERE i.venta_id = v.id) AS items
       FROM ventas v WHERE v.subtotal IS NOT NULL AND items - COALESCE(v.descuento, 0) <> v.total`
    )) {
      problemas.push({ tipo: 'venta', reparable: false, detalle: `Venta N° ${f.id}: productos ${f.items} - descuento ${f.descuento} no da ${f.total}`, id: f.id });
    }
    for (const f of this.todos('SELECT codigo, monto, saldo FROM vales WHERE saldo < 0 OR saldo > monto')) {
      problemas.push({ tipo: 'vale', reparable: false, detalle: `Vale ${f.codigo}: saldo ${f.saldo} de ${f.monto}` });
    }
    const abiertas = this.uno('SELECT COUNT(*) AS n FROM cajas WHERE cierre IS NULL').n;
    if (abiertas > 1) problemas.push({ tipo: 'caja', reparable: false, detalle: `Hay ${abiertas} cajas abiertas a la vez` });
    const rotas = this.todos('PRAGMA foreign_key_check');
    if (rotas.length) {
      problemas.push({ tipo: 'relaciones', reparable: false, detalle: `${rotas.length} registros apuntan a datos que no existen (tabla ${rotas[0].table})` });
    }
    return { ok: problemas.length === 0, problemas, revisado: ahora() };
  }

  // Corrige lo que se puede corregir sin inventar datos: el stock total de cada producto
  // pasa a ser la suma de sus bodegas (que es donde se registra cada movimiento).
  repararIntegridad() {
    const antes = this.verificarIntegridad();
    const stock = antes.problemas.filter((p) => p.tipo === 'stock');
    if (stock.length) {
      this.transaccion(() => {
        for (const p of stock) {
          this.ejecutar(
            'UPDATE productos SET stock = (SELECT ROUND(COALESCE(SUM(cantidad), 0), 3) FROM stock_bodega WHERE producto_id = ?) WHERE id = ?',
            [p.id, p.id]
          );
        }
        this.auditar('Reparación de datos', `Stock total recalculado en ${stock.length} productos`);
      });
    }
    return { reparados: stock.length, ...this.verificarIntegridad() };
  }

  // ---------- estado interno ----------
  leerEstado(clave, porDefecto = null) {
    const f = this.uno('SELECT valor FROM estado WHERE clave = ?', [clave]);
    if (!f) return porDefecto;
    try {
      return JSON.parse(f.valor);
    } catch {
      return porDefecto;
    }
  }

  guardarEstado(clave, valor) {
    this.transaccion(() => this.ejecutar('INSERT OR REPLACE INTO estado (clave, valor) VALUES (?, ?)', [clave, JSON.stringify(valor)]));
  }

  // ---------- configuración ----------
  obtenerConfig() {
    const cfg = {};
    for (const f of this.todos('SELECT clave, valor FROM config')) cfg[f.clave] = f.valor;
    return cfg;
  }

  guardarConfig(valores) {
    const v = valores || {};
    if ('permitir_stock_negativo' in v && !['0', '1'].includes(String(v.permitir_stock_negativo))) throw new Error('Opción de stock negativo no válida');
    if ('metodo_costo' in v && !['promedio', 'ultimo'].includes(String(v.metodo_costo))) throw new Error('Método de costo no válido');
    if ('tasa_iva' in v) {
      const t = Number(v.tasa_iva);
      if (!Number.isFinite(t) || t < 0 || t > 50) throw new Error('La tasa de IVA debe estar entre 0 y 50');
    }
    if ('descuento_max_cajero' in v) {
      const t = Number(v.descuento_max_cajero);
      if (!Number.isFinite(t) || t < 0 || t > 100) throw new Error('El descuento máximo debe estar entre 0 y 100');
    }
    const antes = this.obtenerConfig();
    return this.transaccion(() => {
      const cambiadas = [];
      for (const [clave, valor] of Object.entries(v)) {
        if (!(clave in CONFIG_INICIAL)) throw new Error(`Opción desconocida: ${clave}`);
        if (String(antes[clave] ?? '') !== String(valor ?? '')) {
          cambiadas.push(clave.includes('clave') ? `${clave}: cambiada` : `${clave}: ${antes[clave] ?? ''} -> ${valor ?? ''}`);
        }
        this.ejecutar('INSERT OR REPLACE INTO config (clave, valor) VALUES (?, ?)', [clave, String(valor ?? '')]);
      }
      if (cambiadas.length) this.auditar('Configuración', cambiadas.join('; '));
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
    if (precio > MONTO_MAXIMO || costo > MONTO_MAXIMO) throw new Error('El precio o el costo es demasiado alto: revise si está bien escrito');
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
    const provDato = dato('proveedor_id', null);
    const proveedorId = provDato ? Number(provDato) : null;
    if (proveedorId && !this.uno('SELECT id FROM proveedores WHERE id = ?', [proveedorId])) throw new Error('Proveedor no encontrado');
    if (vence && !/^\d{4}-\d{2}-\d{2}$/.test(vence)) throw new Error('Fecha de vencimiento no válida');
    const activo = datos.activo === undefined ? 1 : datos.activo ? 1 : 0;
    const id = datos.id ? Number(datos.id) : null;

    if (codigo) {
      const otro = this.uno('SELECT id, nombre FROM productos WHERE codigo = ?', [codigo]);
      if (otro && otro.id !== id) throw new Error(`El código ${codigo} ya lo usa "${otro.nombre}"`);
    }

    if (id && !this.productoPorId(id)) throw new Error('Producto no encontrado');
    return this.transaccion(() => {
      if (id) {
        const antes = this.productoPorId(id);
        const cambios = [];
        if (antes.precio !== precio) cambios.push(`precio ${antes.precio} -> ${precio}`);
        if (antes.costo !== costo) cambios.push(`costo ${antes.costo} -> ${costo}`);
        if (antes.activo !== activo) cambios.push(activo ? 'activado' : 'desactivado');
        if ((antes.codigo || '') !== (codigo || '')) cambios.push(`código ${antes.codigo || '(sin)'} -> ${codigo || '(sin)'}`);
        if (cambios.length) this.auditar('Producto modificado', `"${nombreCompleto(antes)}": ${cambios.join(', ')}`);
        this.ejecutar(
          `UPDATE productos SET codigo=?, nombre=?, categoria=?, precio=?, costo=?, stock_minimo=?, activo=?,
             variante=?, unidad=?, stock_maximo=?, vence=?, proveedor_id=? WHERE id=?`,
          [codigo, nombre, categoria, precio, costo, stockMinimo, activo, variante, unidad, stockMaximo, vence, proveedorId, id]
        );
        return this.productoPorId(id);
      }
      const stockInicial = numero(datos.stock ?? 0, 'Stock inicial');
      this.ejecutar(
        `INSERT INTO productos (codigo, nombre, categoria, precio, costo, stock, stock_minimo, activo, creado,
                                variante, unidad, stock_maximo, vence, proveedor_id)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [codigo, nombre, categoria, precio, costo, stockMinimo, activo, ahora(), variante, unidad, stockMaximo, vence, proveedorId]
      );
      const nuevoId = this.ultimoId();
      this.auditar('Producto creado', `"${nombre}${variante ? ' ' + variante : ''}" a ${precio}`);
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
    const p = this.uno('SELECT stock, costo FROM productos WHERE id = ?', [productoId]);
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
      `INSERT INTO movimientos (fecha, producto_id, tipo, cantidad, stock_resultante, referencia, nota, bodega_id, usuario_id, costo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ahora(), productoId, tipo, cantidad, nuevo, referencia, nota, bodega.id, usuarioId || this.usuarioActual, p.costo]
    );
    return enBodega;
  }

  // Costo del producto al recibir mercadería. Debe llamarse ANTES de sumar el stock.
  // Promedio ponderado: (stock actual x costo actual + cantidad que llega x costo nuevo) / total.
  _costoAlRecibir(productoId, cantidad, costoNuevo) {
    const p = this.productoPorId(productoId);
    if (!p) throw new Error('Producto no encontrado');
    const nuevo = entero(costoNuevo, 'Costo');
    if (nuevo < 0) throw new Error('El costo no puede ser negativo');
    if (nuevo > MONTO_MAXIMO) throw new Error(`El costo de "${nombreCompleto(p)}" es demasiado alto: revise si está bien escrito`);
    let costo = nuevo;
    if (this.obtenerConfig().metodo_costo !== 'ultimo') {
      const previo = Math.max(p.stock, 0);
      if (previo > 0 && p.costo > 0 && cantidad > 0) costo = Math.round((previo * p.costo + cantidad * nuevo) / (previo + cantidad));
    }
    if (costo !== p.costo) {
      this.ejecutar('UPDATE productos SET costo = ? WHERE id = ?', [costo, productoId]);
      this.auditar('Costo actualizado', `"${nombreCompleto(p)}": ${p.costo} -> ${costo} (llegó a ${nuevo})`);
    }
    return costo;
  }

  // ¿Se puede sacar esta cantidad de la bodega? Según la configuración, el stock puede quedar negativo.
  _revisarStock(productoId, cantidad, bodegaId, nombre) {
    if (this.obtenerConfig().permitir_stock_negativo !== '0') return;
    const hay = this.stockEnBodega(productoId, bodegaId);
    if (hay + 1e-9 < cantidad) throw new Error(`No hay stock suficiente de "${nombre}" (quedan ${Math.max(hay, 0)})`);
  }

  // Entrada de mercadería: suma stock en la bodega elegida. Opcionalmente actualiza el costo.
  entradaMercaderia({ referencia = '', nota = '', items, bodega_id = null, usuario_id = null }) {
    if (!Array.isArray(items) || items.length === 0) throw new Error('Agregue al menos un producto');
    return this.transaccion(() => {
      for (const it of items) {
        const cantidad = numero(it.cantidad, 'Cantidad');
        if (cantidad <= 0) throw new Error('La cantidad de una entrada debe ser mayor que cero');
        if (it.costo !== undefined && it.costo !== '' && it.costo !== null) this._costoAlRecibir(it.producto_id, cantidad, it.costo);
        this._mover(it.producto_id, 'entrada', cantidad, String(referencia).trim(), nota, {
          bodegaId: bodega_id,
          usuarioId: usuario_id,
        });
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
    if (contado < 0) throw new Error('El stock contado no puede ser negativo');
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
      const p = this.productoPorId(producto_id);
      if (!p) throw new Error('Producto no encontrado');
      this._revisarStock(p.id, c, this._bodega(bodega_id).id, nombreCompleto(p));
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
      this.auditar('Toma de inventario cerrada', `I-${id}`, usuario_id);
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
    this.registrarAuditoria('Importación de productos', `${resultado.creados} creados, ${resultado.actualizados} actualizados, ${resultado.errores.length} con error`);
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
      const id = this.ultimoId();
      this.auditar('Caja abierta', `Caja N° ${id} con ${monto} de sencillo`, usuarioId);
      return this.uno('SELECT * FROM cajas WHERE id = ?', [id]);
    });
  }

  // Ingreso o retiro de dinero de la caja que no es una venta (sencillo, pago a un proveedor, retiro del dueño).
  movimientoCaja({ tipo, monto, motivo, usuario_id = null, autoriza_id = null }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('No hay una caja abierta');
    if (!['ingreso', 'egreso'].includes(tipo)) throw new Error('Tipo de movimiento no válido');
    const m = entero(monto, 'Monto');
    if (m <= 0) throw new Error('El monto debe ser mayor que cero');
    const mot = String(motivo || '').trim();
    if (!mot) throw new Error('Escriba el motivo');
    if (tipo === 'egreso') {
      const hay = this.resumenCaja(caja.id).efectivoEsperado;
      if (m > hay) throw new Error(`En la caja debería haber ${hay} en efectivo: no se puede retirar ${m}`);
    }
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO caja_movimientos (caja_id, fecha, tipo, monto, motivo, usuario_id) VALUES (?, ?, ?, ?, ?, ?)', [
        caja.id,
        ahora(),
        tipo,
        m,
        mot,
        usuario_id,
      ]);
      const id = this.ultimoId();
      const aut = autoriza_id && autoriza_id !== usuario_id ? ` (autorizó ${this._nombreUsuario(autoriza_id)})` : '';
      this.auditar(tipo === 'ingreso' ? 'Ingreso de dinero a caja' : 'Retiro de dinero de caja', `${m}: ${mot}${aut}`, usuario_id);
      return this.uno('SELECT * FROM caja_movimientos WHERE id = ?', [id]);
    });
  }

  _porMedio(filtro, params) {
    const porMedio = {};
    for (const m of MEDIOS_PAGO) porMedio[m] = { cantidad: 0, total: 0 };
    for (const f of this.todos(
      `SELECT p.medio, COUNT(DISTINCT v.id) AS cantidad, SUM(p.monto) AS total
       FROM venta_pagos p JOIN ventas v ON v.id = p.venta_id
       WHERE v.anulada = 0 AND ${filtro} GROUP BY p.medio`,
      params
    )) {
      porMedio[f.medio] = { cantidad: f.cantidad, total: f.total };
    }
    return porMedio;
  }

  _devoluciones(filtro, params) {
    const lista = this.todos(
      `SELECT d.*, u.nombre AS usuario FROM devoluciones d LEFT JOIN usuarios u ON u.id = d.usuario_id
       WHERE ${filtro} ORDER BY d.id`,
      params
    );
    const porMedio = {};
    for (const d of lista) porMedio[d.medio] = (porMedio[d.medio] || 0) + d.total;
    return { lista, cantidad: lista.length, total: lista.reduce((s, d) => s + d.total, 0), porMedio };
  }

  resumenCaja(cajaId) {
    const caja = this.uno('SELECT * FROM cajas WHERE id = ?', [cajaId]);
    if (!caja) throw new Error('Caja no encontrada');
    const porMedio = this._porMedio('v.caja_id = ?', [cajaId]);
    const tot = this.uno(
      `SELECT COUNT(*) AS ventas, COALESCE(SUM(total),0) AS total, COALESCE(SUM(descuento),0) AS descuentos
       FROM ventas WHERE caja_id = ? AND anulada = 0`,
      [cajaId]
    );
    const anuladas = this.uno(
      'SELECT COUNT(*) AS cantidad, COALESCE(SUM(total),0) AS total FROM ventas WHERE caja_id = ? AND anulada = 1',
      [cajaId]
    );
    const movimientos = this.todos(
      `SELECT m.*, u.nombre AS usuario FROM caja_movimientos m LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.caja_id = ? ORDER BY m.id`,
      [cajaId]
    );
    const ingresos = movimientos.filter((m) => m.tipo === 'ingreso').reduce((s, m) => s + m.monto, 0);
    const egresos = movimientos.filter((m) => m.tipo === 'egreso').reduce((s, m) => s + m.monto, 0);
    const devoluciones = this._devoluciones('d.caja_id = ?', [cajaId]);
    const abonos = this.todos(
      `SELECT a.*, c.nombre AS cliente FROM abonos a JOIN clientes c ON c.id = a.cliente_id WHERE a.caja_id = ? ORDER BY a.id`,
      [cajaId]
    );
    const abonosEfectivo = abonos.filter((a) => a.medio === 'efectivo').reduce((s, a) => s + a.monto, 0);
    const efectivoEsperado =
      caja.monto_inicial + porMedio.efectivo.total + ingresos - egresos - (devoluciones.porMedio.efectivo || 0) + abonosEfectivo;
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
      descuentos: tot.descuentos,
      anuladas,
      movimientos,
      ingresos,
      egresos,
      devoluciones,
      abonos,
      abonosEfectivo,
      efectivoEsperado,
      iva: this.desglosarIVA(tot.total - devoluciones.total),
      diferencia: caja.efectivo_contado === null ? null : caja.efectivo_contado - efectivoEsperado,
    };
  }

  cerrarCaja({ efectivo_contado, notas = '', usuario_id = null }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('No hay una caja abierta');
    const contado = entero(efectivo_contado, 'Efectivo contado');
    if (contado < 0) throw new Error('El efectivo contado no puede ser negativo');
    const esperado = this.resumenCaja(caja.id).efectivoEsperado;
    this.transaccion(() => {
      this.auditar('Caja cerrada', `Caja N° ${caja.id}: esperado ${esperado}, contado ${contado}, diferencia ${contado - esperado}`, usuario_id);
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

  // ---------- promociones ----------
  listarPromociones({ incluirInactivas = false } = {}) {
    return this.todos(
      `SELECT pr.*, p.nombre AS producto, p.variante FROM promociones pr LEFT JOIN productos p ON p.id = pr.producto_id
       ${incluirInactivas ? '' : 'WHERE pr.activo = 1'} ORDER BY pr.activo DESC, pr.id DESC`
    );
  }

  guardarPromocion(datos) {
    const nombre = String(datos.nombre || '').trim();
    if (!nombre) throw new Error('La promoción necesita un nombre');
    if (!TIPOS_PROMO.includes(datos.tipo)) throw new Error('Tipo de promoción no válido');
    const productoId = datos.producto_id ? Number(datos.producto_id) : null;
    const categoria = productoId ? '' : String(datos.categoria || '').trim();
    if (!productoId && !categoria) throw new Error('Elija un producto o una categoría');
    const v = {
      porcentaje: 0,
      lleva: 0,
      paga: 0,
      desde_cantidad: 0,
      precio_especial: 0,
    };
    if (datos.tipo === 'porcentaje') {
      v.porcentaje = numero(datos.porcentaje, 'Porcentaje');
      if (v.porcentaje <= 0 || v.porcentaje >= 100) throw new Error('El porcentaje debe estar entre 1 y 99');
    } else if (datos.tipo === 'nxm') {
      v.lleva = entero(datos.lleva, 'Lleva');
      v.paga = entero(datos.paga, 'Paga');
      if (v.lleva < 2 || v.paga < 1 || v.paga >= v.lleva) throw new Error('Ejemplo válido: lleva 3, paga 2');
    } else {
      v.desde_cantidad = numero(datos.desde_cantidad, 'Desde cantidad');
      v.precio_especial = entero(datos.precio_especial, 'Precio especial');
      if (v.desde_cantidad <= 0 || v.precio_especial < 0) throw new Error('Revise la cantidad y el precio especial');
    }
    const inicio = datos.inicio || null;
    const fin = datos.fin || null;
    if (inicio && fin && inicio > fin) throw new Error('La fecha de inicio es posterior a la de término');
    const activo = datos.activo === undefined ? 1 : datos.activo ? 1 : 0;
    return this.transaccion(() => {
      this.auditar(datos.id ? 'Promoción modificada' : 'Promoción creada', `"${nombre}" (${datos.tipo})${activo ? '' : ', inactiva'}`);
      const valores = [nombre, datos.tipo, productoId, categoria, v.porcentaje, v.lleva, v.paga, v.desde_cantidad, v.precio_especial, inicio, fin, activo];
      if (datos.id) {
        this.ejecutar(
          `UPDATE promociones SET nombre=?, tipo=?, producto_id=?, categoria=?, porcentaje=?, lleva=?, paga=?,
             desde_cantidad=?, precio_especial=?, inicio=?, fin=?, activo=? WHERE id=?`,
          [...valores, Number(datos.id)]
        );
        return this.uno('SELECT * FROM promociones WHERE id = ?', [Number(datos.id)]);
      }
      this.ejecutar(
        `INSERT INTO promociones (nombre, tipo, producto_id, categoria, porcentaje, lleva, paga, desde_cantidad,
           precio_especial, inicio, fin, activo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        valores
      );
      return this.uno('SELECT * FROM promociones WHERE id = ?', [this.ultimoId()]);
    });
  }

  _promocionesVigentes() {
    const hoy = ahora().slice(0, 10);
    return this.todos(
      `SELECT * FROM promociones WHERE activo = 1 AND (inicio IS NULL OR inicio = '' OR inicio <= ?)
       AND (fin IS NULL OR fin = '' OR fin >= ?)`,
      [hoy, hoy]
    );
  }

  // Descuento que da una promoción a una línea (0 si no aplica).
  static _descuentoPromo(pr, cantidad, precio) {
    const bruto = Math.round(cantidad * precio);
    if (pr.tipo === 'porcentaje') return Math.round((bruto * pr.porcentaje) / 100);
    if (pr.tipo === 'nxm') {
      if (!Number.isInteger(cantidad)) return 0;
      return Math.floor(cantidad / pr.lleva) * (pr.lleva - pr.paga) * precio;
    }
    if (pr.tipo === 'mayorista' && cantidad >= pr.desde_cantidad) {
      return Math.max(0, bruto - Math.round(cantidad * pr.precio_especial));
    }
    return 0;
  }

  // Calcula una venta sin guardarla: precios, promociones, descuentos y total.
  // La pantalla lo usa para mostrar el pedido; registrarVenta usa el mismo cálculo.
  calcularVenta({ items, descuento = null }) {
    if (!Array.isArray(items)) throw new Error('La venta no tiene productos');
    const promos = this._promocionesVigentes();
    const lineas = items.map((it) => {
      const p = this.productoPorId(it.producto_id);
      if (!p) throw new Error('Producto no encontrado');
      if (!p.activo) throw new Error(`"${nombreCompleto(p)}" está desactivado: no se puede vender`);
      const cantidad = numero(it.cantidad, 'Cantidad');
      if (cantidad <= 0) throw new Error(`Cantidad no válida para ${p.nombre}`);
      if (cantidad > CANTIDAD_MAXIMA) throw new Error(`La cantidad de "${p.nombre}" es demasiado alta: revise si está bien escrita`);
      if ((p.unidad || 'un') === 'un' && !Number.isInteger(cantidad)) throw new Error(`"${nombreCompleto(p)}" se vende por unidad: la cantidad debe ser entera`);
      // El precio se toma de la base, no de la pantalla, salvo que se haya cambiado a mano.
      const precio = it.precio === undefined || it.precio === null ? p.precio : entero(it.precio, 'Precio');
      if (precio < 0) throw new Error('El precio no puede ser negativo');
      const bruto = Math.round(cantidad * precio);
      const pct = Number(it.descuento_pct) || 0;
      if (pct < 0 || pct > 100) throw new Error('El descuento debe estar entre 0 y 100 %');
      const manual = Math.round((bruto * pct) / 100);
      let promo = 0;
      let nombrePromo = '';
      for (const pr of promos) {
        if (pr.producto_id ? pr.producto_id !== p.id : pr.categoria !== p.categoria) continue;
        const d = BaseDatos._descuentoPromo(pr, cantidad, precio);
        if (d > promo) {
          promo = d;
          nombrePromo = pr.nombre;
        }
      }
      // No se suman: se aplica el mayor entre el descuento manual y la promoción.
      const usaPromo = promo > manual;
      const desc = Math.min(bruto, usaPromo ? promo : manual);
      return {
        p,
        producto_id: p.id,
        nombre: nombreCompleto(p),
        cantidad,
        precio,
        bruto,
        descuento: desc,
        descuento_manual: usaPromo ? 0 : desc,
        promocion: usaPromo ? nombrePromo : '',
        subtotal: bruto - desc,
      };
    });
    const bruto = lineas.reduce((s, l) => s + l.bruto, 0);
    const subtotal = lineas.reduce((s, l) => s + l.subtotal, 0);
    let descVenta = 0;
    if (descuento && Number(descuento.valor) > 0) {
      if (descuento.tipo === 'porcentaje') {
        const pct = numero(descuento.valor, 'Descuento');
        if (pct > 100) throw new Error('El descuento no puede pasar de 100 %');
        descVenta = Math.round((subtotal * pct) / 100);
      } else {
        descVenta = Math.min(subtotal, entero(descuento.valor, 'Descuento'));
      }
    }
    const manuales = lineas.reduce((s, l) => s + l.descuento_manual, 0) + descVenta;
    return {
      lineas: lineas.map(({ p, ...l }) => l),
      _lineas: lineas,
      bruto,
      subtotal,
      descuento: descVenta,
      descuentoManualPct: bruto ? Math.round((manuales / bruto) * 1000) / 10 : 0,
      ahorroPromociones: lineas.reduce((s, l) => s + (l.promocion ? l.descuento : 0), 0),
      total: subtotal - descVenta,
    };
  }

  // ---------- ventas ----------
  // pagos: [{ medio, monto, referencia }] (referencia = código del vale). Para efectivo, monto es lo que entregó el cliente.
  // max_descuento_pct: tope de descuento manual del cajero (null = sin tope, administrador).
  registrarVenta({
    items,
    medio_pago,
    pago_con = 0,
    pagos = null,
    descuento = null,
    cliente_id = null,
    usuario_id = null,
    max_descuento_pct = null,
    autoriza_id = null,
  }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('Debe abrir la caja antes de vender');
    if (!Array.isArray(items) || items.length === 0) throw new Error('La venta no tiene productos');
    const calc = this.calcularVenta({ items, descuento });
    if (max_descuento_pct !== null && calc.descuentoManualPct > max_descuento_pct) {
      throw new Error(`El descuento (${calc.descuentoManualPct} %) supera el máximo permitido al cajero (${max_descuento_pct} %). Pida autorización.`);
    }
    const total = calc.total;
    const cliente = cliente_id ? this.uno('SELECT * FROM clientes WHERE id = ? AND activo = 1', [cliente_id]) : null;
    if (cliente_id && !cliente) throw new Error('Cliente no encontrado');

    // Medios de pago: compatibilidad con un solo medio (medio_pago + pago_con).
    let lista = pagos;
    if (!Array.isArray(lista) || lista.length === 0) {
      if (!MEDIOS_PAGO.includes(medio_pago)) throw new Error('Medio de pago no válido');
      lista = [{ medio: medio_pago, monto: medio_pago === 'efectivo' ? entero(pago_con || 0, 'Pagó con') || total : total }];
    }
    lista = lista.map((pg) => {
      if (!MEDIOS_PAGO.includes(pg.medio)) throw new Error('Medio de pago no válido');
      const monto = entero(pg.monto, 'Monto');
      if (monto < 0) throw new Error('Los montos no pueden ser negativos');
      return { medio: pg.medio, monto, referencia: String(pg.referencia || '').trim().toUpperCase() };
    }).filter((pg) => pg.monto > 0 || total === 0);
    const noEfectivo = lista.filter((pg) => pg.medio !== 'efectivo').reduce((s, pg) => s + pg.monto, 0);
    const efectivo = lista.filter((pg) => pg.medio === 'efectivo').reduce((s, pg) => s + pg.monto, 0);
    if (noEfectivo > total) throw new Error('Los pagos con tarjeta, transferencia, vale o cuenta superan el total');
    if (noEfectivo + efectivo < total) {
      throw new Error(lista.length === 1 && efectivo ? 'El monto recibido es menor que el total' : `Faltan ${total - noEfectivo - efectivo} por pagar`);
    }
    const vuelto = noEfectivo + efectivo - total;
    if (vuelto > VUELTO_MAXIMO) throw new Error(`El vuelto sería ${vuelto}: revise el monto recibido (¿se escaneó un código en "Pagó con"?)`);
    // Validaciones de vales y cuenta corriente. Si el mismo vale aparece dos veces, se suman.
    const porVale = new Map();
    for (const pg of lista.filter((x) => x.medio === 'vale')) porVale.set(pg.referencia, (porVale.get(pg.referencia) || 0) + pg.monto);
    for (const [codigo, monto] of porVale) {
      const vale = this.uno('SELECT * FROM vales WHERE codigo = ?', [codigo]);
      if (!vale) throw new Error(`El vale ${codigo || ''} no existe`);
      if (vale.saldo < monto) throw new Error(`El vale ${vale.codigo} tiene saldo ${vale.saldo}`);
    }
    const aCuenta = lista.filter((x) => x.medio === 'cuenta').reduce((s, x) => s + x.monto, 0);
    if (aCuenta > 0) {
      if (!cliente) throw new Error('Para vender a cuenta (fiado) elija el cliente');
      const saldo = this.saldoCliente(cliente.id);
      if (saldo + aCuenta > cliente.limite_credito) {
        throw new Error(`${cliente.nombre} supera su límite de crédito (debe ${saldo}, límite ${cliente.limite_credito})`);
      }
    }

    const bodega = this.bodegaVenta();
    // Stock: se suma lo pedido de cada producto (puede venir en varias líneas).
    const pedido = new Map();
    for (const l of calc._lineas) pedido.set(l.p.id, { p: l.p, cantidad: (pedido.get(l.p.id)?.cantidad || 0) + l.cantidad });
    for (const { p, cantidad } of pedido.values()) this._revisarStock(p.id, cantidad, bodega.id, nombreCompleto(p));
    const ventaId = this.transaccion(() => {
      this.ejecutar(
        `INSERT INTO ventas (fecha, caja_id, total, medio_pago, pago_con, vuelto, usuario_id, bodega_id, subtotal, descuento,
           cliente_id, autoriza_descuento)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ahora(),
          caja.id,
          total,
          lista.length === 1 ? lista[0].medio : 'mixto',
          efectivo,
          vuelto,
          usuario_id,
          bodega.id,
          calc.subtotal,
          calc.descuento,
          cliente ? cliente.id : null,
          autoriza_id,
        ]
      );
      const id = this.ultimoId();
      for (const l of calc._lineas) {
        this.ejecutar(
          `INSERT INTO venta_items (venta_id, producto_id, codigo, nombre, cantidad, precio, subtotal, descuento, promocion, costo)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, l.p.id, l.p.codigo, l.nombre, l.cantidad, l.precio, l.subtotal, l.descuento, l.promocion, l.p.costo]
        );
        this._mover(l.p.id, 'venta', -l.cantidad, `V-${id}`, '', { bodegaId: bodega.id, usuarioId: usuario_id });
      }
      for (const pg of lista) {
        // El efectivo se guarda neto del vuelto: la suma de los pagos es el total de la venta.
        const monto = pg.medio === 'efectivo' ? pg.monto - Math.min(vuelto, pg.monto) : pg.monto;
        this.ejecutar('INSERT INTO venta_pagos (venta_id, medio, monto, referencia) VALUES (?, ?, ?, ?)', [id, pg.medio, monto, pg.referencia]);
        if (pg.medio === 'vale') this.ejecutar('UPDATE vales SET saldo = saldo - ? WHERE codigo = ?', [pg.monto, pg.referencia]);
      }
      for (const l of calc._lineas) {
        if (l.precio !== l.p.precio) this.auditar('Precio cambiado en venta', `Venta N° ${id}: "${l.nombre}" a ${l.precio} (lista ${l.p.precio})`, usuario_id);
      }
      if (autoriza_id) this.auditar('Descuento autorizado', `Venta N° ${id}: ${calc.descuentoManualPct} % autorizado por ${this._nombreUsuario(autoriza_id)}`, usuario_id);
      return id;
    });
    return this.obtenerVenta(ventaId);
  }

  obtenerVenta(id) {
    const venta = this.uno('SELECT * FROM ventas WHERE id = ?', [id]);
    if (!venta) throw new Error('Venta no encontrada');
    venta.items = this.todos(
      `SELECT i.*, COALESCE((SELECT SUM(d.cantidad) FROM devolucion_items d WHERE d.venta_item_id = i.id), 0) AS devuelto
       FROM venta_items i WHERE i.venta_id = ? ORDER BY i.id`,
      [id]
    );
    venta.pagos = this.todos('SELECT medio, monto, referencia FROM venta_pagos WHERE venta_id = ? ORDER BY id', [id]);
    venta.devoluciones = this.todos('SELECT * FROM devoluciones WHERE venta_id = ? ORDER BY id', [id]);
    venta.cajero = this._nombreUsuario(venta.usuario_id);
    venta.nombre_anulo = this._nombreUsuario(venta.anulada_por);
    venta.cliente = venta.cliente_id ? (this.uno('SELECT nombre FROM clientes WHERE id = ?', [venta.cliente_id]) || {}).nombre : '';
    return venta;
  }

  anularVenta(id, motivo = '', usuarioId = null) {
    const venta = this.obtenerVenta(id);
    if (venta.anulada) throw new Error('La venta ya está anulada');
    const caja = this.uno('SELECT * FROM cajas WHERE id = ?', [venta.caja_id]);
    if (!caja || caja.cierre) throw new Error('No se puede anular: la caja de esa venta ya está cerrada. Haga una devolución.');
    if (venta.devoluciones.length) throw new Error('La venta tiene devoluciones: no se puede anular');
    this.transaccion(() => {
      this.ejecutar('UPDATE ventas SET anulada = 1, motivo_anulacion = ?, anulada_por = ? WHERE id = ?', [
        String(motivo),
        usuarioId,
        id,
      ]);
      this.auditar('Venta anulada', `Venta N° ${id} por ${venta.total}${motivo ? `: ${motivo}` : ''}`, usuarioId);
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
      for (const pg of venta.pagos) {
        if (pg.medio === 'vale') this.ejecutar('UPDATE vales SET saldo = saldo + ? WHERE codigo = ?', [pg.monto, pg.referencia]);
      }
    });
    return this.obtenerVenta(id);
  }

  // ---------- devoluciones y cambios ----------
  // items: [{ venta_item_id, cantidad, reingresa }]. medio: cómo se devuelve el dinero.
  // "vale" crea un vale de cambio con saldo para usar en otra compra.
  devolver({ venta_id, items, medio, motivo = '', usuario_id = null, autoriza_id = null }) {
    const caja = this.cajaAbierta();
    if (!caja) throw new Error('Abra la caja para registrar la devolución');
    const venta = this.obtenerVenta(venta_id);
    if (venta.anulada) throw new Error('La venta está anulada');
    if (!MEDIOS_DEVOLUCION.includes(medio)) throw new Error('Forma de devolución no válida');
    if (medio === 'cuenta' && !venta.cliente_id) throw new Error('La venta no tiene cliente: no se puede abonar a su cuenta');
    if (!Array.isArray(items) || !items.length) throw new Error('Elija qué productos se devuelven');
    // Lo pagado con vale vuelve como vale: así un vale no se convierte en efectivo.
    if (medio !== 'vale' && venta.pagos.some((pg) => pg.medio === 'vale')) throw new Error('Esta venta se pagó con un vale: la devolución se entrega como vale');
    const mot = String(motivo || '').trim();
    if (!mot) throw new Error('Escriba el motivo de la devolución');
    // El descuento general de la venta se reparte en proporción a cada línea.
    const factor = venta.subtotal ? (venta.subtotal - (venta.descuento || 0)) / venta.subtotal : 1;
    const lineas = items
      .filter((it) => Number(it.cantidad) > 0)
      .map((it) => {
        const vi = venta.items.find((x) => x.id === Number(it.venta_item_id));
        if (!vi) throw new Error('El producto no es de esta venta');
        const cantidad = numero(it.cantidad, 'Cantidad');
        const prod = vi.producto_id ? this.productoPorId(vi.producto_id) : null;
        if (prod && (prod.unidad || 'un') === 'un' && !Number.isInteger(cantidad)) throw new Error(`"${vi.nombre}" se devuelve por unidad: la cantidad debe ser entera`);
        if (cantidad > vi.cantidad - vi.devuelto + 1e-9) throw new Error(`De "${vi.nombre}" se pueden devolver como máximo ${vi.cantidad - vi.devuelto}`);
        const monto = Math.round(((vi.subtotal * cantidad) / vi.cantidad) * factor);
        return { vi, cantidad, monto, reingresa: it.reingresa === undefined ? true : !!it.reingresa };
      });
    if (!lineas.length) throw new Error('Elija qué productos se devuelven');
    // Si con esta devolución se devuelve todo lo que quedaba de la venta, el monto es exactamente lo que
    // falta por devolver (los redondeos de cada línea no pueden dar más ni menos que lo pagado).
    const yaDevuelto = venta.devoluciones.reduce((s, d) => s + d.total, 0);
    const quedaPorDevolver = venta.total - yaDevuelto;
    const quedan = venta.items.every((vi) => {
      const l = lineas.find((x) => x.vi.id === vi.id);
      return vi.cantidad - vi.devuelto - (l ? l.cantidad : 0) <= 1e-9;
    });
    let total = lineas.reduce((s, l) => s + l.monto, 0);
    if (quedan || total > quedaPorDevolver) {
      const ajuste = quedaPorDevolver - total;
      lineas[lineas.length - 1].monto += ajuste;
      total = quedaPorDevolver;
    }
    if (total < 0) throw new Error('El monto a devolver no es válido');
    if (medio === 'efectivo') {
      const hay = this.resumenCaja(caja.id).efectivoEsperado;
      if (total > hay) throw new Error(`En la caja debería haber ${hay} en efectivo: no alcanza para devolver ${total}. Use otra forma de devolución.`);
    }
    return this.transaccion(() => {
      let codigo = '';
      if (medio === 'vale') {
        do codigo = `VC${crypto.randomInt(100000, 999999)}`;
        while (this.uno('SELECT id FROM vales WHERE codigo = ?', [codigo]));
      }
      this.ejecutar(
        `INSERT INTO devoluciones (fecha, venta_id, caja_id, usuario_id, autoriza_id, total, medio, motivo, vale_codigo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ahora(), venta.id, caja.id, usuario_id, autoriza_id, total, medio, mot, codigo]
      );
      const id = this.ultimoId();
      this.auditar('Devolución', `D-${id} de la venta N° ${venta.id}: ${total} en ${medio}. ${mot}`, usuario_id);
      for (const l of lineas) {
        this.ejecutar(
          `INSERT INTO devolucion_items (devolucion_id, venta_item_id, producto_id, nombre, cantidad, monto, reingresa)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, l.vi.id, l.vi.producto_id, l.vi.nombre, l.cantidad, l.monto, l.reingresa ? 1 : 0]
        );
        if (l.vi.producto_id) {
          if (l.reingresa) {
            this._mover(l.vi.producto_id, 'devolucion', l.cantidad, `D-${id}`, mot, { usuarioId: usuario_id });
          } else {
            // Llega dañado: entra y sale como merma, para que quede registrado.
            this._mover(l.vi.producto_id, 'devolucion', l.cantidad, `D-${id}`, mot, { usuarioId: usuario_id });
            this._mover(l.vi.producto_id, 'merma', -l.cantidad, 'dañado', `Devolución D-${id}`, { usuarioId: usuario_id });
          }
        }
      }
      if (medio === 'vale') {
        this.ejecutar('INSERT INTO vales (codigo, monto, saldo, creado, devolucion_id, cliente_id) VALUES (?, ?, ?, ?, ?, ?)', [
          codigo,
          total,
          total,
          ahora(),
          id,
          venta.cliente_id,
        ]);
      }
      return this.obtenerDevolucion(id);
    });
  }

  obtenerDevolucion(id) {
    const d = this.uno('SELECT * FROM devoluciones WHERE id = ?', [id]);
    if (!d) throw new Error('Devolución no encontrada');
    d.items = this.todos('SELECT * FROM devolucion_items WHERE devolucion_id = ? ORDER BY id', [id]);
    d.usuario = this._nombreUsuario(d.usuario_id);
    d.autoriza = this._nombreUsuario(d.autoriza_id);
    return d;
  }

  consultarVale(codigo) {
    const v = this.uno('SELECT * FROM vales WHERE codigo = ?', [String(codigo || '').trim().toUpperCase()]);
    if (!v) throw new Error('El vale no existe');
    return v;
  }

  ventasDeCaja(cajaId) {
    return this.todos(
      `SELECT v.*, u.nombre AS cajero, c.nombre AS cliente FROM ventas v
       LEFT JOIN usuarios u ON u.id = v.usuario_id LEFT JOIN clientes c ON c.id = v.cliente_id
       WHERE v.caja_id = ? ORDER BY v.id DESC`,
      [cajaId]
    );
  }

  // Busca ventas para devoluciones: por número o por día.
  buscarVentas({ numero: n, dia } = {}) {
    if (n) return this.todos('SELECT v.*, u.nombre AS cajero FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id WHERE v.id = ?', [Number(n)]);
    const [a, b] = this._rango(dia, dia);
    return this.todos(
      `SELECT v.*, u.nombre AS cajero FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.fecha BETWEEN ? AND ? ORDER BY v.id DESC`,
      [a, b]
    );
  }

  // Lo vendido en un día ("AAAA-MM-DD"): cada venta, totales por medio de pago, devoluciones y productos.
  ventasDelDia(dia) {
    const [a, b] = this._rango(dia, dia);
    const ventas = this.todos(
      `SELECT v.*, u.nombre AS cajero, c.nombre AS cliente,
              (SELECT SUM(cantidad) FROM venta_items i WHERE i.venta_id = v.id) AS unidades
       FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id LEFT JOIN clientes c ON c.id = v.cliente_id
       WHERE v.fecha BETWEEN ? AND ? ORDER BY v.id DESC`,
      [a, b]
    );
    const validas = ventas.filter((v) => !v.anulada);
    const anuladas = ventas.filter((v) => v.anulada);
    const devoluciones = this._devoluciones('d.fecha BETWEEN ? AND ?', [a, b]);
    const totalVentas = validas.reduce((s, v) => s + v.total, 0);
    return {
      dia,
      ventas,
      porMedio: this._porMedio('v.fecha BETWEEN ? AND ?', [a, b]),
      cantidadVentas: validas.length,
      totalVentas,
      descuentos: validas.reduce((s, v) => s + (v.descuento || 0), 0),
      anuladas: { cantidad: anuladas.length, total: anuladas.reduce((s, v) => s + v.total, 0) },
      devoluciones,
      totalNeto: totalVentas - devoluciones.total,
      iva: this.desglosarIVA(totalVentas - devoluciones.total),
      productos: this._productosVendidos('v.fecha BETWEEN ? AND ?', [a, b]),
    };
  }

  // ---------- clientes y cuenta corriente ----------
  listarClientes(texto = '', { incluirInactivos = false } = {}) {
    const t = String(texto || '').trim();
    const like = `%${t.replace(/[%_]/g, (c) => '\\' + c)}%`;
    return this.todos(
      `SELECT * FROM clientes WHERE ${incluirInactivos ? '1=1' : 'activo = 1'}
       ${t ? "AND (nombre LIKE ? ESCAPE '\\' OR rut LIKE ? ESCAPE '\\' OR telefono LIKE ? ESCAPE '\\')" : ''}
       ORDER BY nombre LIMIT 300`,
      t ? [like, like, like] : []
    ).map((c) => ({ ...c, saldo: this.saldoCliente(c.id) }));
  }

  guardarCliente(datos) {
    const nombre = String(datos.nombre || '').trim();
    if (!nombre) throw new Error('El cliente necesita un nombre');
    const rut = String(datos.rut || '').trim();
    if (rut) {
      const otro = this.uno('SELECT id FROM clientes WHERE rut = ?', [rut]);
      if (otro && otro.id !== Number(datos.id || 0)) throw new Error(`Ya existe un cliente con RUT ${rut}`);
    }
    const limite = entero(datos.limite_credito || 0, 'Límite de crédito');
    if (limite < 0) throw new Error('El límite de crédito no puede ser negativo');
    const campos = [nombre, rut, String(datos.telefono || ''), String(datos.email || ''), String(datos.direccion || ''), String(datos.notas || ''), limite, datos.activo === undefined ? 1 : datos.activo ? 1 : 0];
    return this.transaccion(() => {
      if (datos.id) {
        const antes = this.uno('SELECT * FROM clientes WHERE id = ?', [Number(datos.id)]);
        if (!antes) throw new Error('Cliente no encontrado');
        if (antes.limite_credito !== limite) this.auditar('Límite de crédito', `"${nombre}": ${antes.limite_credito} -> ${limite}`);
        this.ejecutar('UPDATE clientes SET nombre=?, rut=?, telefono=?, email=?, direccion=?, notas=?, limite_credito=?, activo=? WHERE id=?', [...campos, Number(datos.id)]);
        return this.uno('SELECT * FROM clientes WHERE id = ?', [Number(datos.id)]);
      }
      this.ejecutar('INSERT INTO clientes (nombre, rut, telefono, email, direccion, notas, limite_credito, activo, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [...campos, ahora()]);
      return this.uno('SELECT * FROM clientes WHERE id = ?', [this.ultimoId()]);
    });
  }

  // Lo que el cliente debe: ventas a cuenta - devoluciones a su cuenta - abonos.
  saldoCliente(id) {
    const fiado = this.uno(
      `SELECT COALESCE(SUM(p.monto), 0) AS t FROM venta_pagos p JOIN ventas v ON v.id = p.venta_id
       WHERE v.cliente_id = ? AND v.anulada = 0 AND p.medio = 'cuenta'`,
      [id]
    ).t;
    const devuelto = this.uno(
      `SELECT COALESCE(SUM(d.total), 0) AS t FROM devoluciones d JOIN ventas v ON v.id = d.venta_id
       WHERE v.cliente_id = ? AND d.medio = 'cuenta'`,
      [id]
    ).t;
    const abonado = this.uno('SELECT COALESCE(SUM(monto), 0) AS t FROM abonos WHERE cliente_id = ?', [id]).t;
    return fiado - devuelto - abonado;
  }

  fichaCliente(id) {
    const c = this.uno('SELECT * FROM clientes WHERE id = ?', [id]);
    if (!c) throw new Error('Cliente no encontrado');
    c.saldo = this.saldoCliente(id);
    c.ventas = this.todos(
      `SELECT v.*, (SELECT COALESCE(SUM(monto),0) FROM venta_pagos p WHERE p.venta_id = v.id AND p.medio = 'cuenta') AS a_cuenta
       FROM ventas v WHERE v.cliente_id = ? ORDER BY v.id DESC LIMIT 200`,
      [id]
    );
    c.abonos = this.todos('SELECT a.*, u.nombre AS usuario FROM abonos a LEFT JOIN usuarios u ON u.id = a.usuario_id WHERE a.cliente_id = ? ORDER BY a.id DESC', [id]);
    c.totalComprado = c.ventas.filter((v) => !v.anulada).reduce((s, v) => s + v.total, 0);
    c.productos = this.todos(
      `SELECT i.nombre, SUM(i.cantidad) AS cantidad, SUM(i.subtotal) AS total FROM venta_items i JOIN ventas v ON v.id = i.venta_id
       WHERE v.cliente_id = ? AND v.anulada = 0 GROUP BY i.producto_id, i.nombre ORDER BY total DESC LIMIT 20`,
      [id]
    );
    return c;
  }

  // Pago de un cliente a su cuenta. Si es en efectivo, entra a la caja abierta.
  registrarAbono({ cliente_id, monto, medio = 'efectivo', nota = '', usuario_id = null }) {
    const c = this.uno('SELECT * FROM clientes WHERE id = ?', [cliente_id]);
    if (!c) throw new Error('Cliente no encontrado');
    const m = entero(monto, 'Monto');
    if (m <= 0) throw new Error('El monto debe ser mayor que cero');
    if (!['efectivo', 'debito', 'credito', 'transferencia'].includes(medio)) throw new Error('Medio de pago no válido');
    const saldo = this.saldoCliente(c.id);
    if (m > saldo) throw new Error(`${c.nombre} debe ${saldo}: el abono no puede ser mayor`);
    const caja = this.cajaAbierta();
    if (medio === 'efectivo' && !caja) throw new Error('Abra la caja para recibir efectivo');
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO abonos (cliente_id, fecha, monto, medio, caja_id, usuario_id, nota) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        c.id,
        ahora(),
        m,
        medio,
        caja ? caja.id : null,
        usuario_id,
        String(nota),
      ]);
      const id = this.ultimoId();
      this.auditar('Abono de cliente', `"${c.nombre}" pagó ${m} en ${medio}`, usuario_id);
      return { id, saldo: this.saldoCliente(c.id) };
    });
  }

  cuentasPorCobrar() {
    return this.todos('SELECT * FROM clientes ORDER BY nombre')
      .map((c) => ({ ...c, saldo: this.saldoCliente(c.id) }))
      .filter((c) => c.saldo !== 0)
      .sort((a, b) => b.saldo - a.saldo);
  }

  // ---------- proveedores y órdenes de compra ----------
  listarProveedores(texto = '', { incluirInactivos = false } = {}) {
    const t = String(texto || '').trim();
    const like = `%${t.replace(/[%_]/g, (c) => '\\' + c)}%`;
    return this.todos(
      `SELECT pv.*, (SELECT COUNT(*) FROM ordenes_compra o WHERE o.proveedor_id = pv.id AND o.estado IN ('pendiente','parcial')) AS ordenes_abiertas
       FROM proveedores pv WHERE ${incluirInactivos ? '1=1' : 'activo = 1'}
       ${t ? "AND (nombre LIKE ? ESCAPE '\\' OR rut LIKE ? ESCAPE '\\')" : ''} ORDER BY nombre`,
      t ? [like, like] : []
    );
  }

  guardarProveedor(datos) {
    const nombre = String(datos.nombre || '').trim();
    if (!nombre) throw new Error('El proveedor necesita un nombre');
    const rut = String(datos.rut || '').trim();
    if (rut) {
      const otro = this.uno('SELECT id FROM proveedores WHERE rut = ?', [rut]);
      if (otro && otro.id !== Number(datos.id || 0)) throw new Error(`Ya existe un proveedor con RUT ${rut}`);
    }
    const campos = [nombre, rut, String(datos.contacto || ''), String(datos.telefono || ''), String(datos.email || ''), String(datos.direccion || ''), String(datos.notas || ''), datos.activo === undefined ? 1 : datos.activo ? 1 : 0];
    return this.transaccion(() => {
      if (datos.id) {
        this.ejecutar('UPDATE proveedores SET nombre=?, rut=?, contacto=?, telefono=?, email=?, direccion=?, notas=?, activo=? WHERE id=?', [...campos, Number(datos.id)]);
        return this.uno('SELECT * FROM proveedores WHERE id = ?', [Number(datos.id)]);
      }
      this.ejecutar('INSERT INTO proveedores (nombre, rut, contacto, telefono, email, direccion, notas, activo, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [...campos, ahora()]);
      return this.uno('SELECT * FROM proveedores WHERE id = ?', [this.ultimoId()]);
    });
  }

  fichaProveedor(id) {
    const pv = this.uno('SELECT * FROM proveedores WHERE id = ?', [id]);
    if (!pv) throw new Error('Proveedor no encontrado');
    pv.precios = this.todos(
      `SELECT pp.*, p.nombre, p.variante, p.codigo, p.costo AS costo_actual FROM proveedor_precios pp
       JOIN productos p ON p.id = pp.producto_id WHERE pp.proveedor_id = ? ORDER BY p.nombre, p.variante`,
      [id]
    );
    pv.ordenes = this.listarOrdenes({ proveedor_id: id });
    pv.totalComprado = this.uno(
      `SELECT COALESCE(SUM(i.recibido * i.costo), 0) AS t FROM oc_items i JOIN ordenes_compra o ON o.id = i.oc_id
       WHERE o.proveedor_id = ? AND o.estado <> 'anulada'`,
      [id]
    ).t;
    return pv;
  }

  _precioProveedor(proveedorId, productoId, costo) {
    this.ejecutar('INSERT OR REPLACE INTO proveedor_precios (proveedor_id, producto_id, costo, fecha) VALUES (?, ?, ?, ?)', [
      proveedorId,
      productoId,
      costo,
      ahora(),
    ]);
  }

  crearOrden({ proveedor_id, bodega_id = null, items, nota = '', usuario_id = null }) {
    const pv = this.uno('SELECT * FROM proveedores WHERE id = ? AND activo = 1', [proveedor_id]);
    if (!pv) throw new Error('Elija el proveedor');
    const bodega = this._bodega(bodega_id);
    if (!Array.isArray(items) || !items.length) throw new Error('Agregue al menos un producto');
    const lineas = items.map((it) => {
      const p = this.productoPorId(it.producto_id);
      if (!p) throw new Error('Producto no encontrado');
      const cantidad = numero(it.cantidad, 'Cantidad');
      if (cantidad <= 0) throw new Error('Las cantidades deben ser mayores que cero');
      const costo = entero(it.costo ?? p.costo, 'Costo');
      return { p, cantidad, costo };
    });
    return this.transaccion(() => {
      this.ejecutar(
        "INSERT INTO ordenes_compra (proveedor_id, fecha, estado, bodega_id, nota, usuario_id) VALUES (?, ?, 'pendiente', ?, ?, ?)",
        [pv.id, ahora(), bodega.id, String(nota), usuario_id]
      );
      const id = this.ultimoId();
      for (const l of lineas) {
        this.ejecutar('INSERT INTO oc_items (oc_id, producto_id, nombre, cantidad, costo, recibido) VALUES (?, ?, ?, ?, ?, 0)', [
          id,
          l.p.id,
          nombreCompleto(l.p),
          l.cantidad,
          l.costo,
        ]);
      }
      return this.obtenerOrden(id);
    });
  }

  listarOrdenes({ estado = '', proveedor_id = null } = {}) {
    const filtros = [];
    const params = [];
    if (estado === 'abiertas') filtros.push("o.estado IN ('pendiente','parcial')");
    else if (estado) {
      filtros.push('o.estado = ?');
      params.push(estado);
    }
    if (proveedor_id) {
      filtros.push('o.proveedor_id = ?');
      params.push(proveedor_id);
    }
    return this.todos(
      `SELECT o.*, pv.nombre AS proveedor, b.nombre AS bodega,
              (SELECT COALESCE(SUM(cantidad * costo), 0) FROM oc_items i WHERE i.oc_id = o.id) AS total,
              (SELECT COUNT(*) FROM oc_items i WHERE i.oc_id = o.id) AS productos
       FROM ordenes_compra o JOIN proveedores pv ON pv.id = o.proveedor_id JOIN bodegas b ON b.id = o.bodega_id
       ${filtros.length ? 'WHERE ' + filtros.join(' AND ') : ''} ORDER BY o.id DESC LIMIT 200`,
      params
    );
  }

  obtenerOrden(id) {
    const o = this.listarOrdenes().find((x) => x.id === id) || this.uno('SELECT * FROM ordenes_compra WHERE id = ?', [id]);
    if (!o) throw new Error('Orden de compra no encontrada');
    const full = this.todos(
      `SELECT o.*, pv.nombre AS proveedor, pv.rut AS proveedor_rut, pv.telefono AS proveedor_telefono, pv.email AS proveedor_email,
              b.nombre AS bodega
       FROM ordenes_compra o JOIN proveedores pv ON pv.id = o.proveedor_id JOIN bodegas b ON b.id = o.bodega_id WHERE o.id = ?`,
      [id]
    )[0];
    full.items = this.todos(
      `SELECT i.*, p.codigo, p.unidad FROM oc_items i LEFT JOIN productos p ON p.id = i.producto_id WHERE i.oc_id = ? ORDER BY i.id`,
      [id]
    );
    full.total = full.items.reduce((s, i) => s + Math.round(i.cantidad * i.costo), 0);
    full.recepciones = this.todos('SELECT * FROM recepciones WHERE oc_id = ? ORDER BY id', [id]);
    return full;
  }

  // Recepción: lo que realmente llegó. Suma stock en la bodega de la orden y actualiza costos.
  recibirOrden({ oc_id, items, referencia = '', usuario_id = null }) {
    const o = this.obtenerOrden(oc_id);
    if (!['pendiente', 'parcial'].includes(o.estado)) throw new Error('La orden no está pendiente');
    const lineas = (items || []).filter((it) => Number(it.cantidad) > 0);
    if (!lineas.length) throw new Error('Escriba las cantidades que llegaron');
    return this.transaccion(() => {
      this.ejecutar('INSERT INTO recepciones (oc_id, fecha, referencia, usuario_id) VALUES (?, ?, ?, ?)', [
        o.id,
        ahora(),
        String(referencia),
        usuario_id,
      ]);
      const recId = this.ultimoId();
      for (const it of lineas) {
        const oi = o.items.find((x) => x.producto_id === Number(it.producto_id));
        if (!oi) throw new Error('Ese producto no está en la orden');
        const cantidad = numero(it.cantidad, 'Cantidad');
        if (cantidad <= 0) throw new Error('Las cantidades recibidas deben ser mayores que cero');
        const costo = it.costo === undefined || it.costo === '' || it.costo === null ? oi.costo : entero(it.costo, 'Costo');
        if (costo < 0) throw new Error('El costo no puede ser negativo');
        this._costoAlRecibir(oi.producto_id, cantidad, costo);
        this._mover(oi.producto_id, 'entrada', cantidad, `OC-${o.id}${referencia ? ` ${referencia}` : ''}`, `Recepción ${recId}`, {
          bodegaId: o.bodega_id,
          usuarioId: usuario_id,
        });
        this.ejecutar('UPDATE oc_items SET recibido = recibido + ?, costo = ? WHERE oc_id = ? AND producto_id = ?', [cantidad, costo, o.id, oi.producto_id]);
        this._precioProveedor(o.proveedor_id, oi.producto_id, costo);
        if (it.vence) {
          this.ejecutar('UPDATE productos SET vence = ? WHERE id = ? AND (vence IS NULL OR vence > ?)', [String(it.vence), oi.producto_id, String(it.vence)]);
        }
      }
      const pendiente = this.uno('SELECT COUNT(*) AS n FROM oc_items WHERE oc_id = ? AND recibido < cantidad', [o.id]).n;
      this.ejecutar('UPDATE ordenes_compra SET estado = ? WHERE id = ?', [pendiente ? 'parcial' : 'recibida', o.id]);
      return this.obtenerOrden(o.id);
    });
  }

  // Cierra una orden parcial (lo que falta ya no llegará) o anula una pendiente.
  cerrarOrden(id, { anular = false } = {}) {
    const o = this.obtenerOrden(id);
    if (!['pendiente', 'parcial'].includes(o.estado)) throw new Error('La orden no está abierta');
    if (anular && o.estado !== 'pendiente') throw new Error('Solo se puede anular una orden que no ha recibido nada');
    this.transaccion(() => this.ejecutar('UPDATE ordenes_compra SET estado = ? WHERE id = ?', [anular ? 'anulada' : 'recibida', id]));
    return this.obtenerOrden(id);
  }

  // Lo que ya está pedido y no ha llegado (órdenes pendientes o parciales), por producto.
  _pedidoPendiente(productoId) {
    return this.uno(
      `SELECT COALESCE(SUM(i.cantidad - i.recibido), 0) AS n FROM oc_items i JOIN ordenes_compra o ON o.id = i.oc_id
       WHERE i.producto_id = ? AND o.estado IN ('pendiente', 'parcial') AND i.cantidad > i.recibido`,
      [productoId]
    ).n;
  }

  // Lista de compras por proveedor: lo que está en su stock mínimo o bajo él, menos lo que ya está pedido.
  // Cada producto va a su proveedor habitual (ficha del producto) o, si no tiene, al último que se lo vendió.
  sugeridoPorProveedor() {
    const grupos = new Map();
    for (const p of this.sugeridoCompra()) {
      const pendiente = this._pedidoPendiente(p.id);
      const pedir = Math.max(0, Math.round((p.pedir - pendiente) * 1000) / 1000);
      if (pedir <= 0) continue;
      let pp = null;
      if (p.proveedor_id) {
        pp = this.uno(
          `SELECT pv.id AS proveedor_id, pv.nombre, (SELECT costo FROM proveedor_precios WHERE proveedor_id = pv.id AND producto_id = ?) AS costo
           FROM proveedores pv WHERE pv.id = ? AND pv.activo = 1`,
          [p.id, p.proveedor_id]
        );
      }
      if (!pp) {
        pp = this.uno(
          `SELECT pp.proveedor_id, pp.costo, pv.nombre FROM proveedor_precios pp JOIN proveedores pv ON pv.id = pp.proveedor_id
           WHERE pp.producto_id = ? AND pv.activo = 1 ORDER BY pp.fecha DESC LIMIT 1`,
          [p.id]
        );
      }
      const clave = pp ? pp.proveedor_id : 0;
      if (!grupos.has(clave)) grupos.set(clave, { proveedor_id: clave || null, proveedor: pp ? pp.nombre : '(sin proveedor)', items: [] });
      const costo = pp && pp.costo ? pp.costo : p.costo;
      grupos.get(clave).items.push({ ...p, pedir, ya_pedido: pendiente, costo, costo_estimado: Math.round(pedir * costo) });
    }
    // Los productos sin proveedor quedan al final.
    return [...grupos.values()].sort((x, y) => (x.proveedor_id ? 0 : 1) - (y.proveedor_id ? 0 : 1) || x.proveedor.localeCompare(y.proveedor));
  }

  // Lista de compras automática: crea una orden de compra pendiente por proveedor con lo que falta.
  // No repite lo que ya está pedido. Los productos sin proveedor se informan para asignarlo.
  crearPedidosAutomaticos({ bodega_id = null, usuario_id = null } = {}) {
    const grupos = this.sugeridoPorProveedor();
    const conProveedor = grupos.filter((g) => g.proveedor_id);
    const sinProveedor = grupos.filter((g) => !g.proveedor_id).flatMap((g) => g.items);
    const ordenes = this.transaccion(() => {
      const creadas = conProveedor.map((g) =>
        this.crearOrden({
          proveedor_id: g.proveedor_id,
          bodega_id,
          usuario_id,
          nota: 'Pedido automático según stock mínimo',
          items: g.items.map((p) => ({ producto_id: p.id, cantidad: p.unidad === 'un' ? Math.ceil(p.pedir) : p.pedir, costo: p.costo })),
        })
      );
      if (creadas.length) this.auditar('Pedidos automáticos', `${creadas.length} órdenes: ${creadas.map((o) => `OC-${o.id} ${o.proveedor}`).join(', ')}`, usuario_id);
      return creadas;
    });
    return { ordenes, sinProveedor };
  }

  // Texto de una orden de compra para mandarla al proveedor (WhatsApp o correo).
  textoOrden(id) {
    const o = this.obtenerOrden(id);
    const cfg = this.obtenerConfig();
    const lineas = o.items
      .filter((i) => i.cantidad > i.recibido)
      .map((i) => `- ${i.nombre}${i.codigo ? ` (${i.codigo})` : ''}: ${Math.round((i.cantidad - i.recibido) * 1000) / 1000} ${i.unidad || 'un'}`);
    return [
      `Pedido de ${cfg.nombre_negocio || 'nuestro negocio'} (orden N° ${o.id}, ${o.fecha.slice(0, 10).split('-').reverse().join('-')})`,
      '',
      ...lineas,
      '',
      cfg.direccion ? `Entregar en: ${cfg.direccion}` : '',
      'Gracias.',
    ].filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n');
  }

  // Resumen del día para enviarlo al cerrar la caja: lo vendido y lo que falta reponer.
  resumenDiario(cajaId = null) {
    const fmt = (n) => '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const cfg = this.obtenerConfig();
    const caja = cajaId ? this.uno('SELECT * FROM cajas WHERE id = ?', [cajaId]) : this.uno('SELECT * FROM cajas ORDER BY id DESC LIMIT 1');
    const dia = (caja ? caja.cierre || caja.apertura : ahora()).slice(0, 10);
    const d = this.ventasDelDia(dia);
    const nombres = { efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito', transferencia: 'Transferencia', vale: 'Vales', cuenta: 'Fiado' };
    const medios = Object.entries(d.porMedio).filter(([, v]) => v.total).map(([m, v]) => `  ${nombres[m] || m}: ${fmt(v.total)} (${v.cantidad})`);
    const top = d.productos.slice(0, 5).map((p) => `  ${p.nombre}: ${Math.round(p.cantidad * 1000) / 1000}`);
    const cajas = this.todos("SELECT id FROM cajas WHERE substr(COALESCE(cierre, apertura), 1, 10) = ? AND cierre IS NOT NULL ORDER BY id", [dia]);
    const cierres = cajas.map((c) => {
      const r = this.resumenCaja(c.id);
      return `  Caja N° ${c.id} (${r.caja.nombre_cierre || 'sin usuario'}): ${fmt(r.totalVentas)}, diferencia ${r.diferencia === null ? '-' : fmt(r.diferencia)}`;
    });
    const grupos = this.sugeridoPorProveedor();
    const reponer = grupos.flatMap((g) => [`  ${g.proveedor}:`, ...g.items.map((p) => `    - ${nombreCompleto(p)}: quedan ${Math.round(p.stock * 1000) / 1000}, pedir ${p.pedir}`)]);
    const asunto = `${cfg.nombre_negocio || 'CajaLuz'}: resumen del ${dia.split('-').reverse().join('-')} - ${fmt(d.totalNeto)}`;
    const texto = [
      `Resumen del día ${dia.split('-').reverse().join('-')} - ${cfg.nombre_negocio || 'CajaLuz'}`,
      '',
      `Venta neta: ${fmt(d.totalNeto)} en ${d.cantidadVentas} ventas`,
      `IVA incluido: ${fmt(d.iva.iva)}`,
      ...medios,
      d.anuladas.cantidad ? `Anuladas: ${d.anuladas.cantidad} (${fmt(d.anuladas.total)})` : '',
      d.devoluciones.cantidad ? `Devoluciones: ${d.devoluciones.cantidad} (${fmt(d.devoluciones.total)})` : '',
      '',
      cierres.length ? 'Cierres de caja:' : '',
      ...cierres,
      '',
      top.length ? 'Lo más vendido:' : '',
      ...top,
      '',
      reponer.length ? 'Falta reponer:' : 'No hay productos bajo el stock mínimo.',
      ...reponer,
    ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n').trim();
    return { dia, asunto, texto, totalNeto: d.totalNeto, porReponer: grupos.reduce((s, g) => s + g.items.length, 0) };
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
    // Cada usuario con su PIN: si se repitiera, la autorización (que pide solo el PIN) no sabría de quién es.
    if (nuevoPin && this.todos('SELECT * FROM usuarios WHERE activo = 1 AND id <> ?', [uid || 0]).some((u) => this._pinCorrecto(u, nuevoPin))) {
      throw new Error('Ese PIN ya lo usa otro usuario: elija otro');
    }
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
      const desc = `"${n}" (${NOMBRE_ROL[rol]}${act ? '' : ', inactivo'})${nuevoPin && uid ? ', PIN cambiado' : ''}`;
      this.auditar(uid ? 'Usuario modificado' : 'Usuario creado', desc);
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

  // Los precios incluyen IVA: separa el neto y el IVA de un monto.
  desglosarIVA(monto) {
    const tasa = Number(this.obtenerConfig().tasa_iva);
    const t = Number.isFinite(tasa) && tasa >= 0 ? tasa : 19;
    const neto = Math.round(monto / (1 + t / 100));
    return { tasa: t, neto, iva: monto - neto };
  }

  // Kardex: movimientos de un producto con su valor a costo, para un período.
  reporteKardex(productoId, desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    const p = this.productoPorId(productoId);
    if (!p) throw new Error('Producto no encontrado');
    return this.todos(
      `SELECT m.fecha, m.tipo, m.referencia, m.nota, m.cantidad, m.stock_resultante, b.nombre AS bodega, u.nombre AS usuario,
              COALESCE(m.costo, ?) AS costo, ROUND(m.cantidad * COALESCE(m.costo, ?)) AS valor
       FROM movimientos m LEFT JOIN bodegas b ON b.id = m.bodega_id LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.producto_id = ? AND m.fecha BETWEEN ? AND ? ORDER BY m.id`,
      [p.costo, p.costo, p.id, a, b]
    );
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
    const dias = this.todos(
      `SELECT substr(fecha, 1, 10) AS dia, COUNT(*) AS ventas, SUM(total) AS total, SUM(descuento) AS descuentos
       FROM ventas WHERE anulada = 0 AND fecha BETWEEN ? AND ? GROUP BY dia ORDER BY dia`,
      [a, b]
    );
    const pagos = this.todos(
      `SELECT substr(v.fecha, 1, 10) AS dia, p.medio, SUM(p.monto) AS total FROM venta_pagos p JOIN ventas v ON v.id = p.venta_id
       WHERE v.anulada = 0 AND v.fecha BETWEEN ? AND ? GROUP BY dia, p.medio`,
      [a, b]
    );
    const devs = this.todos(
      'SELECT substr(fecha, 1, 10) AS dia, SUM(total) AS total FROM devoluciones WHERE fecha BETWEEN ? AND ? GROUP BY dia',
      [a, b]
    );
    return dias.map((d) => {
      const f = { ...d };
      for (const m of MEDIOS_PAGO) f[m] = 0;
      for (const p of pagos.filter((x) => x.dia === d.dia)) f[p.medio] = p.total;
      f.devoluciones = (devs.find((x) => x.dia === d.dia) || {}).total || 0;
      f.neto = f.total - f.devoluciones;
      const iva = this.desglosarIVA(f.neto);
      f.neto_sin_iva = iva.neto;
      f.iva = iva.iva;
      return f;
    });
  }

  // Ventas agrupadas por semana o mes: "AAAA-MM" o "AAAA-Sxx".
  reporteVentasPorPeriodo(desde, hasta, periodo = 'mes') {
    const [a, b] = this._rango(desde, hasta);
    const expr = periodo === 'semana' ? "strftime('%Y-S%W', fecha)" : "substr(fecha, 1, 7)";
    return this.todos(
      `SELECT ${expr} AS periodo, MIN(substr(fecha,1,10)) AS desde, MAX(substr(fecha,1,10)) AS hasta,
              COUNT(*) AS ventas, SUM(total) AS total, ROUND(AVG(total)) AS promedio
       FROM ventas WHERE anulada = 0 AND fecha BETWEEN ? AND ? GROUP BY periodo ORDER BY periodo`,
      [a, b]
    );
  }

  // Ranking: todos los productos activos, incluso los que no se vendieron (los menos vendidos).
  reporteRanking(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT p.id, p.codigo, p.nombre, p.variante, p.categoria, p.stock, p.unidad,
              COALESCE(x.cantidad, 0) AS cantidad, COALESCE(x.total, 0) AS total, COALESCE(x.ganancia, 0) AS ganancia
       FROM productos p LEFT JOIN (
         SELECT i.producto_id, SUM(i.cantidad) AS cantidad, SUM(i.subtotal) AS total,
                SUM(i.subtotal - i.cantidad * COALESCE(i.costo, pr.costo, 0)) AS ganancia
         FROM venta_items i JOIN ventas v ON v.id = i.venta_id LEFT JOIN productos pr ON pr.id = i.producto_id
         WHERE v.anulada = 0 AND v.fecha BETWEEN ? AND ? GROUP BY i.producto_id
       ) x ON x.producto_id = p.id
       WHERE p.activo = 1 ORDER BY cantidad DESC, total DESC, p.nombre`,
      [a, b]
    );
  }

  // Margen por categoría, con el costo guardado en cada venta.
  reporteMargenCategoria(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT COALESCE(NULLIF(p.categoria, ''), '(sin categoría)') AS categoria,
              SUM(i.cantidad) AS cantidad, SUM(i.subtotal) AS total,
              SUM(i.cantidad * COALESCE(i.costo, p.costo, 0)) AS costo,
              SUM(i.subtotal - i.cantidad * COALESCE(i.costo, p.costo, 0)) AS ganancia
       FROM venta_items i JOIN ventas v ON v.id = i.venta_id LEFT JOIN productos p ON p.id = i.producto_id
       WHERE v.anulada = 0 AND v.fecha BETWEEN ? AND ? GROUP BY 1 ORDER BY ganancia DESC`,
      [a, b]
    ).map((f) => ({ ...f, margen: f.total ? Math.round((f.ganancia / f.total) * 1000) / 10 : 0 }));
  }

  // Rotación: cuántas veces se vendió el stock en el período y para cuántos días alcanza.
  reporteRotacion(desde, hasta) {
    const dias = Math.max(1, Math.round((new Date(`${hasta}T12:00:00`) - new Date(`${desde}T12:00:00`)) / 86400000) + 1);
    return this.reporteRanking(desde, hasta).map((p) => {
      const diario = p.cantidad / dias;
      return {
        ...p,
        rotacion: p.stock > 0 ? Math.round((p.cantidad / p.stock) * 100) / 100 : null,
        dias_stock: diario > 0 ? Math.round(Math.max(p.stock, 0) / diario) : null,
      };
    }).sort((x, y) => (y.rotacion ?? -1) - (x.rotacion ?? -1));
  }

  reporteVentasPorCajero(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT COALESCE(u.nombre, '(sin usuario)') AS cajero, COUNT(*) AS ventas, SUM(v.total) AS total,
              ROUND(AVG(v.total)) AS promedio, SUM(v.descuento) AS descuentos,
              (SELECT COUNT(*) FROM ventas x WHERE x.usuario_id IS v.usuario_id AND x.anulada = 1 AND x.fecha BETWEEN ? AND ?) AS anuladas
       FROM ventas v LEFT JOIN usuarios u ON u.id = v.usuario_id
       WHERE v.anulada = 0 AND v.fecha BETWEEN ? AND ? GROUP BY v.usuario_id ORDER BY total DESC`,
      [a, b, a, b]
    );
  }

  reporteMermas(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT m.fecha, p.nombre, p.variante, m.referencia AS motivo, m.nota, -m.cantidad AS cantidad,
              ROUND(-m.cantidad * COALESCE(m.costo, p.costo)) AS valor, b.nombre AS bodega, u.nombre AS usuario
       FROM movimientos m JOIN productos p ON p.id = m.producto_id LEFT JOIN bodegas b ON b.id = m.bodega_id
       LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.tipo = 'merma' AND m.fecha BETWEEN ? AND ? ORDER BY m.fecha DESC`,
      [a, b]
    );
  }

  reporteDevoluciones(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this._devoluciones('d.fecha BETWEEN ? AND ?', [a, b]).lista;
  }

  reporteVentasPorProducto(desde, hasta) {
    const [a, b] = this._rango(desde, hasta);
    return this.todos(
      `SELECT i.producto_id, i.codigo, i.nombre,
              SUM(i.cantidad) AS cantidad,
              SUM(i.subtotal) AS total,
              SUM(i.subtotal - i.cantidad * COALESCE(i.costo, p.costo, 0)) AS ganancia_estimada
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

module.exports = { BaseDatos, DatosDanados, tomarBloqueo, descomprimirRespaldo, MEDIOS_PAGO, MEDIOS_DEVOLUCION, TIPOS_PROMO, ROLES, NOMBRE_ROL, UNIDADES, MOTIVOS_MERMA, ahora };
