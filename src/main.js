'use strict';
// Proceso principal de CajaLuz (Electron): ventana, base de datos, impresión y respaldos.

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { BaseDatos } = require('./db');

// Fechas, números y menús en español de Chile.
app.commandLine.appendSwitch('lang', 'es-CL');

let ventana = null;
let bd = null;
// Usuario que ingresó con su PIN. Los permisos se revisan aquí, no en la pantalla.
let sesion = null;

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

// Copia la base de datos a la carpeta de respaldos y borra los más antiguos.
function respaldar(motivo, destino) {
  if (!bd) return null;
  bd.guardar();
  const carpeta = destino || carpetaRespaldos();
  fs.mkdirSync(carpeta, { recursive: true });
  const archivo = path.join(carpeta, `CajaLuz_${marcaDeTiempo()}_${motivo}.db`);
  fs.copyFileSync(bd.archivo, archivo);
  if (!destino) {
    const guardar = Math.max(5, Number(bd.obtenerConfig().respaldos_a_guardar) || 60);
    const lista = fs
      .readdirSync(carpeta)
      .filter((f) => /^CajaLuz_.*\.db$/.test(f))
      .sort();
    for (const viejo of lista.slice(0, Math.max(0, lista.length - guardar))) {
      fs.unlinkSync(path.join(carpeta, viejo));
    }
  }
  return archivo;
}

// Funciones de la base de datos que la pantalla puede usar, según el rol.
// El cajero vende, abre y cierra la caja y ve lo vendido hoy. El resto es del administrador.
const DEL_CAJERO = new Set([
  'obtenerConfig',
  'buscarProductos', 'productoPorCodigo', 'productoPorId', 'categorias', 'productosParaVenta',
  'cajaAbierta', 'resumenCaja', 'ventasDeCaja', 'obtenerVenta', 'ventasDelDia',
]);
const DEL_ADMIN = new Set([
  ...DEL_CAJERO,
  'guardarConfig', 'guardarProducto',
  'entradaMercaderia', 'ajustarStock', 'movimientosProducto',
  'cajasRecientes',
  'reporteVentasPorDia', 'reporteVentasPorProducto', 'reporteStockBajo', 'reporteInventario',
  'listarUsuarios', 'guardarUsuario',
  'listarBodegas', 'guardarBodega', 'stockPorBodega', 'bodegaVenta', 'trasladar', 'registrarMerma',
  'iniciarToma', 'tomasRecientes', 'obtenerToma', 'registrarConteo', 'cerrarToma', 'cancelarToma',
  'alertas', 'sugeridoCompra',
]);

// Operaciones que quedan registradas con el usuario que las hizo (su primer argumento es un objeto).
const CON_USUARIO = new Set(['entradaMercaderia', 'ajustarStock', 'trasladar', 'registrarMerma', 'iniciarToma']);

function esAdmin() {
  return !!sesion && sesion.rol === 'admin';
}

function exigirSesion() {
  if (!sesion) throw new Error('Debe ingresar con su usuario');
}

function exigirAdmin() {
  exigirSesion();
  if (!esAdmin()) throw new Error('Solo el administrador puede hacer esto');
}

// El cajero no ve los costos de los productos.
function sinCosto(valor) {
  if (Array.isArray(valor)) return valor.map(sinCosto);
  if (valor && typeof valor === 'object' && 'costo' in valor) {
    const { costo, ...resto } = valor;
    return resto;
  }
  return valor;
}

