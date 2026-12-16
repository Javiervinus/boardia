# Decisiones

Reglas que no se rompen. Cambiar una sale caro.

1. **Una sola puerta.** Todo pasa por la API. Nada más toca la base.
2. **Los clientes hablan con «una dirección de servidor».** No saben dónde vive.
3. **Servidor en TypeScript portable.** Sin más dependencia nativa que SQLite, que ya viene en Node.
4. **Identificadores UUIDv7** en texto. La clave visible (`FARO-12`) puede cambiar; las anteriores siguen funcionando.
5. **Cada cambio escribe su evento** en la misma transacción, con autor.
6. **La carpeta de datos se basta sola.** Se copia a otra máquina y funciona.
7. **Los secretos no van en la base,** sino en un archivo aparte que solo lee el dueño.
8. **Nada invisible en el texto.** Un solo normalizador decide; lo que no cabe se rechaza con línea, motivo y alternativa.
9. **Sin datos personales en el código.** Los textos salen de un catálogo.
10. **Sin código AGPL.**
11. **El tablero no arranca nada.** No hay preguntas, respuestas ni aprobaciones de agentes.

## Elecciones

| Qué | Por qué |
|---|---|
| Node 26 ejecuta TypeScript directo | No hay paso de compilación en servidor ni comando |
| `node:sqlite` con Drizzle, por un adaptador corto (`packages/db/src/driver.ts`) | Evita un módulo nativo que habría que compilar en cada sistema |
| Tres columnas y un estado: Por hacer, En marcha, Hecho, y Cancelada | Se pueden renombrar sin tocar las reglas, que miran la categoría |
| «Para lanzar» es una marca sobre una tarea | Así nada vive en dos listas. Solo el dueño la quita |
| Un bloqueo tiene motivo o tarea causante, nunca una persona | Es un hecho, no un pedido |
| Subtareas de un solo nivel, con clave propia | Las claves quedan citadas en notas y commits |
| Un proyecto dice de dónde vienen sus tareas (`origin`) | Si vienen de otra herramienta, se crean allá. Lo cuida el único lugar que da claves, así que vale para cualquier forma de crear o mover |
| Lo de Jira vive en `jira.json` (la llave) y `jira-tasks.json` (lo que llegó), no en la base | Se puede volver a bajar. Así no entra en las copias, el buscador ni la historia, y solo lo lee el dueño. La tabla `connections` y las columnas `external_*` quedan sin uso |
| El conector de Jira solo sabe pedir con `GET` | Nada cambia allá, aunque la llave lo permita. Basta con `read:jira-work` |
| La clave de un proyecto se puede cambiar | Las claves anteriores siguen abriendo sus tareas y no se reutilizan |
| Los agentes editan páginas por partes | Enviar el texto entero borra lo que otro escribió |
| Guardar exige la versión leída | Si cambió algo, se juntan las dos; si chocan, se avisa y el texto queda en el historial |
| Cada espacio dice si los agentes lo ven | El de la empresa empieza oculto |
| El recolector de commits no usa IA | Lee git y envía título, autor y fecha de los commits propios |
| El logo se busca en la carpeta del proyecto y se ofrecen hasta tres | La elección automática se equivoca a veces |
| La búsqueda por significado usa node-llama-cpp con `multilingual-e5-large-instruct` en GGUF, en un proceso aparte | Trae CUDA 12 y 13, Metal y Vulkan ya compilados. ONNX Runtime pedía CUDA 13 o cuDNN, que no suelen estar. El proceso suelta la tarjeta de video tras unos minutos sin uso |
| Los vectores viven en una tabla común y se comparan en memoria, después de filtrar los espacios en SQL | Con cientos o pocos miles de textos tarda milisegundos, y nada de un espacio cerrado entra a la comparación. Cada vector guarda su modelo y su texto, así que otro modelo o una mudanza los rehace solos. Las copias no los llevan |
| Las puntuaciones se comparan sin la media de los vectores, desde 50 | El modelo junta todo en una franja estrecha y unos pocos textos cortos se parecen a todo. Sin la media, lo relevante y el ruido se separan |
| El motor y el modelo son un componente aparte (`scripts/install-meaning.ts`) | Pesa cientos de MB con CUDA. Sin él, la búsqueda sigue por palabras y lo dice |
| Se cambió `multilingual-e5-small` por `multilingual-e5-large-instruct` | Con búsquedas que no comparten palabras con la tarea buscada, el pequeño la ponía entre las tres primeras 9 de 14 veces y el grande 13 de 14. Ocupa unos 600 MB más y tarda el doble por texto, unos 5 s para 200 textos en la tarjeta de video |
| Si la búsqueda no tiene todas las palabras, manda el significado | Juntadas por posición, una tarea que compartía una palabra por casualidad quedaba encima de la buscada. Ahora se ordena por cercanía de significado, la palabra compartida solo desempata y lo que la comparte sin parecerse se deja fuera. Con todas las palabras, siguen primero las que las tienen |
| Cada modelo tiene sus umbrales, medidos en un tablero real | Cada modelo reparte sus puntuaciones a su manera. Uno sin medir usa los del primero |
| Un espacio puede quedar fuera del trabajo (`outside_work`) | Vida no tiene repositorio, pero tampoco el espacio de la empresa ni «Por ordenar»: la regla por repositorio los habría sacado también. La migración 0006 marca solo los espacios cuyos proyectos son todos locales, sin repositorio y sin «Por ordenar» |
| Sin repositorio, un proyecto no tiene «para lanzar» ni salud por commits | Nada se lanza ni se programa en una lista de la vida. Vencidas y bloqueadas siguen contando |
| Las fechas en palabras se leen en el servidor, con el día de su zona | Así `boardia`, la app y los agentes leen lo mismo. «antes del 15» vence el 15: el corrimiento está en una sola constante (`BEFORE_DAYS`). La hora no se guarda |
| Los avisos de Vida son de la víspera a las 19:00 y de la mañana a las 08:00, y se callan si Vida está oculta en ese equipo | Ocultar es para que una pantalla compartida no la muestre; un aviso la mostraría igual. Ocultar vive en cada equipo (`life.json` de `boardia`, `localStorage` de la app), nunca en el tablero ni en las copias |
| «Ya hay una parecida» avisa desde 0,40 con `multilingual-e5-large-instruct`, más estricto que las parecidas al guardar (0,32), y solo con una tarea abierta | Es una línea mientras se escribe: mejor callar que avisar de más. Se midió en un tablero real, solo leyendo, con 20 títulos de prueba que no se guardaron. 10 eran otra forma de decir una tarea que ya existía: dieron de 0,34 a 0,62, y 6 pasan de 0,40. Los otros 10 eran de otro tema o del mismo tema con otra tarea: el más alto dio 0,36. Con 0,40 avisan 6 de las 10 copias y ninguno de los otros 10. Con 0,32 habrían salido 3 avisos equivocados: 2 en los otros títulos y 1 con una tarea que no era la copia. `multilingual-e5-small` no se midió: usa el mismo margen sobre su piso (0,38) |
