<div align="center">

<img src="docs/images/icon.png" width="96" alt="">

# Boardia

**A task board for people and agents: your coding agents keep it up to date, so you always know where each project was left.**

[Try it](#try-it) ·
[Your own board](#your-own-board) ·
[Connect your agents](#connect-your-agents) ·
[Desktop app](#desktop-app) ·
[Español](README.es.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/board-dark.png">
  <img src="docs/images/board-light.png" width="860" alt="The sample board, with the tasks of every project in columns by status">
</picture>

</div>

> [!IMPORTANT]
> **The interface is in Spanish only**: the screens, the `boardia` command, the skill for agents and the
> documents in `docs/`. This README and the code are in English.

## What it is

You have several projects going, and agents such as Claude Code or Codex working on them in many
conversations. Days later, you no longer remember where each one was left.

Boardia keeps that in one place. Agents write a short "where it was left" note from the terminal as
they work; you open the board, see what moved and what is missing to launch, and edit anything by hand.

It is only a board: nothing written in it makes an agent start working. There are no prompts to answer,
approvals or runs.

**It is for** one person with several projects who works with agents that can use a terminal. It is not a
team tool: there is one owner, with no accounts, roles or assignees.

## What it does

- **Where it was left.** Every task and project has one current note, with its history.
- **Overview and board.** What moved since your last visit, what is blocked, what is due and what is left to
  launch. Tasks can have subtasks, dates, labels, dependencies and attachments.
- **Pages.** Each project and task has a page, edited visually or as Markdown by an agent.
- **A command for agents.** `boardia` does everything from the terminal, with JSON output and a key of its own that
  cannot touch the owner's settings.
- **Commits.** A commit whose message has a task key (`FARO-12`) shows up in that task.
- **Jira, if you use it.** Your active sprint next to the board.
- **Your data stays with you.** One SQLite file and a folder of attachments on your computer, with encrypted
  backups to a folder or an SFTP server.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/task-dark.png">
  <img src="docs/images/task-light.png" width="860" alt="A sample task open, with its note, page, subtasks and activity">
</picture>

## Try it

You need [Git](https://git-scm.com), [Node.js 26](https://nodejs.org) or newer and
[pnpm](https://pnpm.io/installation).

```sh
git clone https://github.com/Javiervinus/boardia.git
cd boardia
pnpm install
pnpm ui:build
node scripts/sample.ts ./data                            # an invented board; prints a code
node apps/server/src/main.ts serve --data ./data         # leave it running
```

Open `http://127.0.0.1:4630/#code=<code>` with the code it printed. That browser stays connected.

Each code works once and lasts 10 minutes. To connect another browser or the command, get a new one in the app:
**Ajustes → Dispositivos → Agregar un dispositivo** (Settings → Devices → Add a device).

To use another port, add `--port 4700`. To start over, stop the server and delete `data`.

## Your own board

Same as above, with `init` instead of the sample and a folder outside the repository:

```sh
node apps/server/src/main.ts init --data ~/boardia-data --owner Ana      # prints a code
node apps/server/src/main.ts serve --data ~/boardia-data
```

Open the same address with its code, choose **Empezar de cero** (start from scratch) and create your first project:
the settings appear after that. The folder it suggests is one your agents can see. They do not see
**Empresa** (company) unless you change that.

- **Keep it running** on Linux with the [systemd templates](deploy/systemd/README.md).
- **Use it from other devices** through a private network with HTTPS, such as `tailscale serve`. The server only
  listens on `127.0.0.1`. Do not open it to the internet.
- **Set up backups** in Ajustes → Respaldo, or see [backups and moving](docs/backups.md).

## Connect your agents

With the server running, install the command in another terminal, from the `boardia` folder:

```sh
node scripts/install-cli.ts --dir ~/.local/bin           # that folder must be in your PATH
boardia device pair http://127.0.0.1:4630 <new code>     # you, the owner; the code without its space
boardia key create "Agentes" --save agent                # the key your agents use every day
```

Create a project and link the folder where its code lives:

```sh
boardia --profile owner project add LAMP "Desk lamp"
cd ~/my-project
boardia project link LAMP
boardia context                                               # what an agent reads first
```

Then teach your agent to use it with the skill, in the folder where your agent looks for skills. For Claude
Code, in that project:

```sh
node <path to boardia>/scripts/build-skill.ts --dir .claude/skills/boardia
```

It writes `SKILL.md`, which tells the agent when to leave a note and when to create a task, and
`claude-code-hooks.json`, an optional hook for your Claude Code settings that shows the project's state at the
start of each session. Any other agent that runs commands can follow the same `SKILL.md`.

This is what an agent runs as it works:

```sh
boardia task add "Choose the bulb"
boardia task start LAMP-1 --note "Hecho: lista de opciones. Sigue: comparar precios."
boardia task done LAMP-1 --evidence "Compared three models"
```

`boardia collect` sends the recent commits of the linked folders to the board. The systemd templates include a timer
that runs it for you. `boardia --help` lists everything.

## Desktop app

The browser is enough. There is also a Mac and Windows app, built with [Tauri](https://tauri.app), that carries
its own server. There are no installers to download; it is built from the code, with
[Rust](https://rustup.rs) and Tauri's [prerequisites](https://tauri.app/start/prerequisites/):

```sh
pnpm install
pnpm server:build
node scripts/fetch-node.ts
pnpm --filter @task-board/desktop build:mac              # on a Mac
```

The app is left in `apps/desktop/src-tauri/target/release/bundle/macos`. It is not signed with an Apple
developer account.

## How it is built

TypeScript that Node runs directly, SQLite, [Hono](https://hono.dev) and React.

| Folder | What it has |
|---|---|
| `packages/core` | Contracts, rules, texts, Markdown format and API client |
| `packages/db` | SQLite. The only part that touches the database |
| `packages/connectors` | Commit reader, Jira and logo finder |
| `packages/skill` | Skill and hook for agents |
| `packages/ui-web` | The screens |
| `packages/tokens` | Colors, timing and motion |
| `apps/server` | API, live events, attachments and backups |
| `apps/cli` | The `boardia` command |
| `apps/desktop` | The desktop app |
| `deploy` | Templates to keep it running |

`pnpm check` checks the types and runs the tests.

Documents, in Spanish: [configuration](docs/configuration.md) · [decisions](docs/decisions.md) ·
[API](docs/api.md) · [accepted text](docs/markdown.md) · [backups and moving](docs/backups.md) ·
[desktop app test](docs/desktop-test.md)

## License

[MIT](LICENSE)
