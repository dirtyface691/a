# CajaLuz: punto de venta

Programa de escritorio para Windows con ventas, stock, cierre de caja y reportes.
Primera versión (1.0.0), hecha para **probarla en otro computador** antes de usarla en la caja.

## Instalar en el computador de pruebas

1. Copie `CajaLuz-windows.zip` al computador de pruebas (por ejemplo, con un pendrive).
2. Haga clic derecho sobre el archivo, elija **Extraer todo…** y extraiga en `C:\CajaLuz`.
3. Abra la carpeta `C:\CajaLuz\CajaLuz-win32-x64` y haga doble clic en **CajaLuz.exe**.
4. Si Windows muestra "Windows protegió su PC", haga clic en **Más información → Ejecutar de todas formas**.
   El aviso sale porque el programa no tiene firma digital comprada.
5. Para crear un acceso directo: clic derecho en `CajaLuz.exe` → **Mostrar más opciones → Enviar a → Escritorio**.

No requiere instalar MySQL, Java ni nada más. Tampoco toca Openbravo.

## Dónde quedan los datos

- Todos los datos están en **un solo archivo**: `Documentos\CajaLuz\caja.db`.
- Los respaldos automáticos se guardan en `Documentos\CajaLuz\Respaldos`:
  al abrir el programa, al cerrarlo, en cada cierre de caja y al importar productos.
  Se guardan los últimos 60 (se puede cambiar en Configuración).
- **Una vez por semana:** Configuración → **Respaldar en pendrive…**.

Para recuperar un respaldo: cierre CajaLuz, copie el respaldo elegido a `Documentos\CajaLuz`
y cámbiele el nombre a `caja.db`. Antes, guarde el `caja.db` actual con otro nombre por si acaso.

## Primer uso

1. **Configuración:** escriba el nombre del negocio, RUT y dirección. Elija la impresora
   (la Epson L3250) y guarde.
2. **Productos:** cree los productos uno a uno con **Nuevo producto** (el lector de código de barras
   funciona en el campo Código), o cárguelos todos juntos con **Importar desde Excel (CSV)**.
   Hay un ejemplo en `plantillas\productos-ejemplo.csv`. En Excel: *Guardar como → CSV (delimitado por comas)*.
3. **Caja:** escriba el dinero con que parte el día y presione **Abrir caja**.

## Uso diario

| Qué hacer | Dónde | Cómo |
|---|---|---|
| Vender | Vender (F1) | Escanee los productos. Para varias unidades escriba `3*` antes del código. Elija el medio de pago y presione **Cobrar** o F9. |
| Buscar sin código | Vender | Escriba parte del nombre, elija con las flechas y presione Enter. |
| Cambiar la cantidad | Vender | Escriba la nueva cantidad en la columna Cant. |
| Anular una venta | Vender → Últimas ventas → Ver | Escriba el motivo y presione **Anular venta**. El stock vuelve solo. Solo se puede mientras la caja de esa venta sigue abierta. |
| Llegó mercadería | Stock → Entrada de mercadería | Escanee lo que llegó, revise cantidades y costo, y presione **Guardar entrada**. |
| Contar el estante | Stock → Ajuste por inventario | Escanee el producto, escriba lo que contó y presione Enter. |
| Ver la historia de un producto | Productos → Movimientos | Muestra cada venta, entrada y ajuste, con el stock que quedó. |
| Cerrar el día | Caja | Cuente el efectivo, escríbalo y presione **Cerrar caja e imprimir**. Se imprime el cierre y se guarda un respaldo. |
| Reportes | Reportes | Ventas por día, por producto, stock bajo e inventario valorizado. Se pueden imprimir o **Guardar para Excel**. |

## Importante

- El comprobante que imprime es **interno**: dice "No válido como boleta". Las boletas para el SII
  se siguen emitiendo como hoy. Conectar con la boleta electrónica sería un proyecto aparte.
- El programa **avisa** cuando un producto queda con stock negativo, pero deja vender igual,
  para no detener la atención. Esos productos aparecen en Stock y en el reporte de stock bajo.
- Solo se puede abrir **una ventana** del programa. Si se hace doble clic otra vez, se muestra la que ya está abierta.
- No tiene usuarios ni contraseñas en esta versión.

## Qué probar en el computador de pruebas

1. Crear 10 o 20 productos reales (o importarlos desde Excel).
2. Abrir caja, hacer ventas con el lector, con efectivo y con tarjeta.
3. Anular una venta.
4. Hacer una entrada de mercadería y un ajuste.
5. Cerrar la caja y revisar que el cierre impreso cuadre.
6. Revisar los reportes.
7. Imprimir un comprobante en la Epson y ver si el tamaño está bien.
8. Respaldar en pendrive.

Anote todo lo que falte o moleste. Con eso se prepara la versión siguiente.

## Para quien mantenga el programa

- Código: `src/db.js` (base de datos y reglas), `src/main.js` (ventana, impresión y respaldos),
  `src/ui/` (pantallas).
- Requiere Node.js 22.12 o más nuevo (lo pide @electron/packager). Usa Electron 45 (soporte hasta abril de 2027);
  revisar en https://releases.electronjs.org/schedule y actualizar antes de que pierda soporte.
- Probar: `npm install` y luego `npm test` (10 pruebas de las reglas del negocio).
- Ejecutar en desarrollo: `npm start`. Para usar datos de prueba aparte: variable `CAJALUZ_DATOS=C:\carpeta`.
- Generar la versión para Windows: `npm run build:win` (queda en `dist/`).
