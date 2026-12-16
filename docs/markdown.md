# Qué texto se acepta

Markdown común con tablas, tachado y casillas. El servidor guarda siempre la misma forma canónica, así dos programas que escriben lo mismo guardan lo mismo.

**Se rechaza,** con línea, motivo y alternativa:

- HTML y comentarios ocultos.
- Caracteres invisibles. Los que unen un emoji se aceptan solo dentro de ese emoji.
- Imágenes de otros sitios: se suben y quedan como `![qué muestra](attachment:<id>)`. Un archivo va como enlace, `[nombre](attachment:<id>)`.
- Títulos en enlaces o imágenes, enlaces sin texto, y definiciones repetidas o sin uso.
- Fórmulas con `$$`.

**Se ajusta solo:** texto a NFC, espacios especiales a espacio común, `1)` a `1.`, código con sangría a bloque con marcas. Las tablas no se alinean, para que cambiar una celda cambie una línea.

Las notas «dónde quedó», títulos y motivos son texto simple con la misma revisión.

**Adjuntos HTML:** nunca se mezclan con la página. Se entregan aislados y sin red. Un agente recibe solo la línea que lo señala, y pide el contenido si lo necesita.

**Para quien haga un editor:** usa `MARKDOWN_STRINGIFY` y `MARKDOWN_GFM` de `packages/core`, limpia los invisibles al pegar y no escribas `<br />` en líneas vacías.
