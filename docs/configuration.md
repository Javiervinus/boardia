# Configuración

Todo destino se configura; no hay direcciones fijas en el código.

| Servidor | Para qué |
|---|---|
| `TASKBOARD_DATA` | Carpeta de datos |
| `TASKBOARD_PORT` | Puerto, 4630 si no se dice otro. Solo escucha en `127.0.0.1` |
| `TASKBOARD_WEB` | Carpeta con las pantallas ya armadas, `packages/ui-web/dist` si no se dice otra |
| `TASKBOARD_BACKUP_TO` | Carpeta o `sftp://usuario@servidor/ruta` |
| `TASKBOARD_BACKUP_SSH_CONFIG` | Archivo de configuración de SSH para ese destino |
| `TASKBOARD_BACKUP_MAX_GB` | Tope de espacio, 10 si no se dice otro |
| `TASKBOARD_BACKUP_HOUR` | Hora local de la copia diaria, 3 si no se dice otra |

Salvo `TASKBOARD_WEB`, cada una vale también como opción de `serve`: `--data`, `--port`, `--backup-to` y las demás.

| Comando | Para qué |
|---|---|
| `TASKBOARD_URL`, `TASKBOARD_TOKEN` | Servidor y llave, en lugar del perfil guardado. La llave guardada nunca va a otra dirección |
| `TASKBOARD_PROFILE` | Perfil que se usa |
| `TASKBOARD_CONFIG` | Archivo de configuración |
| `TASKBOARD_SESSION` | Nombre de la sesión, para saber qué tarea empezó |

| App de escritorio | Para qué |
|---|---|
| `TASKBOARD_URL`, `TASKBOARD_CODE` | Dirección y código para conectarse sola la primera vez |
| `TASKBOARD_DEFAULT_URL` | Al compilar: dirección que aparece ya escrita |
| `TASKBOARD_BACKGROUND=1` | Abre sin ponerse delante |

El nombre del producto y el del comando se cambian en `packages/core/src/brand.ts`: de ahí los toman la ayuda, los mensajes, la skill y los instaladores.

Los nombres viejos del comando son opcionales: `node scripts/install-cli.ts --alias bb --alias tb` (igual en `scripts/build-cli.ts`). Al instalar de nuevo se conservan los que ya estaban. Si en la carpeta hay un programa ajeno con ese nombre, el instalador avisa y no lo toca.

## Buscar por significado

Es opcional. Sin ella, la búsqueda va por palabras.

```sh
node scripts/install-meaning.ts --data <carpeta de datos>       # con --cpu no usa la tarjeta de video
```

Baja una vez el motor (node-llama-cpp) y el modelo (multilingual-e5-large-instruct) y los deja en la carpeta de datos. Desde ahí todo corre en esa computadora.

## El comando en otra computadora

`pnpm cli:build` deja el comando en `dist/cli`, en un solo archivo. Copia esa carpeta a una computadora con Node 24 o más y ponla en el `PATH`.
