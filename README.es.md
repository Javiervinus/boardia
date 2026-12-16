<div align="center">

<img src="docs/images/icon.png" width="96" alt="">

# Boardia

**Un tablero de tareas para personas y agentes: tus agentes de código lo mantienen al día y tú siempre sabes dónde quedó cada proyecto.**

[Pruébalo](#pruébalo) ·
[Tu propio tablero](#tu-propio-tablero) ·
[Conecta a tus agentes](#conecta-a-tus-agentes) ·
[App de escritorio](#app-de-escritorio) ·
[English](README.md)

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png" width="860" alt="El tablero de muestra, con las tareas de todos los proyectos en columnas por estado">
</picture>

</div>

> [!NOTE]
> La interfaz está solo en español: las pantallas, el comando `boardia`, la skill para agentes y los documentos de
> `docs/`. El código está en inglés.

## Qué es

Tienes varios proyectos en marcha y agentes como Claude Code o Codex trabajando en ellos en muchas
conversaciones. Días después ya no recuerdas dónde quedó cada uno.

Boardia guarda eso en un solo lugar. Los agentes dejan una nota corta, «dónde quedó», desde la terminal
mientras trabajan; tú abres el tablero, ves qué se movió y qué falta para lanzar, y editas lo que quieras a mano.

Es solo un tablero: nada de lo que se escriba ahí pone a trabajar a un agente. No hay preguntas que responder,
aprobaciones ni ejecuciones.

**Es para** una persona con varios proyectos que trabaja con agentes que pueden usar una terminal. No es una
herramienta de equipo: hay un solo dueño, sin cuentas, roles ni responsables.

## Qué hace

- **Dónde quedó.** Cada tarea y cada proyecto tiene una nota vigente, con su historial.
- **Resumen y tablero.** Qué se movió desde tu última visita, qué está bloqueado, qué vence y qué falta para
  lanzar. Las tareas pueden tener subtareas, fechas, etiquetas, dependencias y adjuntos.
- **Páginas.** Cada proyecto y cada tarea tiene una página, que editas a la vista o que un agente edita en Markdown.
- **Un comando para agentes.** `boardia` hace todo desde la terminal, con salida en JSON y una llave propia que no puede
  tocar los ajustes del dueño.
- **Commits.** Un commit con la clave de una tarea en su mensaje (`FARO-12`) aparece en esa tarea.
- **Jira, si lo usas.** Tu sprint activo junto al tablero.
- **Tus datos se quedan contigo.** Un archivo SQLite y una carpeta de adjuntos en tu computadora, con copias
  cifradas a una carpeta o a un servidor SFTP.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-dark.png">
  <img src="docs/images/task-light.png" width="860" alt="Una tarea de muestra abierta, con su nota, página, subtareas y actividad">
</picture>

## Pruébalo

Hacen falta [Git](https://git-scm.com), [Node.js 26](https://nodejs.org) o más nuevo y
[pnpm](https://pnpm.io/es/installation).

```sh
git clone https://github.com/Javiervinus/boardia.git
cd boardia
pnpm install
pnpm ui:build
node scripts/sample.ts ./data                            # un tablero inventado; muestra un código
node apps/server/src/main.ts serve --data ./data         # déjalo corriendo
```

Abre `http://127.0.0.1:4630/#code=<código>` con el código que mostró. Ese navegador queda conectado.

Cada código sirve una vez y dura 10 minutos. Para conectar otro navegador o el comando, saca uno nuevo en la app:
**Ajustes → Dispositivos → Agregar un dispositivo**.

Para usar otro puerto, agrega `--port 4700`. Para empezar de nuevo, apaga el servidor y borra `data`.

## Tu propio tablero

Igual que arriba, con `init` en lugar de la muestra y una carpeta fuera del repositorio:

```sh
node apps/server/src/main.ts init --data ~/boardia-data --owner Ana      # muestra un código
node apps/server/src/main.ts serve --data ~/boardia-data
```

Abre la misma dirección con su código, elige **Empezar de cero** y crea tu primer proyecto: los ajustes aparecen
después. La carpeta que propone es una que tus agentes ven. La carpeta **Empresa** no la ven, salvo que lo cambies.

- **Déjalo encendido** en Linux con las [plantillas de systemd](deploy/systemd/README.md).
- **Úsalo desde otros equipos** con una red privada con HTTPS, como `tailscale serve`. El servidor solo escucha en
  `127.0.0.1`. No lo abras a internet.
- **Configura las copias** en Ajustes → Respaldo, o mira [copias y mudanza](docs/backups.md).

## Conecta a tus agentes

Con el servidor corriendo, instala el comando en otra terminal, desde la carpeta `boardia`:

```sh
node scripts/install-cli.ts --dir ~/.local/bin           # esa carpeta debe estar en tu PATH
boardia device pair http://127.0.0.1:4630 <código nuevo> # tú, el dueño; el código sin su espacio
boardia key create "Agentes" --save agent                # la llave que tus agentes usan todos los días
```

Crea un proyecto y enlaza la carpeta donde vive su código:

```sh
boardia --profile owner project add LAMP "Lámpara de mesa"
cd ~/mi-proyecto
boardia project link LAMP
boardia context                                               # lo primero que lee un agente
```

Después enséñale a tu agente a usarlo con la skill, en la carpeta donde él busca sus skills. Para Claude Code,
en ese proyecto:

```sh
node <ruta de boardia>/scripts/build-skill.ts --dir .claude/skills/boardia
```

Escribe `SKILL.md`, que le dice al agente cuándo dejar una nota y cuándo crear una tarea, y
`claude-code-hooks.json`, un gancho opcional para tu configuración de Claude Code que muestra el estado del proyecto
al empezar cada sesión. Cualquier otro agente que corra comandos puede seguir el mismo `SKILL.md`.

Esto es lo que corre un agente mientras trabaja:

```sh
boardia task add "Elegir el foco"
boardia task start LAMP-1 --note "Hecho: lista de opciones. Sigue: comparar precios."
boardia task done LAMP-1 --evidence "Comparé tres modelos"
```

`boardia collect` envía al tablero los commits recientes de las carpetas enlazadas. Las plantillas de systemd incluyen un
temporizador que lo corre por ti. `boardia --help` muestra todo.

## App de escritorio

Con el navegador basta. También hay una app de Mac y Windows, hecha con [Tauri](https://tauri.app), que lleva su
propio servidor. No hay instaladores para bajar; se compila desde el código, con [Rust](https://rustup.rs) y los
[requisitos de Tauri](https://tauri.app/es/start/prerequisites/):

```sh
pnpm install
pnpm server:build
node scripts/fetch-node.ts
pnpm --filter @task-board/desktop build:mac              # en una Mac
```

La app queda en `apps/desktop/src-tauri/target/release/bundle/macos`. No está firmada con una cuenta de
desarrollador de Apple.

## Cómo está hecho

TypeScript que Node corre directo, SQLite, [Hono](https://hono.dev) y React.

| Carpeta | Qué tiene |
|---|---|
| `packages/core` | Contratos, reglas, textos, formato Markdown y cliente de la API |
| `packages/db` | SQLite. Es lo único que toca la base |
| `packages/connectors` | Lector de commits, Jira y buscador de logos |
| `packages/skill` | Skill y gancho para agentes |
| `packages/ui-web` | Las pantallas |
| `packages/tokens` | Colores, tiempos y movimiento |
| `apps/server` | API, eventos en vivo, adjuntos y copias |
| `apps/cli` | El comando `boardia` |
| `apps/desktop` | La app de escritorio |
| `deploy` | Plantillas para dejarlo encendido |

`pnpm check` revisa tipos y corre las pruebas.

Documentos: [configuración](docs/configuration.md) · [decisiones](docs/decisions.md) · [API](docs/api.md) ·
[qué texto se acepta](docs/markdown.md) · [copias y mudanza](docs/backups.md) ·
[prueba de la app de escritorio](docs/desktop-test.md)

## Licencia

[MIT](LICENSE)
