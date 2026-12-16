# Copias y mudanza

Cada noche sale una copia cifrada al destino que elijas. Se sincronizan las copias, **nunca la carpeta de datos en uso**.

## Destinos

| Destino | Ejemplo |
|---|---|
| Carpeta: otro disco, o una que sincronicen iCloud, Dropbox o similares | `/mnt/copias/tablero` |
| Servidor por SSH | `sftp://copias@servidor/tablero` |
| Igual, desde la carpeta personal de ese usuario | `sftp://copias@servidor/~/tablero` |

Se elige al encender el servidor (`--backup-to`, y `--backup-name` para ponerle un nombre), en Ajustes, Respaldo, o con `boardia`. Lo elegido después manda y queda en `config.json`.

```sh
boardia --profile owner backup places          # lugares ya usados y otros discos del servidor
boardia --profile owner backup place <lugar>   # lo prueba y lo usa desde ahora
```

Otro tipo de destino es una clase más en `apps/server/src/destinations.ts`, con cuatro funciones: listar, guardar, traer y borrar.

## Contraseña

```sh
boardia --profile owner backup passphrase <archivo>
```

- **El servidor no la guarda.** Con ella cierra una llave `age`; cada noche cifra con la parte pública. Quien entre al servidor o al destino no puede abrir las copias con lo que hay ahí.
- **Guárdala fuera de tus dispositivos.** Sin ella ninguna copia se abre. Cuando ya está guardada: `boardia --profile owner backup set --kept on`.
- `boardia --profile owner backup check <archivo>` dice si la de ese archivo es la del respaldo, sin mostrarla.
- La app de escritorio la guarda también en el llavero del sistema, para mostrarla, copiarla o imprimirla desde Ajustes, Respaldo.
- Cambiarla pide la actual, y la nueva también abre las copias anteriores.
- Si se pierde, borra `backup_key` y `backup_recipient` de `secrets.json`, pon una nueva y usa otra carpeta de destino.

## Qué queda y cuánto ocupa

Una copia por día a la hora elegida. Quedan los últimos siete días y una por semana durante 2, 6 o 26 semanas.

```sh
boardia --profile owner backup on                               # off la apaga; las copias se quedan
boardia --profile owner backup set --hour 3 --weeks 6 --max 10  # hora del servidor, semanas, tope en GB
boardia --profile owner backup status                           # cómo van, cuándo salió la última y cuánto ocupan
```

 Cada adjunto se sube una sola vez. Antes de pasar del tope (10 GB) se borran las más viejas; si aun así no cabe, no se sube y `boardia status` lo dice.

```text
board.json                  a qué tablero pertenece
key.age                     la llave, cerrada con la contraseña
daily/<fecha>.tbk.age       datos
daily/<fecha>.json          lista de adjuntos de esa copia
blobs/<huella>.age          adjuntos
```

Son archivos `age` normales: el programa `age` también los abre.

## Comprobar y restaurar

```sh
boardia --profile owner backup create
boardia --profile owner backup verify                                # la última está completa
boardia --profile owner backup verify --passphrase-file <archivo>    # la abre entera
boardia backup restore --from <destino> --data <carpeta vacía> --passphrase-file <archivo>
```

Restaurar muestra cuántas filas y adjuntos volvieron. `--json` da conteos y huellas por tabla, iguales a los de `GET /instance/fingerprint` en el momento de la copia.

**Un tablero restaurado no hace copias hasta que eliges dónde**, en Ajustes, Respaldo. Así no escribe encima de las del original, aunque enciendas el servidor con `--backup-to`. Vale también si lo abres desde la primera pantalla.

## Mudarse

`boardia --profile owner backup create --single tablero.tbk.age --passphrase-file <archivo>` deja todo en un archivo, con la contraseña del respaldo. También sale de Ajustes, Otra computadora, «Llevarlo a otra computadora». Restáuralo en la otra computadora y enciende ahí el servidor, o ábrelo desde la primera pantalla de un tablero vacío: tus dispositivos siguen conectados. Con `--plain` sale sin contraseña y sin secretos.

**Lo de Jira no va en ninguna copia**, ni la llave ni las tareas que llegaron. Después de mudarte, conéctalo otra vez en Ajustes, Jira y repos.

## Un servidor SSH solo para copias

Crea un usuario sin contraseña ni terminal, con su propia llave, que solo vea su carpeta. En el servidor, como root:

```sh
adduser --system --group --home /srv/task-board --no-create-home --shell /usr/sbin/nologin task-board
install -d -m 755 /srv/task-board /srv/task-board/.ssh
install -d -m 700 -o task-board -g task-board /srv/task-board/copies
echo 'restrict ssh-ed25519 …' > /srv/task-board/.ssh/authorized_keys
chmod 644 /srv/task-board/.ssh/authorized_keys
```

En `/etc/ssh/sshd_config.d/70-task-board.conf`; revísalo con `sshd -t` antes de recargar, y no cierres tu sesión hasta probar que otra entra:

```text
Match User task-board
    ForceCommand internal-sftp
    ChrootDirectory /srv/task-board
```

El destino queda `sftp://task-board@servidor/copies/mi-tablero`. Si necesitas una llave, un puerto o un nombre distintos, ponlos en un archivo aparte con formato de `ssh_config` y pásalo con `--backup-ssh-config`.
