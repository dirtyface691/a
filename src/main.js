'use strict';
// Proceso principal de CajaLuz (Electron): ventana, base de datos, impresión y respaldos.

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { BaseDatos, tomarBloqueo, ahora, descomprimirRespaldo } = require('./db');

// Fechas, números y menús en español de Chile.
app.commandLine.appendSwitch('lang', 'es-CL');

let ventana = null;
let bd = null;
// Usuario que ingresó con su PIN. Los permisos se revisan aquí, no en la pantalla.
let sesion = null;
// Bloqueo del archivo de datos (para que dos computadores no lo usen a la vez).
let bloqueo = null;

// Registro de errores inesperados, para poder revisar qué pasó.
function registrarError(origen, e) {
  try {
    const linea = `[${new Date().toISOString()}] ${origen}: ${e && e.stack ? e.stack : e}\n`;
    const archivo = path.join(carpetaDatos(), 'errores.log');
    fs.mkdirSync(path.dirname(archivo), { recursive: true });
    if (fs.existsSync(archivo) && fs.statSync(archivo).size > 2 * 1024 * 1024) fs.renameSync(archivo, archivo + '.1');
    fs.appendFileSync(archivo, linea);
  } catch {
    /* no hay dónde anotar */
  }
}
process.on('uncaughtException', (e) => registrarError('uncaughtException', e));
process.on('unhandledRejection', (e) => registrarError('unhandledRejection', e));

// Solo una ventana del programa a la vez: si ya está abierto, se trae al frente.
const tieneElBloqueo = app.requestSingleInstanceLock();
if (!tieneElBloqueo) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (ventana) {
      if (ventana.isMinimized()) ventana.restore();
      ventana.focus();
    }
  });
}

function carpetaDatos() {
  // Permite usar otra carpeta para pruebas: CAJALUZ_DATOS=C:\pruebas
  return process.env.CAJALUZ_DATOS || path.join(app.getPath('documents'), 'CajaLuz');
}

function carpetaRespaldos() {
  const cfg = bd ? bd.obtenerConfig() : {};
  return cfg.carpeta_respaldos || path.join(carpetaDatos(), 'Respaldos');
}

function marcaDeTiempo() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Respaldos: CajaLuz_<fecha>_<motivo>.db.gz (comprimidos, desde 2.3) o .db (versiones anteriores).
const ES_RESPALDO = /^CajaLuz_.*\.db(\.gz)?$/;

function borrarAntiguos(carpeta, guardar) {
  const lista = fs
    .readdirSync(carpeta)
    .filter((f) => ES_RESPALDO.test(f))
    .sort();
  for (const viejo of lista.slice(0, Math.max(0, lista.length - guardar))) {
    fs.unlinkSync(path.join(carpeta, viejo));
  }
}

// Copia un archivo y revisa que la copia quedó completa (un pendrive lleno o desconectado deja copias cortadas).
function copiarVerificando(origen, destino) {
  fs.copyFileSync(origen, destino);
  const a = fs.statSync(origen).size;
  const b = fs.statSync(destino).size;
  if (a !== b) {
    try {
      fs.unlinkSync(destino);
    } catch {
      /* nada */
    }
    throw new Error(`La copia en ${destino} quedó incompleta`);
  }
}

// Busca el respaldo más reciente (para recuperar datos dañados).
function respaldosDisponibles() {
  const carpetas = [carpetaRespaldos(), path.join(carpetaRespaldos(), 'Automaticos')];
  const lista = [];
  for (const c of carpetas) {
    try {
      for (const f of fs.readdirSync(c)) {
        if (ES_RESPALDO.test(f)) lista.push(path.join(c, f));
      }
    } catch {
      /* la carpeta no existe */
    }
  }
  return lista.sort((x, y) => fs.statSync(y).mtimeMs - fs.statSync(x).mtimeMs);
}

// Copia la base de datos a la carpeta de respaldos y borra los más antiguos.
// Si hay una carpeta extra (pendrive, OneDrive, Google Drive), también deja una copia ahí.
function respaldar(motivo, destino) {
  if (!bd) return null;
  bd.guardar();
  const cfg = bd.obtenerConfig();
  const guardar = Math.max(5, Number(cfg.respaldos_a_guardar) || 60);
  const nombre = `CajaLuz_${marcaDeTiempo()}_${motivo}.db.gz`;
  if (destino) {
    fs.mkdirSync(destino, { recursive: true });
    return bd.copiaComprimida(path.join(destino, nombre));
  }
  // Los respaldos periódicos van aparte para no desplazar a los de apertura y cierre.
  const carpeta = motivo === 'auto' ? path.join(carpetaRespaldos(), 'Automaticos') : carpetaRespaldos();
  fs.mkdirSync(carpeta, { recursive: true });
  const archivo = path.join(carpeta, nombre);
  bd.copiaComprimida(archivo);
  borrarAntiguos(carpeta, motivo === 'auto' ? 48 : guardar);
  if (cfg.carpeta_respaldo_extra && motivo !== 'auto') {
    try {
      fs.mkdirSync(cfg.carpeta_respaldo_extra, { recursive: true });
      copiarVerificando(archivo, path.join(cfg.carpeta_respaldo_extra, nombre));
      borrarAntiguos(cfg.carpeta_respaldo_extra, guardar);
      bd.guardarEstado('respaldo_extra', { fecha: ahora(), carpeta: cfg.carpeta_respaldo_extra, error: '' });
    } catch (e) {
      // Antes este error quedaba escondido: ahora la pantalla avisa que la copia externa no se está haciendo.
      const previo = bd.leerEstado('respaldo_extra', {}) || {};
      bd.guardarEstado('respaldo_extra', { ...previo, carpeta: cfg.carpeta_respaldo_extra, error: e.message, fallo: ahora() });
      registrarError('respaldo extra', e);
    }
  }
  return archivo;
}

