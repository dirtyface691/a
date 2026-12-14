# CajaLuz: punto de venta

Programa de escritorio para Windows con ventas, stock, cierre de caja y reportes.
Versión 2.2.1.

## Instalar

1. Copie `CajaLuz-Instalador-2.2.1.exe` al computador (por ejemplo, con un pendrive) y haga doble clic.
2. Si Windows muestra "Windows protegió su PC", haga clic en **Más información → Ejecutar de todas formas**.
   El aviso sale porque el programa no tiene firma digital comprada.
3. Siga los pasos (Siguiente → Instalar → Terminar). No pide clave de administrador.
   Se instala en `%LOCALAPPDATA%\Programs\CajaLuz` y crea accesos directos en el escritorio y en el menú Inicio.
4. Para actualizar a una versión nueva, cierre CajaLuz y ejecute el instalador nuevo: los datos se mantienen.
5. Para desinstalar: menú Inicio → CajaLuz → **Desinstalar CajaLuz** (o Configuración de Windows → Aplicaciones).
   Los datos y respaldos de `Documentos\CajaLuz` no se borran.

También se puede usar sin instalar: extraiga `CajaLuz-windows.zip` y abra `CajaLuz.exe`.

No requiere instalar MySQL, Java ni nada más. Tampoco toca Openbravo.

## Dónde quedan los datos

- Todos los datos están en **un solo archivo**: `Documentos\CajaLuz\caja.db`.
- Los respaldos automáticos se guardan en `Documentos\CajaLuz\Respaldos`:
  al abrir el programa, al cerrarlo, en cada cierre de caja y al importar productos.
  Se guardan los últimos 60 (se puede cambiar en Configuración).
- Además, mientras el programa está abierto se respalda solo cada 30 minutos (carpeta `Respaldos\Automaticos`,
  se guardan los últimos 48). En Configuración se puede cambiar el intervalo y elegir una **carpeta extra**
  (por ejemplo, un disco externo o una carpeta de OneDrive) donde se copia cada respaldo.
- **Una vez por semana:** Configuración → **Respaldar en pendrive…**.
- Desde la versión 2.4 los respaldos se guardan **comprimidos** (`.db.gz`, cerca de un tercio del tamaño).
  Los respaldos `.db` de versiones anteriores se siguen pudiendo restaurar.

Para recuperar un respaldo: Configuración → **Restaurar un respaldo…** (solo administrador). Elija el archivo,
revise la fecha de la última venta que muestra y confirme. Antes de reemplazar, el programa guarda una copia de los
datos actuales (`..._antes-de-restaurar.db.gz`), así que se puede volver atrás restaurando esa copia.

## Novedades de la versión 2.4 (más rápido con los años)

- **Base de datos nueva por dentro:** el programa usa el SQLite que viene incluido en Electron. Antes, cada venta
  reescribía el archivo de datos completo; ahora solo escribe lo que cambió. Con un año de ventas (unos 46 MB),
  cada venta bajó de unos 106 ms a 1 ms, y ya no se pone más lento a medida que crecen los datos.
- Cada venta queda escrita en el disco **antes** de confirmarse. Si el disco falla, la venta completa se deshace
  y se avisa (no queda nada a medias).
- **Respaldos comprimidos** (`.db.gz`): ocupan cerca de un tercio. Se revisan al guardarlos para detectar copias cortadas.
- Los datos de versiones anteriores se abren solos, sin hacer nada.

## Novedades de la versión 2.3 (seguridad de la caja)

