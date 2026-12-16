# Dejarlo encendido en Linux

Plantillas para systemd, como tu usuario. Cambia `%h/boardia` si el código está en otra carpeta, y la ruta de `node`.

```sh
cp deploy/systemd/*.service deploy/systemd/*.timer ~/.config/systemd/user/
mkdir -p ~/.config/task-board && chmod 700 ~/.config/task-board
printf 'TASKBOARD_DATA=%s\n' "$HOME/.local/share/task-board" > ~/.config/task-board/server.env
systemctl --user daemon-reload
systemctl --user enable --now task-board.service task-board-collect.timer
```