// Cada 15 segundos: si un guardado falló (disco lleno, pendrive, antivirus), se reintenta.
// Cada minuto se renueva el bloqueo de los datos.
setInterval(() => {
  if (bd && bd.pendienteGuardar) {
    const e = bd.estadoGuardado();
    if (e.pendiente) registrarError('guardar', e.error);
  }
}, 15000);
setInterval(() => {
  if (bloqueo) bloqueo.renovar();
}, 60000);

// Respaldo automático cada cierto tiempo mientras el programa está abierto.
let ultimoAuto = Date.now();
setInterval(() => {
  if (!bd) return;
  const minutos = Number(bd.obtenerConfig().respaldo_cada_minutos) || 0;
  if (minutos <= 0 || Date.now() - ultimoAuto < minutos * 60000) return;
  ultimoAuto = Date.now();
  try {
    respaldar('auto');
  } catch (e) {
    console.error('Respaldo automático:', e.message);
  }
}, 60000);

// Funciones de la base de datos que la pantalla puede usar, según el rol.
// Cajero: vende, abre y cierra la caja y ve lo vendido hoy.
// Bodeguero: stock, bodegas, tomas de inventario y recepción de compras.
// Administrador: todo.
const LECTURA_PRODUCTOS = ['obtenerConfig', 'buscarProductos', 'productoPorCodigo', 'productoPorId', 'categorias'];
const DEL_CAJERO = new Set([
  ...LECTURA_PRODUCTOS, 'productosParaVenta', 'calcularVenta',
  'cajaAbierta', 'resumenCaja', 'ventasDeCaja', 'obtenerVenta', 'ventasDelDia', 'buscarVentas', 'obtenerDevolucion',
  'movimientoCaja', 'consultarVale',
]);
const DEL_BODEGUERO = new Set([
  ...LECTURA_PRODUCTOS, 'movimientosProducto',
  'listarBodegas', 'stockPorBodega', 'bodegaVenta', 'entradaMercaderia', 'ajustarStock', 'trasladar', 'registrarMerma',
  'iniciarToma', 'tomasRecientes', 'obtenerToma', 'registrarConteo', 'cerrarToma', 'cancelarToma',
  'alertas', 'sugeridoCompra', 'reporteStockBajo',
  'listarProveedores', 'listarOrdenes', 'obtenerOrden', 'recibirOrden',
]);
const DEL_ADMIN = new Set([
  ...DEL_CAJERO, ...DEL_BODEGUERO,
  'guardarConfig', 'guardarProducto', 'cajasRecientes',
  'reporteVentasPorDia', 'reporteVentasPorProducto', 'reporteInventario', 'reporteVentasPorPeriodo', 'reporteRanking',
  'reporteMargenCategoria', 'reporteRotacion', 'reporteVentasPorCajero', 'reporteMermas', 'reporteDevoluciones',
  'listarUsuarios', 'guardarUsuario', 'guardarBodega',
  'listarPromociones', 'guardarPromocion',
  'guardarProveedor', 'fichaProveedor', 'crearOrden', 'cerrarOrden', 'sugeridoPorProveedor',
  'reporteAuditoria', 'reporteKardex', 'verificarIntegridad', 'repararIntegridad', 'desglosarIVA',
  'crearPedidosAutomaticos', 'textoOrden', 'resumenDiario',
]);
const PERMISOS = { admin: DEL_ADMIN, cajero: DEL_CAJERO, bodeguero: DEL_BODEGUERO };

// Operaciones que quedan registradas con el usuario que las hizo (su primer argumento es un objeto).
const CON_USUARIO = new Set([
  'entradaMercaderia', 'ajustarStock', 'trasladar', 'registrarMerma', 'iniciarToma',
  'movimientoCaja', 'crearOrden', 'recibirOrden', 'crearPedidosAutomaticos',
]);

function exigirRol(...roles) {
  exigirSesion();
  if (!roles.includes(sesion.rol)) throw new Error('Su usuario no tiene permiso para esto');
}

function esAdmin() {
  return !!sesion && sesion.rol === 'admin';
}