- **Retiros con autorización:** cuando un cajero saca dinero de la caja (retiro o pago), un administrador debe escribir su PIN. Nunca se puede retirar más que el efectivo que debería haber.
- **Cierre ciego:** el cajero no ve el efectivo esperado mientras la caja está abierta. Cuenta, escribe lo contado y recién al cerrar ve si sobra o falta. El administrador sigue viendo todo.
- **PIN único:** dos usuarios ya no pueden tener el mismo PIN.
- **Bloqueo por PIN incorrecto más fuerte:** tras 5 intentos fallidos el bloqueo dura 30 segundos, luego 1, 5 y 15 minutos si se sigue fallando. Reiniciar el programa no lo borra y queda en la auditoría.
- **Aviso del respaldo externo:** si la copia al pendrive, OneDrive o Google Drive falla, o pasa más de un día sin copia, aparece un aviso rojo para el administrador.
- **Validaciones nuevas:** los productos por unidad no se venden ni se devuelven en fracciones; no se venden productos desactivados; un vuelto de más de $200.000 se rechaza (por ejemplo, si se escaneó un código en "Pagó con"); el conteo de stock no acepta negativos; precios y costos tienen un máximo de $100 millones; lo pagado con vale se devuelve como vale.
- **Exportar a Excel más seguro:** los textos que empiezan con =, +, - o @ no se ejecutan como fórmula.

## Novedades de la versión 2.2

- **2.2.1:** con Gmail, Outlook o Yahoo el servidor de correo se completa solo; "Enviar correo de prueba" guarda antes
  la configuración y explica el error si falla (por ejemplo, si se usó la clave normal en vez de la de aplicación);
  se revisa que el número de WhatsApp chileno tenga 11 dígitos (si se escribe sin el 56, se agrega solo) y hay un
  botón **Probar WhatsApp**.

- **Resumen diario al cerrar la caja.** Al cerrar, CajaLuz muestra lo vendido (total, IVA, medios de pago,
  diferencia del arqueo, productos más vendidos) y **lo que falta reponer**, agrupado por proveedor.
  Se puede copiar, enviar por correo y abrir en WhatsApp.
  - **Correo:** Configuración → "Resumen diario al cerrar la caja". Marque "Enviar por correo", escriba el correo
    que lo recibe y los datos del correo que lo envía. Con Gmail: servidor `smtp.gmail.com`, puerto `465`, usuario = su
    correo Gmail y como clave una **contraseña de aplicación** (Cuenta de Google → Seguridad → Verificación en dos pasos →
    Contraseñas de aplicaciones), no la clave normal. Use **Probar correo** para revisar. La clave se guarda cifrada en el
    computador (Windows) y nunca se muestra.
  - **WhatsApp:** escriba el número con código de país (ej. 56912345678). Al cerrar se abre WhatsApp con el mensaje listo
    y usted solo toca **Enviar**. El envío totalmente automático, sin tocar nada, requiere la API de WhatsApp Business
    (servicio externo pagado) y no viene incluido.
  - Si el correo falla (sin internet, clave mala), el cierre igual queda guardado; solo se avisa que no se envió.
- **Lista de compras automática** (Compras → "Lista de compras automática"): crea un pedido en borrador para
  **cada proveedor** con los productos bajo el stock mínimo, pidiendo hasta el stock máximo y descontando lo que ya está
  pedido. Cada pedido se puede revisar, editar, imprimir o mandar por WhatsApp, y al recibirlo suma el stock como siempre.
  En la ficha de cada producto se puede elegir su **proveedor habitual**; si no tiene, se usa el último al que se le compró.

## Novedades de la versión 2.1

- **2.1.1:** se quitó la sección Clientes, la elección de cliente al vender y el fiado (cuenta corriente),
  porque el local no registra clientes. Las ventas antiguas con cliente o fiado, si las hubiera, se siguen viendo en los reportes.

- **Los datos no se pierden ni se duplican si falla el disco.** Si no se puede guardar (disco lleno, pendrive,
  antivirus), la venta igual queda hecha, aparece un aviso rojo arriba y el programa reintenta solo cada 15 segundos.
  Cada guardado se fuerza al disco antes de reemplazar el archivo, así un corte de luz no lo deja a medias.
- **Datos dañados:** si `caja.db` no se puede leer, el programa lo deja aparte (`caja.db.danado-…`, no lo borra)
  y ofrece recuperar el respaldo más reciente que sí sirva.
