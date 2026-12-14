'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Puente seguro entre la pantalla y el proceso principal.
contextBridge.exposeInMainWorld('caja', {
  bd: (metodo, ...args) => ipcRenderer.invoke('bd', metodo, args),
  sesion: () => ipcRenderer.invoke('sesion'),
  usuariosIngreso: () => ipcRenderer.invoke('usuariosIngreso'),
  ingresar: (id, pin) => ipcRenderer.invoke('ingresar', id, pin),
  crearPrimerAdmin: (datos) => ipcRenderer.invoke('crearPrimerAdmin', datos),
  salir: () => ipcRenderer.invoke('salir'),
  abrirCaja: (monto) => ipcRenderer.invoke('abrirCaja', monto),
  vender: (datos, pinAdmin) => ipcRenderer.invoke('vender', datos, pinAdmin),
  devolver: (datos, pinAdmin) => ipcRenderer.invoke('devolver', datos, pinAdmin),
  elegirCarpeta: () => ipcRenderer.invoke('elegirCarpeta'),
  anularVenta: (id, motivo, pinAdmin) => ipcRenderer.invoke('anularVenta', id, motivo, pinAdmin),
  cerrarCaja: (datos) => ipcRenderer.invoke('cerrarCaja', datos),
  respaldarAhora: () => ipcRenderer.invoke('respaldarAhora'),
  restaurarRespaldo: () => ipcRenderer.invoke('restaurarRespaldo'),
  abrirCarpetaDatos: () => ipcRenderer.invoke('abrirCarpetaDatos'),
  info: () => ipcRenderer.invoke('info'),
  impresoras: () => ipcRenderer.invoke('impresoras'),
  imprimir: (html) => ipcRenderer.invoke('imprimir', html),
  exportarCSV: (nombre, texto) => ipcRenderer.invoke('exportarCSV', nombre, texto),
  importarCSV: () => ipcRenderer.invoke('importarCSV'),
  estadoDatos: () => ipcRenderer.invoke('estadoDatos'),
  guardarClaveCorreo: (clave) => ipcRenderer.invoke('guardarClaveCorreo', clave),
  probarCorreo: () => ipcRenderer.invoke('probarCorreo'),
  whatsapp: (tipo, id) => ipcRenderer.invoke('whatsapp', tipo, id),
});