function hoy() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function responder(fn) {
  try {
    return { ok: true, valor: fn() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

ipcMain.handle('bd', (_e, metodo, args = []) =>
  responder(() => {
    exigirSesion();
    const permitidas = esAdmin() ? DEL_ADMIN : DEL_CAJERO;
    if (!permitidas.has(metodo)) throw new Error('Solo el administrador puede hacer esto');
    if (!esAdmin()) {
      // El cajero solo ve el día de hoy y la caja abierta.
      if (metodo === 'ventasDelDia') args = [hoy()];
      if (metodo === 'resumenCaja' || metodo === 'ventasDeCaja') {
        const abierta = bd.cajaAbierta();
        if (!abierta || Number(args[0]) !== abierta.id) throw new Error('Solo el administrador puede ver cajas anteriores');
      }
      return sinCosto(bd[metodo](...args));
    }
    if (CON_USUARIO.has(metodo)) args = [{ ...(args[0] || {}), usuario_id: sesion.id }, ...args.slice(1)];
    if (metodo === 'cerrarToma') args = [args[0], { usuario_id: sesion.id }];
    return bd[metodo](...args);
  })
);

// ---------- ingreso de usuarios ----------
// Tras 5 PIN incorrectos seguidos se bloquea el ingreso por 30 segundos.
const intentos = { fallidos: 0, bloqueadoHasta: 0 };

function revisarBloqueo() {
  const espera = intentos.bloqueadoHasta - Date.now();
  if (espera > 0) throw new Error(`Demasiados intentos. Espere ${Math.ceil(espera / 1000)} segundos.`);
}

function registrarIntento(exito) {
  if (exito) {
    intentos.fallidos = 0;
    return;
  }
  intentos.fallidos++;
  if (intentos.fallidos >= 5) {
    intentos.fallidos = 0;
    intentos.bloqueadoHasta = Date.now() + 30000;
  }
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
    sesion = conPin(() => bd.verificarPin(usuarioId, pin));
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
    exigirSesion();
    return bd.abrirCaja(monto, sesion.id);
  })
);

ipcMain.handle('vender', (_e, datos) =>
  responder(() => {
    exigirSesion();
    const items = (datos.items || []).map((it) => {
      // Solo el administrador puede vender a un precio distinto al de la lista.
      const { precio, ...resto } = it;
      return esAdmin() && precio !== undefined ? { ...resto, precio } : resto;
    });
    const v = bd.registrarVenta({ ...datos, items, usuario_id: sesion.id });
    return esAdmin() ? v : sinCosto(v);
  })
);

// El cajero puede anular si un administrador escribe su PIN en ese momento.
ipcMain.handle('anularVenta', (_e, id, motivo, pinAdmin) =>
  responder(() => {
    exigirSesion();
    let autoriza = esAdmin() ? sesion : null;
    if (!autoriza) {
      autoriza = conPin(() => bd.administradorConPin(pinAdmin));
      if (!autoriza) throw new Error('PIN de administrador incorrecto');
    }
    return bd.anularVenta(id, motivo, autoriza.id);
  })
);

ipcMain.handle('cerrarCaja', (_e, datos) =>
  responder(() => {
    exigirSesion();
    const resumen = bd.cerrarCaja({ ...datos, usuario_id: sesion.id });
    let respaldo = null;
    try {
      respaldo = respaldar('cierre');
    } catch (e) {
      respaldo = `ERROR: ${e.message}`;
    }
    return { resumen, respaldo };
  })
);

ipcMain.handle('respaldarAhora', async () => {
  if (!esAdmin()) return { ok: false, error: 'Solo el administrador puede hacer esto' };
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija dónde guardar el respaldo (por ejemplo, el pendrive)',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  return responder(() => respaldar('manual', r.filePaths[0]));
});

ipcMain.handle('abrirCarpetaDatos', () => (esAdmin() ? shell.openPath(carpetaDatos()) : ''));

ipcMain.handle('info', () => ({
  version: app.getVersion(),
  archivoDatos: bd ? bd.archivo : '',
  carpetaRespaldos: carpetaRespaldos(),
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
  try {
    const carpeta = carpetaDatos();
    fs.mkdirSync(carpeta, { recursive: true });
    bd = await BaseDatos.abrir(path.join(carpeta, 'caja.db'));
    respaldar('inicio');
  } catch (e) {
    dialog.showErrorBox('CajaLuz no pudo abrir los datos', String(e && e.stack ? e.stack : e));
    app.exit(1);
    return;
  }
  crearVentana();
});

app.on('window-all-closed', () => {
  if (bd) {
    try {
      respaldar('salida');
      bd.cerrar();
    } catch (e) {
      dialog.showErrorBox('Error al guardar', e.message);
    }
    bd = null;
  }
  app.quit();
});