- **Un solo computador a la vez:** si la carpeta de datos está en red u OneDrive y otro computador ya tiene CajaLuz
  abierto con esos datos, el segundo no abre (así no se pisan las ventas). Si un equipo se apagó de golpe, se libera en 5 minutos.
- **Revisión de los datos** al abrir y en Configuración: revisa que el stock, las ventas, los pagos y los vales cuadren,
  y corrige sola el stock total si no coincide con las bodegas.
- **Registro de cambios (auditoría)** en Reportes: quién cambió precios o costos, anuló ventas, hizo devoluciones,
  abrió o cerró caja (con la diferencia), cambió usuarios o configuración, e ingresos con PIN incorrecto.
- **Costo promedio ponderado** al recibir mercadería (o costo de la última compra, se elige en Configuración).
  Cada movimiento de stock guarda el costo del momento (kardex valorizado).
- **IVA:** el cierre de caja, las ventas del día y el reporte por día muestran el neto y el IVA (tasa en Configuración, 19 % por defecto).
- **Stock negativo opcional:** en Configuración se puede impedir vender o mermar más de lo que hay.
- Devoluciones: nunca devuelven más de lo pagado (aunque se devuelva de a poco) y no permiten devolver
  en efectivo más de lo que hay en la caja. Un vale no se puede usar dos veces en la misma venta por sobre su saldo.
- El cajero ya no ve costos en ninguna pantalla (tampoco dentro del detalle de una venta).
- Errores inesperados quedan anotados en `Documentos\CajaLuz\errores.log`.
- Diseño renovado: barra superior, categorías con color, tarjetas de productos, pedido y pantalla de ingreso.

## Primer uso

0. **Administrador:** la primera vez el programa pide crear el usuario administrador, con un PIN de 4 a 8 números.
   Después, en **Configuración → Usuarios**, cree un usuario **Cajero** para cada persona que atiende.
   Hay tres roles:
   - **Cajero:** Vender, Ventas del día y Caja y cierre.
   - **Bodeguero:** Stock y Compras (recibir órdenes). No vende ni cambia precios.
   - **Administrador:** todo, incluidos productos, precios, promociones, reportes y configuración.

   Anular, devolver o dar un descuento mayor al permitido (10 % por defecto, en Configuración) pide el PIN
   del administrador si está ingresado un cajero. Tras 5 PIN equivocados seguidos, el ingreso se bloquea 30 segundos.
1. **Configuración:** escriba el nombre del negocio, RUT y dirección. Elija la impresora
   (la Epson L3250) y guarde.
2. **Productos:** cree los productos uno a uno con **Nuevo producto** (el lector de código de barras
   funciona en el campo Código), o cárguelos todos juntos con **Importar desde Excel (CSV)**.
   Hay un ejemplo en `plantillas\productos-ejemplo.csv`. En Excel: *Guardar como → CSV (delimitado por comas)*.
3. **Caja:** escriba el dinero con que parte el día y presione **Abrir caja**.

## Uso diario

