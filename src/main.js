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

// Funciones de la base de datos que la pantalla puede usar.
const PERMITIDAS = new Set([
  'obtenerConfig', 'guardarConfig',
  'buscarProductos', 'productoPorCodigo', 'productoPorId', 'guardarProducto', 'categorias',
  'entradaMercaderia', 'ajustarStock', 'movimientosProducto',
  'cajaAbierta', 'abrirCaja', 'resumenCaja', 'cajasRecientes', 'ventasDeCaja',
  'registrarVenta', 'obtenerVenta', 'anularVenta',
  'reporteVentasPorDia', 'reporteVentasPorProducto', 'reporteStockBajo', 'reporteInventario',
]);

function responder(fn) {
  try {
    return { ok: true, valor: fn() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

ipcMain.handle('bd', (_e, metodo, args = []) => {
  if (!PERMITIDAS.has(metodo)) return { ok: false, error: `Operación no permitida: ${metodo}` };
  return responder(() => bd[metodo](...args));
});

ipcMain.handle('cerrarCaja', (_e, datos) =>
  responder(() => {
    const resumen = bd.cerrarCaja(datos);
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
  const r = await dialog.showOpenDialog(ventana, {
    title: 'Elija dónde guardar el respaldo (por ejemplo, el pendrive)',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelado' };
  return responder(() => respaldar('manual', r.filePaths[0]));
});

ipcMain.handle('abrirCarpetaDatos', () => shell.openPath(carpetaDatos()));

ipcMain.handle('info', () => ({
  version: app.getVersion(),
  archivoDatos: bd ? bd.archivo : '',
  carpetaRespaldos: carpetaRespaldos(),
}));

ipcMain.handle('impresoras', async () => {
  try {
    const lista = await ventana.webContents.getPrintersAsync();
    return lista.map((p) => ({ nombre: p.name, predeterminada: !!p.isDefault }));
  } catch {
    return [];
  }
});

// Imprime un documento HTML (comprobante o cierre) en una ventana oculta.
ipcMain.handle('imprimir', async (_e, html) => {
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
