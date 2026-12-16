# API

Base: `/api/v1`. El cliente de `packages/core/src/client.ts` cubre todo, los datos que entran están en `schemas.ts` y los que salen en `types.ts`.

- **Llave:** `Authorization: Bearer …`. Hay de equipo (`tb_dev_`), de agente (`tb_agent_`) y de integración (`tb_integration_`). Solo el equipo actúa como dueño.
- **Emparejar:** `POST /pair` cambia un código de un uso por una llave de equipo. El enlace es `tablero://pair?u=<dirección>&c=<código>&i=<instancia>`.
- **Seguir al tablero:** después de una mudanza, `tablero://move?u=<dirección>&i=<instancia>` lleva la app de otra computadora a la casa nueva, si es el mismo tablero. `GET /home` dice desde cuándo vive ahí (`since`) y qué llaves ya pasaron su prueba (`arrived`).
- **Repetir sin miedo:** crear y cambiar piden `Idempotency-Key`. La misma llave devuelve la misma respuesta.
- **Traer lo de antes:** el dueño puede enviar `X-At` con la fecha en que pasó, y `former_keys` al crear una tarea. Esas claves siguen abriéndola.
- **Errores:** `{ "error": { "code", "message", "details" } }`. 400 y 422 datos, 401 y 403 permiso, 404 no existe, 409 choque, 413 muy grande.
- **En vivo:** `GET /events?since=<seq>` envía los cambios por SSE. `seq` sale de `GET /overview`.
- **Por significado:** con el componente opcional instalado, `GET /search` también trae lo que significa lo mismo sin tener las palabras (`meaning: true`), y `POST /tasks` devuelve `similar` con hasta cinco tareas parecidas. Ambos miran solo los espacios que la llave puede leer. `GET /search/meaning` dice si está apagado, preparando el tablero, listo o con error, y dónde corre.
- **Fechas en palabras:** al crear o cambiar una tarea, `due_text` («el viernes», «antes del 15», «fin de mes») en lugar de `due_date`; el servidor la lee en su día y responde `when: { phrase, has_time }`. Con `date_in_title: true` la lee del título y la saca de él. La hora no se guarda. `GET /due?text=` la lee sin guardar nada.
- **Fuera del trabajo:** un espacio con `outside_work` (Vida) no sale en las vistas de trabajo. `GET /tasks?work=1` lo deja fuera si no se pide un espacio o un proyecto. `GET /life` da sus tareas por fecha (`late`, `today`, `week`, `later`, `none`, `done` de los últimos 30 días) y `GET /life/reminders?since=&until=` los avisos de la víspera (19:00) y de la mañana (08:00). Ocultarlo es cosa de cada equipo: no está en el tablero.
- **Versiones:** `PUT /documents/:id` pide `base_version`. Si no se puede juntar, responde 409 `version_conflict` con `current_version`, `current_body`, `base_body` y `draft_id`.

| Grupo | Rutas |
|---|---|
| Servidor | `GET /healthz`, `/me`, `/instance/fingerprint`, `/storage`; `PUT /limits` |
| Equipos y llaves | `POST /pair`, `/pairing-codes`; `GET` `POST` `DELETE /tokens`, `POST /tokens/:id/restore` (un minuto, para deshacer) |
| Espacios y etiquetas | `/spaces`, `/statuses`, `/labels` |
| «Cómo va» | `GET /overview` |
| Proyectos | `/projects`, y sobre uno: `archive`, `restore`, `note`, `icon`, `icon-auto`, `launch`, `pages`, `repos` |
| Páginas y textos | `/pages/:id`; `/documents/:id`, `ops`, `versions`, `restore` |
| Vida | `GET /due`, `/life`, `/life/reminders` |
| Tareas | `/tasks`, y sobre una: `start`, `move`, `done`, `cancel`, `block`, `unblock`, `note`, `convert`, `project`, `order`, `archive`, `restore` |
| Comentarios | `/comments` |
| Adjuntos | `/attachments`, `content` (acepta rangos), `text`, `links` (enlaces firmados para `/files/:id`) |
| Historia | `/events`, `/history`, `/search`, `/search/meaning`, `/search/misses`, `/read-marks` |
| Recolector | `POST /activity/commits`, `/activity/heartbeat` |
| Conexiones, solo dueño | `GET` `POST` `DELETE /connections/jira`, `PUT /connections/jira/token`, `POST` a `read` y `restore` (un minuto, para deshacer) |
| Copias, solo dueño | `GET` `POST /backups`, `PATCH /backups`, `/backups/passphrase`, `passphrase/check`, `place`, `disks`, `verify`, `single`, `single/link`, `single/:id`; en un tablero vacío, `POST /restore/check` y `/restore` |