| Qué hacer | Dónde | Cómo |
|---|---|---|
| Vender | Vender (F1) | Toque los botones de los productos (agrupados por categoría) o escanee el código. Para varias unidades escriba `3*` antes del código. Elija el medio de pago y presione **Cobrar** o F9. |
| Buscar sin código | Vender | Escriba parte del nombre, elija con las flechas y presione Enter. |
| Cambiar la cantidad | Vender → Pedido actual | Use los botones **+** y **−**, o escriba la cantidad. |
| Anular una venta | Ventas del día → Ver | Escriba el motivo y presione **Anular venta**. Si está ingresado un cajero, el administrador debe escribir su PIN para autorizar. El stock vuelve solo. Solo se puede mientras la caja de esa venta sigue abierta. |
| Ver lo vendido hoy | Ventas del día | Totales por medio de pago, cada venta con su cajero y los productos vendidos. Se puede imprimir. El administrador puede elegir otro día. |
| Cambiar de usuario | Botón **Salir** (arriba a la derecha) | Vuelve a la pantalla de ingreso. |
| Llegó mercadería | Stock → Entrada de mercadería | Escanee lo que llegó, revise cantidades y costo, y presione **Guardar entrada**. |
| Contar el estante | Stock → Ajuste por inventario | Escanee el producto, escriba lo que contó y presione Enter. |
| Ver la historia de un producto | Productos → Movimientos | Muestra cada venta, entrada y ajuste, con el stock que quedó. |
| Cerrar el día | Caja y cierre | Cuente el efectivo, escríbalo y presione **Cerrar caja e imprimir**. Se imprime el cierre (con quién abrió y cerró, ventas por cajero y productos vendidos) y se guarda un respaldo. |
| Descuento | Vender | En cada línea (enlace **%** del producto) o a toda la venta (**Descuento**). Las promociones (3×2, % por categoría, precio mayorista) se aplican solas; no se suman con un descuento manual, se usa el mayor. |
| Pagar con varios medios | Vender → **Mixto** | Reparta el total entre efectivo, débito, crédito, transferencia o vale. |
| Devolución o cambio | Ventas del día → Ver → **Devolución o cambio** | Elija qué productos vuelven, si regresan al stock o son merma, y cómo se devuelve el dinero (efectivo, medio original o **vale** para un cambio). El vale se usa como medio de pago. |
| Entrada o retiro de dinero | Caja y cierre | Registre ingresos (sencillo) y retiros (pago a un proveedor, gastos). Se descuentan del efectivo esperado. |
| Varias bodegas | Stock → Bodegas / Traslado | Cada bodega tiene su stock. El traslado deja registro de quién, cuándo y cuánto. Se vende desde la bodega elegida en Configuración. |
| Productos por kilo o con talla/color | Productos | Unidad **kg/lt/mt** pide la cantidad al vender. La **variante** agrupa los productos en un mismo botón. |
| Toma de inventario | Stock → Toma de inventario | Inicie la toma, cuente y escanee. Al cerrarla, el stock queda igual a lo contado y se registran las diferencias. |
| Mermas y vencimientos | Stock → Merma / Alertas | Registre productos dañados o vencidos. El botón ⚠ de arriba avisa stock bajo y productos por vencer. |
| Comprar a proveedores | Compras | Cree la orden (o desde **Sugerido**, según stock mínimo y máximo), imprímala y al recibir anote lo que llegó: actualiza stock y costo. |
| Reportes | Reportes | Ventas por día, semana y mes; más y menos vendidos; rotación; margen por categoría; ventas por cajero; mermas; devoluciones; cuentas por cobrar; stock bajo e inventario valorizado. Se pueden imprimir o **Guardar para Excel**. |

## Importante

- El comprobante que imprime es **interno**: dice "No válido como boleta". Las boletas para el SII
  se siguen emitiendo como hoy. Conectar con la boleta electrónica sería un proyecto aparte.
- El programa **avisa** cuando un producto queda con stock negativo, pero deja vender igual,
  para no detener la atención. Esos productos aparecen en Stock y en el reporte de stock bajo.
- Solo se puede abrir **una ventana** del programa. Si se hace doble clic otra vez, se muestra la que ya está abierta.
- Todavía no hay boleta ni factura electrónica del SII. Se decidirá más adelante con qué proveedor conectarla.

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
- Probar: `npm install` y luego `npm test` (30 pruebas de las reglas del negocio).
- Ejecutar en desarrollo: `npm start`. Para usar datos de prueba aparte: variable `CAJALUZ_DATOS=C:\carpeta`.
- Generar la versión para Windows: `npm run build:win` (queda en `dist/`).
- Generar el instalador: `npm run build:instalador` (necesita NSIS: `apt install nsis` en Linux o el instalador de
  nsis.sourceforge.io en Windows). Queda en `dist/CajaLuz-Instalador-<versión>.exe`. Ícono en `recursos/`.
