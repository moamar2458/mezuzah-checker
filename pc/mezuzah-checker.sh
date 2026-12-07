#!/bin/bash
# Mezuzah Checker – what the desktop icon runs (Ubuntu): finds Node.js and starts the desktop program (pc/desktop.js).
HERE="$(dirname "$(readlink -f "$0")")"
# Node from the snap is run by its own file (the snap's starter can fail when it is opened from an icon)
for n in /snap/node/current/bin/node "$(command -v node)" /usr/bin/node /usr/local/bin/node; do
  [ -n "$n" ] && [ -x "$n" ] && "$n" --version >/dev/null 2>&1 && exec "$n" "$HERE/desktop.js"
done
zenity --error --title="בודק מזוזות" --width=420 --text="Node.js לא מותקן במחשב, ולכן הבודק לא יכול לפתוח.

פתח טרמינל (Ctrl+Alt+T), הקלד:
sudo apt install nodejs
ולחץ Enter. אחר כך פתח שוב את הבודק."
exit 1