function exigirSesion() {
  if (!sesion) throw new Error('Debe ingresar con su usuario');
}

// El cajero no ve los costos de los productos (tampoco dentro de una venta o su detalle).
function sinCosto(valor) {
  if (Array.isArray(valor)) return valor.map(sinCosto);
  if (valor && typeof valor === 'object') {
    const limpio = {};
    for (const [k, v] of Object.entries(valor)) {
      if (k === 'costo' || k === 'costo_estimado' || k === 'ganancia' || k === 'valor_costo') continue;
      limpio[k] = v && typeof v === 'object' ? sinCosto(v) : v;
    }
    return limpio;
  }
  return valor;
}

// Cierre ciego: con la caja abierta, el cajero no ve cuánto efectivo debería haber; cuenta primero
// y la diferencia aparece recién al cerrar.
function cierreCiego(r) {
  if (!r || !r.caja || r.caja.cierre) return r;
  const { efectivoEsperado, diferencia, ...resto } = r;
  return { ...resto, ciego: true };
}

function hoy() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// La clave del correo nunca sale hacia la pantalla ni se puede escribir desde ella.
function sinSecretos(valor) {
  if (valor && typeof valor === 'object' && 'smtp_clave_cifrada' in valor) {
    const { smtp_clave_cifrada: c, ...resto } = valor;
    return { ...resto, smtp_clave_guardada: c ? '1' : '0' };
  }
  return valor;
}

