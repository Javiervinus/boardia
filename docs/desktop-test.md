# Prueba de la app de escritorio

Estos límites se escribieron antes de probar. La app de prueba corre sola (`lab.html`) y envía sus resultados.

| Prueba | Pasa si |
|---|---|
| Tablero con 200 tarjetas, 20 viajando solas y una en la mano | Mediana al ritmo de la pantalla; menos de 1 % de cuadros a más de 34 ms; ninguno a más de 100 ms |
| Lo mismo durante 5 minutos, con la ventana a la vista | Igual, sin empeorar del primer al último minuto |
| Abrir y cerrar el detalle 20 veces seguidas | Menos de 2 % de cuadros a más de 34 ms; queda cerrado y sin restos |
| Página con 30 comentarios ricos y 10 marcos HTML, en movimiento | Menos de 2 % de cuadros a más de 34 ms |
| Diez textos canónicos abiertos sin tocar | Salen idénticos y no se guarda nada |
| Tildes, ñ y signos | Salen iguales, sin caracteres ocultos |
| Deshacer y rehacer | Vuelven al texto exacto |
| Pegar una captura | Sube, se pinta desde `attachment:<id>` y el texto queda en Markdown |
| Bloque de adjunto | Se borra, se deshace, se copia y se pega |
| Tabla de seis filas | Ida y vuelta idéntica |
| Pegar Markdown de un agente | Entra con formato, sin símbolos |
| Marco HTML con trampas, en reposo | Cero programas y cero pedidos al servidor trampa |
| Llave del dispositivo | Se guarda, se lee y se borra en el llavero del sistema |

Una ventana oculta o una pantalla bloqueada dibuja menos: sus tiempos no cuentan.

## Qué pasa según el resultado

- Pasa en Mac y Windows: Tauri.
- Falla solo en Ubuntu: Ubuntu usa el navegador hasta que pase.
- Falla en Mac o Windows: se prueba lo mismo en Electron antes de cambiar de piezas, y decide el dueño.

## Resultado del 8 de diciembre de 2026

| Sistema | Funciones | Movimiento |
|---|---|---|
| Windows 11, WebView2 158, pantalla de 180 Hz | Todas pasan, incluido el llavero | Pasa todo menos un límite. En 5 minutos de tablero, 5 cuadros de 44.731 pasaron de 34 ms (0,01 %), sin empeorar, pero uno llegó a 166 ms y el tope era 100. Página 0,08 %; detalle 0 % |
| macOS 26, WKWebView | Todas pasan, incluido el llavero | Sin medir: la pantalla estaba bloqueada |
| Ubuntu 26.04, WebKitGTK, pantalla virtual sin tarjeta gráfica | Todas pasan | Sin decidir: tablero 12,75 % de cuadros lentos, pero sin tarjeta gráfica esa medida no alcanza |

**Windows, ese cuadro de 166 ms.** Salió una vez en 5 minutos y no se sabe si fue la app o el equipo. Según la regla de arriba tocaría repetir la prueba en Electron. No se hizo: usa el mismo motor de Chromium que WebView2. Queda por decidir.

**Ubuntu sigue abierto.** La app se decide con una pantalla y una tarjeta gráfica de verdad. Mientras tanto, se usa en el navegador, que puede instalarla como ventana propia.

En Ubuntu cada prueba duró 10 segundos.

La app completa se probó además con un tablero de muestra. En Windows, manejada por fuera: arrastrar, deshacer, teclado, buscar, filtro, subtareas, editor, notas, etiquetas, página de proyecto, cambios en vivo y sin conexión. En Mac, con la pantalla bloqueada: conectar, llavero, mover y deshacer, subtarea, editor con tildes y nota de proyecto. Los menús del sistema se revisan a mano.

El comando, en un solo archivo (`pnpm cli:build`), se probó en macOS con Node 24 y en Windows con Node 26: conectar, crear, empezar, anotar con tildes, comentar, enlazar una carpeta y leer el contexto.
