'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Puente seguro entre la pantalla y el proceso principal.
contextBridge.exposeInMainWorld('caja', {
  bd: (metodo, ...args) => ipcRenderer.invoke('bd', metodo, args),
  cerrarCaja: (datos) => ipcRenderer.invoke('cerrarCaja', datos),
  respaldarAhora: () => ipcRenderer.invoke('respaldarAhora'),
  abrirCarpetaDatos: () => ipcRenderer.invoke('abrirCarpetaDatos'),
  info: () => ipcRenderer.invoke('info'),
  impresoras: () => ipcRenderer.invoke('impresoras'),
  imprimir: (html) => ipcRenderer.invoke('imprimir', html),
  exportarCSV: (nombre, texto) => ipcRenderer.invoke('exportarCSV', nombre, texto),
  importarCSV: () => ipcRenderer.invoke('importarCSV'),
});