function responder(fn) {
  // Lo que se haga en esta llamada queda en la auditoría a nombre del usuario que ingresó.
  if (bd) bd.usuarioActual = sesion ? sesion.id : null;
  try {
    return { ok: true, valor: fn() };
  } catch (e) {
    // Los avisos normales ("PIN incorrecto", "No hay stock") son Error; lo demás es un fallo del programa.
    if (!(e instanceof Error) || e.constructor !== Error) registrarError('operación', e);
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

// Estado del guardado en disco: la pantalla muestra un aviso si hay datos sin guardar.
ipcMain.handle('estadoDatos', () => {
  if (!bd) return { pendiente: false, error: '' };
  const r = bd.estadoGuardado();
  // Copia externa (pendrive, OneDrive): se avisa al administrador si falló o si pasó más de un día sin copia.
  const carpeta = bd.obtenerConfig().carpeta_respaldo_extra;
  if (esAdmin() && carpeta) {
    const e = bd.leerEstado('respaldo_extra', {}) || {};
    const ultima = e.carpeta === carpeta && e.fecha ? Date.parse(e.fecha) : 0;
    const vieja = Date.now() - ultima > 26 * 3600 * 1000;
    if ((e.carpeta === carpeta && e.error) || vieja) {
      r.respaldoExtra = {
        carpeta,
        ultima: ultima ? e.fecha : '',
        error: e.carpeta === carpeta ? e.error || '' : '',
      };
    }
  }
  return r;
});

ipcMain.handle('bd', (_e, metodo, args = []) =>
  responder(() => {
    exigirSesion();
    if (!PERMISOS[sesion.rol] || !PERMISOS[sesion.rol].has(metodo)) throw new Error('Su usuario no tiene permiso para esto');
    if (metodo === 'guardarConfig' && args[0] && 'smtp_clave_cifrada' in args[0]) throw new Error('La clave del correo se guarda con su propio botón');
    if (metodo === 'guardarConfig' && args[0] && args[0].whatsapp_resumen) {
      args = [{ ...args[0], whatsapp_resumen: numeroWhatsApp(args[0].whatsapp_resumen) }, ...args.slice(1)];
    }
    if (metodo === 'obtenerConfig' || metodo === 'guardarConfig') return sinSecretos(bd[metodo](...args));
    if (metodo === 'movimientoCaja') {
      // Un retiro de dinero hecho por el cajero necesita el PIN del administrador.
      const datos = args[0] || {};
      const autoriza = datos.tipo === 'egreso' && !esAdmin() ? autorizacion(args[1], true) : null;
      args = [{ ...datos, usuario_id: sesion.id, autoriza_id: autoriza ? autoriza.id : null }];
    } else if (CON_USUARIO.has(metodo)) args = [{ ...(args[0] || {}), usuario_id: sesion.id }, ...args.slice(1)];
    if (metodo === 'cerrarToma') args = [args[0], { usuario_id: sesion.id }];
    if (esAdmin()) return bd[metodo](...args);
    if (sesion.rol === 'cajero') {
      // El cajero solo ve el día de hoy y la caja abierta.
      if (metodo === 'ventasDelDia') args = [hoy()];
      if (metodo === 'resumenCaja' || metodo === 'ventasDeCaja') {
        const abierta = bd.cajaAbierta();
        if (!abierta || Number(args[0]) !== abierta.id) throw new Error('Solo el administrador puede ver cajas anteriores');
      }
      const r = sinCosto(bd[metodo](...args));
      return metodo === 'resumenCaja' ? cierreCiego(r) : r;
    }
    return bd[metodo](...args);
  })
);

// ---------- ingreso de usuarios ----------
// Tras 5 PIN incorrectos seguidos se bloquea el ingreso y las autorizaciones. Cada bloqueo seguido dura más
// (30 s, 1 min, 5 min, 15 min) y queda guardado en los datos: reiniciar el programa no lo borra.
const ESPERAS_PIN = [30, 60, 300, 900];

function estadoPin() {
  return { fallidos: 0, rondas: 0, hasta: 0, ...(bd.leerEstado('intentos_pin', {}) || {}) };
}

function revisarBloqueo() {
  const espera = estadoPin().hasta - Date.now();
  if (espera > 0) {
    const s = Math.ceil(espera / 1000);
    throw new Error(`Demasiados intentos. Espere ${s >= 120 ? `${Math.ceil(s / 60)} minutos` : `${s} segundos`}.`);
  }
}

function registrarIntento(exito) {
  const e = estadoPin();
  if (exito) {
    if (e.fallidos || e.rondas) bd.guardarEstado('intentos_pin', { fallidos: 0, rondas: 0, hasta: 0 });
    return;
  }
  e.fallidos++;
  if (e.fallidos >= 5) {
    const segundos = ESPERAS_PIN[Math.min(e.rondas, ESPERAS_PIN.length - 1)];
    e.fallidos = 0;
    e.rondas++;
    e.hasta = Date.now() + segundos * 1000;
    bd.registrarAuditoria('Bloqueo por PIN incorrecto', `5 PIN incorrectos seguidos: bloqueo de ${segundos} segundos`, sesion && sesion.id);
  }
  bd.guardarEstado('intentos_pin', e);
}

function conPin(fn) {
  revisarBloqueo();
  try {
    const r = fn();
    registrarIntento(!!r);
    return r;
  } catch (e) {
    registrarIntento(false);
    throw e;
  }
}

ipcMain.handle('sesion', () =>
  responder(() => ({ usuario: sesion, hayUsuarios: bd.hayUsuarios() }))
);

ipcMain.handle('usuariosIngreso', () =>
  responder(() => bd.listarUsuarios().map(({ id, nombre, rol }) => ({ id, nombre, rol })))
);

ipcMain.handle('ingresar', (_e, usuarioId, pin) =>
  responder(() => {
    try {
      sesion = conPin(() => bd.verificarPin(usuarioId, pin));
    } catch (e) {
      const u = bd.listarUsuarios().find((x) => x.id === Number(usuarioId));
      bd.registrarAuditoria('PIN incorrecto', u ? `Intento de ingreso de "${u.nombre}"` : 'Usuario desconocido', null);
      throw e;
    }
    bd.registrarAuditoria('Ingreso', `"${sesion.nombre}" entró al programa`, sesion.id);
    return sesion;
  })
);

ipcMain.handle('crearPrimerAdmin', (_e, datos) =>
  responder(() => {
    const u = bd.crearPrimerAdmin(datos);
    sesion = { id: u.id, nombre: u.nombre, rol: u.rol };
    return sesion;
  })
);

ipcMain.handle('salir', () => {
  sesion = null;
  return { ok: true };
});

// ---------- caja y ventas: quedan registradas con el usuario ----------
ipcMain.handle('abrirCaja', (_e, monto) =>
  responder(() => {
    exigirRol('admin', 'cajero');
    return bd.abrirCaja(monto, sesion.id);
  })
);

// Si un cajero da más descuento que el permitido, o hace una devolución o anulación,
// un administrador debe escribir su PIN en ese momento.
function autorizacion(pinAdmin, obligatoria) {
  if (esAdmin()) return sesion;
  if (!obligatoria && !pinAdmin) return null;
  if (!pinAdmin) throw new Error('Se necesita el PIN de un administrador');
  const a = conPin(() => bd.administradorConPin(pinAdmin));
  if (!a) {
    bd.registrarAuditoria('PIN de administrador incorrecto', `Autorización pedida por "${sesion.nombre}"`, sesion.id);
    throw new Error('PIN de administrador incorrecto');
  }
  return a;
}

ipcMain.handle('vender', (_e, datos, pinAdmin) =>
  responder(() => {
    exigirRol('admin', 'cajero');
    // El local no registra clientes: no hay ventas a nombre de un cliente ni fiado.
    if ((datos.pagos || []).some((pg) => pg && pg.medio === 'cuenta') || datos.medio_pago === 'cuenta') {
      throw new Error('El fiado no está habilitado');
    }
    datos = { ...datos, cliente_id: null };
    const items = (datos.items || []).map((it) => {
      // Solo el administrador puede vender a un precio distinto al de la lista.
      const { precio, ...resto } = it;
      return esAdmin() && precio !== undefined ? { ...resto, precio } : resto;
    });
    const autoriza = autorizacion(pinAdmin, false);
    const tope = Number(bd.obtenerConfig().descuento_max_cajero);
    const v = bd.registrarVenta({
      ...datos,
      items,
      usuario_id: sesion.id,
      max_descuento_pct: autoriza ? null : Number.isFinite(tope) ? tope : 0,
      autoriza_id: autoriza && !esAdmin() ? autoriza.id : null,
    });
    return esAdmin() ? v : sinCosto(v);
  })
);

ipcMain.handle('anularVenta', (_e, id, motivo, pinAdmin) =>
  responder(() => {
    exigirRol('admin', 'cajero');
    return bd.anularVenta(id, motivo, autorizacion(pinAdmin, true).id);
  })
);

ipcMain.handle('devolver', (_e, datos, pinAdmin) =>
  responder(() => {
    exigirRol('admin', 'cajero');
    if (datos && datos.medio === 'cuenta') throw new Error('El fiado no está habilitado');
    const autoriza = autorizacion(pinAdmin, true);
    return bd.devolver({ ...datos, usuario_id: sesion.id, autoriza_id: autoriza.id });
  })
);

// ---------- resumen diario por correo y WhatsApp ----------
function claveCorreo() {
  const c = bd.obtenerConfig().smtp_clave_cifrada;
  if (!c) return '';
  return safeStorage.decryptString(Buffer.from(c, 'base64'));
}

// Servidor y puerto: si el servidor se dejó en blanco, se deduce del correo que envía (Gmail, Outlook, Yahoo).
const SERVIDORES_CONOCIDOS = [
  [/@(gmail|googlemail)\.com$/i, 'smtp.gmail.com', 465],
  [/@(outlook|hotmail|live)\.[a-z.]+$/i, 'smtp-mail.outlook.com', 587],
  [/@yahoo\.[a-z.]+$/i, 'smtp.mail.yahoo.com', 465],
];
function datosServidor(cfg) {
  const usuario = String(cfg.smtp_usuario || '').trim();
  let host = String(cfg.smtp_servidor || '').trim();
  let puerto = Number(cfg.smtp_puerto) || 0;
  if (!host) {
    const conocido = SERVIDORES_CONOCIDOS.find(([re]) => re.test(usuario));
    if (!conocido) throw new Error('Falta el servidor de correo (SMTP) en Configuración');
    host = conocido[1];
    puerto = conocido[2];
  }
  return { host, puerto: puerto || 465, usuario };
}

// Traduce los errores del correo a algo que se pueda corregir.
function explicarErrorCorreo(e) {
  const m = String((e && e.message) || e);
  const code = e && (e.code || '');
  if (code === 'EAUTH' || /535|534|Username and Password not accepted|Invalid login|BadCredentials/i.test(m))
    return 'el servidor rechazó el correo o la clave. En Gmail se debe usar una "contraseña de aplicación" de 16 letras, no la clave normal del correo';
  if (code === 'EDNS' || /ENOTFOUND|EAI_AGAIN/i.test(m)) return 'no se encontró el servidor de correo (revise internet y el nombre del servidor)';
  if (code === 'ETIMEDOUT' || code === 'ECONNECTION' || code === 'ESOCKET' || /ETIMEDOUT|ECONNREFUSED|ECONNRESET/i.test(m))
    return 'no hubo conexión con el servidor de correo (revise internet, el puerto o el antivirus)';
  if (code === 'EENVELOPE') return 'el correo de destino no es válido';
  return m;
}

async function enviarCorreo(asunto, texto) {
  const cfg = bd.obtenerConfig();
  const destino = String(cfg.correo_destino || '').trim();
  if (!destino) throw new Error('Falta el correo que recibe el resumen');
  const { host, puerto, usuario } = datosServidor(cfg);
  if (!usuario) throw new Error('Falta el correo que envía');
  const clave = claveCorreo();
  if (!clave) throw new Error('Falta la clave de aplicación del correo que envía');
  const nodemailer = require('nodemailer');
  const t = nodemailer.createTransport({
    host,
    port: puerto,
    secure: puerto === 465,
    auth: { user: usuario, pass: clave.replace(/\s+/g, '') },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
  try {
    await t.sendMail({ from: `"CajaLuz" <${usuario}>`, to: destino, subject: asunto, text: texto });
  } catch (e) {
    const err = new Error(explicarErrorCorreo(e));
    err.original = e;
    throw err;
  }
  return destino;
}

// Número de WhatsApp: solo dígitos con código de país. Para Chile, 56 + 9 dígitos (569XXXXXXXX).
function numeroWhatsApp(numero) {
  let n = String(numero || '').replace(/\D/g, '');
  if (n.startsWith('00')) n = n.slice(2);
  if (n.length === 9) n = '56' + n; // número chileno escrito sin el 56 (celular 9XXXXXXXX o fijo)
  if (n.startsWith('56') && n.length !== 11)
    throw new Error(`El número de WhatsApp tiene ${n.length} dígitos y uno chileno lleva 11: 56 9 XXXX XXXX`);
  if (n.length < 8 || n.length > 15) throw new Error('Número de WhatsApp no válido (ej.: 56912345678)');
  return n;
}

// Abre WhatsApp (app o web) con el mensaje escrito; la persona toca Enviar.
async function abrirWhatsApp(numero, texto) {
  const n = numeroWhatsApp(numero);
  await shell.openExternal(`https://wa.me/${n}?text=${encodeURIComponent(String(texto || '').slice(0, 3500))}`);
  return n;
}

ipcMain.handle('cerrarCaja', async (_e, datos) => {
  const r = responder(() => {
    exigirRol('admin', 'cajero');
    const resumen = bd.cerrarCaja({ ...datos, usuario_id: sesion.id });
    let respaldo = null;
    try {
      respaldo = respaldar('cierre');
    } catch (e) {
      respaldo = `ERROR: ${e.message}`;
    }
    return { resumen, respaldo, diario: bd.resumenDiario(resumen.caja.id) };
  });
  if (!r.ok) return r;
  // El cierre ya quedó guardado: lo que sigue es aviso, nunca deshace el cierre.
  const cfg = bd.obtenerConfig();
  const { diario } = r.valor;
  if (cfg.enviar_resumen_correo === '1') {
    try {
      const a = await enviarCorreo(diario.asunto, diario.texto);
      r.valor.correo = `Resumen enviado a ${a}`;
      bd.registrarAuditoria('Resumen enviado por correo', `${diario.asunto} -> ${a}`);
    } catch (e) {
      r.valor.correo = `ERROR: no se envió el correo (${e.message})`;
      registrarError('correo', e);
    }
  }
  if (cfg.abrir_whatsapp_al_cerrar === '1' && cfg.whatsapp_resumen) {
    try {
      await abrirWhatsApp(cfg.whatsapp_resumen, diario.texto);
      r.valor.whatsapp = 'Se abrió WhatsApp con el resumen: toque Enviar';
    } catch (e) {
      r.valor.whatsapp = `ERROR: ${e.message}`;
    }
  }
  r.valor.diario = { asunto: diario.asunto, texto: diario.texto };
  return r;
});

ipcMain.handle('guardarClaveCorreo', (_e, clave) =>
  responder(() => {
    exigirRol('admin');
    const t = String(clave || '');
    if (!t) return bd.guardarConfig({ smtp_clave_cifrada: '' }) && 'borrada';
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows no permite guardar la clave cifrada en este equipo');
    bd.guardarConfig({ smtp_clave_cifrada: safeStorage.encryptString(t).toString('base64') });
    return 'guardada';
  })
);

ipcMain.handle('probarCorreo', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  try {
    const d = bd.resumenDiario();
    const a = await enviarCorreo(`[Prueba] ${d.asunto}`, `Este es un correo de prueba de CajaLuz.\n\n${d.texto}`);
    return { ok: true, valor: a };
  } catch (e) {
    return { ok: false, error: `No se pudo enviar: ${e.message}` };
  }
});

// WhatsApp: el resumen del día (al número de Configuración) o un pedido (al teléfono del proveedor).
ipcMain.handle('whatsapp', async (_e, tipo, id) => {
  if (!sesion) return { ok: false, error: 'Debe ingresar con su usuario' };
  try {
    if (tipo === 'resumen') {
      exigirRol('admin', 'cajero');
      const cfg = bd.obtenerConfig();
      if (!cfg.whatsapp_resumen) throw new Error('Configure el número de WhatsApp en Configuración');
      await abrirWhatsApp(cfg.whatsapp_resumen, bd.resumenDiario(id || null).texto);
    } else if (tipo === 'orden') {
      exigirRol('admin');
      const o = bd.obtenerOrden(Number(id));
      const pv = bd.uno('SELECT telefono FROM proveedores WHERE id = ?', [o.proveedor_id]);
      if (!pv || !pv.telefono) throw new Error('El proveedor no tiene teléfono');
      await abrirWhatsApp(pv.telefono, bd.textoOrden(o.id));
    } else throw new Error('Opción no válida');
    return { ok: true, valor: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('respaldarAhora', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija dónde guardar el respaldo (por ejemplo, el pendrive)',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  return responder(() => respaldar('manual', r.filePaths[0]));
});

// Restaurar un respaldo: reemplaza los datos actuales por los del respaldo elegido.
// Antes guarda una copia de los datos actuales, para poder volver atrás.
ipcMain.handle('restaurarRespaldo', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija el respaldo que quiere recuperar',
    defaultPath: carpetaRespaldos(),
    filters: [{ name: 'Respaldos de CajaLuz', extensions: ['gz', 'db'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  const elegido = r.filePaths[0];
  if (!bd) return { ok: false, error: 'Los datos no están abiertos' };
  if (path.resolve(elegido) === path.resolve(bd.archivo)) {
    return { ok: false, error: 'Ese es el archivo de datos actual. Elija un respaldo.' };
  }
  let info;
  try {
    info = await BaseDatos.revisarRespaldo(elegido);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const fecha = info.ultimaVenta ? info.ultimaVenta.replace('T', ' ').slice(0, 16) : 'sin ventas';
  const cajaAbierta = bd.cajaAbierta();
  const c = await dialog.showMessageBox(ventana, {
    type: 'warning',
    buttons: ['Cancelar', 'Restaurar este respaldo'],
    defaultId: 0,
    cancelId: 0,
    title: 'Restaurar respaldo',
    message: `¿Reemplazar los datos actuales por este respaldo?`,
    detail:
      `${path.basename(elegido)}\n${info.productos} productos · ${info.ventas} ventas · última venta: ${fecha}\n\n` +
      'Todo lo registrado después de ese respaldo dejará de verse. Antes de restaurar se guarda una copia ' +
      'de los datos actuales en la carpeta de respaldos, por si necesita volver atrás.' +
      (cajaAbierta ? '\n\nOjo: hay una caja abierta en este momento.' : ''),
  });
  if (c.response !== 1) return { ok: false, error: 'cancelado' };
  bd.registrarAuditoria('Respaldo restaurado', `Se reemplazaron los datos por ${path.basename(elegido)}`, sesion && sesion.id);
  let copia;
  try {
    copia = respaldar('antes-de-restaurar');
  } catch (e) {
    return { ok: false, error: `No se pudo respaldar los datos actuales, no se restauró nada: ${e.message}` };
  }
  const archivo = bd.archivo;
  bd.cerrar();
  bd = null;
  let resultado = { ok: true, valor: copia };
  try {
    descomprimirRespaldo(elegido, archivo + '.restaurar');
    fs.rmSync(archivo + '-journal', { force: true });
    fs.renameSync(archivo + '.restaurar', archivo);
  } catch (e) {
    resultado = { ok: false, error: `No se pudo restaurar: ${e.message}. Siguen los datos de antes.` };
  }
  try {
    bd = await BaseDatos.abrir(archivo);
  } catch (e) {
    // El respaldo no abrió: se vuelve a la copia de los datos que había.
    descomprimirRespaldo(copia, archivo);
    bd = await BaseDatos.abrir(archivo);
    resultado = { ok: false, error: `El respaldo no se pudo abrir (${e.message}). Siguen los datos de antes.` };
  }
  sesion = null;
  return resultado;
});

ipcMain.handle('elegirCarpeta', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija la carpeta extra para los respaldos',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  return { ok: true, valor: r.filePaths[0] };
});

ipcMain.handle('abrirCarpetaDatos', () => (esAdmin() ? shell.openPath(carpetaDatos()) : ''));

ipcMain.handle('info', () => ({
  version: app.getVersion(),
  // Las rutas de los archivos solo las ve el administrador.
  archivoDatos: esAdmin() && bd ? bd.archivo : '',
  carpetaRespaldos: esAdmin() ? carpetaRespaldos() : '',
}));

ipcMain.handle('impresoras', async () => {
  if (!esAdmin()) return [];
  try {
    const lista = await ventana.webContents.getPrintersAsync();
    return lista.map((p) => ({ nombre: p.name, predeterminada: !!p.isDefault }));
  } catch {
    return [];
  }
});

// Imprime un documento HTML (comprobante o cierre) en una ventana oculta.
ipcMain.handle('imprimir', async (_e, html) => {
  if (!sesion) return { ok: false, error: 'Debe ingresar con su usuario' };
  const cfg = bd.obtenerConfig();
  const oculta = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  try {
    await oculta.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const opciones = { silent: cfg.imprimir_sin_preguntar === '1', printBackground: true };
    if (cfg.impresora) opciones.deviceName = cfg.impresora;
    return await new Promise((resolve) => {
      oculta.webContents.print(opciones, (exito, razon) => {
        resolve(exito ? { ok: true } : { ok: false, error: razon || 'No se pudo imprimir' });
      });
    });
  } finally {
    setTimeout(() => oculta.destroy(), 1000);
  }
});

ipcMain.handle('exportarCSV', async (_e, nombre, texto) => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showSaveDialog(ventana, {
    title: 'Guardar reporte',
    defaultPath: path.join(app.getPath('documents'), nombre),
    filters: [{ name: 'CSV (Excel)', extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, error: 'cancelado' };
  // El BOM inicial hace que Excel lea bien los tildes.
  return responder(() => {
    fs.writeFileSync(r.filePath, '\uFEFF' + texto, 'utf8');
    return r.filePath;
  });
});

ipcMain.handle('importarCSV', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija el archivo de productos',
    filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  return responder(() => {
    const buf = fs.readFileSync(r.filePaths[0]);
    // Excel en Windows suele guardar en latin1; si no es UTF-8 válido, se lee como latin1.
    let texto = buf.toString('utf8');
    if (texto.includes('\uFFFD')) texto = buf.toString('latin1');
    const resultado = bd.importarProductosCSV(texto);
    try {
      respaldar('importacion');
    } catch {
      /* el respaldo no impide la importación */
    }
    return resultado;
  });
});

function crearVentana() {
  ventana = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 650,
    title: 'CajaLuz',
    backgroundColor: '#f4f5f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  ventana.maximize();
  ventana.loadFile(path.join(__dirname, 'ui', 'index.html'));

  // No abrir enlaces externos dentro del programa.
  ventana.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  ventana.webContents.on('will-navigate', (e) => e.preventDefault());

  ventana.on('close', (e) => {
    if (bd && bd.cajaAbierta()) {
      const r = dialog.showMessageBoxSync(ventana, {
        type: 'question',
        buttons: ['Salir de todas formas', 'Cancelar'],
        defaultId: 1,
        cancelId: 1,
        title: 'Caja abierta',
        message: 'La caja sigue abierta.',
        detail: 'Puede salir y seguir mañana con la misma caja, o cancelar y hacer el cierre primero.',
      });
      if (r === 1) e.preventDefault();
    }
  });
  ventana.on('closed', () => {
    ventana = null;
  });
}

app.whenReady().then(async () => {
  if (!tieneElBloqueo) return;
  Menu.setApplicationMenu(null);
  const carpeta = carpetaDatos();
  const archivo = path.join(carpeta, 'caja.db');
  try {
    fs.mkdirSync(carpeta, { recursive: true });
    bloqueo = tomarBloqueo(archivo);
    try {
      bd = await BaseDatos.abrir(archivo);
    } catch (e) {
      if (e.code !== 'DANADA') throw e;
      bd = await recuperarDatosDanados(archivo, e);
      if (!bd) {
        bloqueo.soltar();
        app.exit(1);
        return;
      }
    }
    // Revisión al abrir: lo que se puede corregir sin inventar datos se corrige y queda en la auditoría.
    try {
      const r = bd.repararIntegridad();
      if (!r.ok) registrarError('integridad', r.problemas.map((p) => p.detalle).join(' | '));
    } catch (e) {
      registrarError('integridad', e);
    }
    try {
      respaldar('inicio');
    } catch (e) {
      registrarError('respaldo al iniciar', e);
    }
  } catch (e) {
    registrarError('inicio', e);
    if (bloqueo && e.code !== 'BLOQUEADO') bloqueo.soltar();
    dialog.showErrorBox(
      'CajaLuz no pudo abrir los datos',
      e.code === 'BLOQUEADO' ? e.message : String(e && e.stack ? e.stack : e)
    );
    app.exit(1);
    return;
  }
  crearVentana();
});

// El archivo de datos no se pudo leer: se guarda aparte (no se borra) y se ofrece el respaldo más reciente.
async function recuperarDatosDanados(archivo, error) {
  const respaldos = respaldosDisponibles();
  let elegido = null;
  let info = null;
  for (const r of respaldos) {
    try {
      info = await BaseDatos.revisarRespaldo(r);
      elegido = r;
      break;
    } catch {
      /* ese respaldo tampoco sirve: se prueba el anterior */
    }
  }
  if (!elegido) {
    dialog.showErrorBox(
      'Los datos de CajaLuz están dañados',
      `${error.message}.\n\nNo se encontró un respaldo que sirva en ${carpetaRespaldos()}. ` +
        'Si tiene un respaldo en un pendrive, cópielo a esa carpeta y vuelva a abrir el programa.'
    );
    return null;
  }
  const fecha = info.ultimaVenta ? info.ultimaVenta.replace('T', ' ').slice(0, 16) : 'sin ventas';
  const c = dialog.showMessageBoxSync({
    type: 'error',
    buttons: ['Salir', 'Recuperar el respaldo'],
    defaultId: 1,
    cancelId: 0,
    title: 'Los datos de CajaLuz están dañados',
    message: 'El archivo de datos no se puede leer. ¿Recuperar el respaldo más reciente?',
    detail:
      `${error.message}.\n\nRespaldo: ${path.basename(elegido)}\n${info.productos} productos · ${info.ventas} ventas · ` +
      `última venta: ${fecha}\n\nEl archivo dañado no se borra: queda guardado aparte por si se necesita.`,
  });
  if (c !== 1) return null;
  const marca = new Date().toISOString().replace(/[:.]/g, '-');
  fs.renameSync(archivo, `${archivo}.danado-${marca}`);
  if (fs.existsSync(archivo + '-journal')) fs.renameSync(archivo + '-journal', `${archivo}.danado-${marca}-journal`);
  descomprimirRespaldo(elegido, archivo);
  const nueva = await BaseDatos.abrir(archivo);
  nueva.registrarAuditoria('Datos recuperados', `El archivo estaba dañado (${error.message}). Se recuperó ${path.basename(elegido)}`);
  return nueva;
}

app.on('window-all-closed', () => {
  if (bd) {
    try {
      respaldar('salida');
    } catch (e) {
      registrarError('respaldo al salir', e);
    }
    try {
      bd.cerrar();
    } catch (e) {
      registrarError('guardar al salir', e);
      dialog.showErrorBox('Error al guardar', e.message);
    }
    bd = null;
  }
  if (bloqueo) bloqueo.soltar();
  app.quit();
});
