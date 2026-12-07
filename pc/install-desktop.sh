#!/bin/bash
# Mezuzah Checker – puts the icon on the desktop and in the apps menu (Ubuntu). Run once:  bash pc/install-desktop.sh
# One click on the icon: the checker opens in its own window with everything it needs; closing the window closes it all.
set -e
ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
chmod +x "$ROOT/pc/mezuzah-checker.sh"
ENTRY="[Desktop Entry]
Type=Application
Version=1.0
Name=בודק מזוזות
Name[en]=Mezuzah Checker
GenericName=בדיקת מזוזות
Comment=בודק מזוזות – עם Qwen וספריית סת״ם
Comment[en]=Mezuzah checker with Qwen and the STaM library
Exec=$ROOT/pc/mezuzah-checker.sh
Icon=$ROOT/app/icon.svg
Terminal=false
Categories=Utility;
Keywords=mezuzah;sofer;stam;מזוזה;סופר;סתם;
StartupNotify=true
StartupWMClass=MezuzahChecker"
mkdir -p ~/.local/share/applications
echo "$ENTRY" > ~/.local/share/applications/mezuzah-checker.desktop
command -v update-desktop-database >/dev/null && update-desktop-database ~/.local/share/applications >/dev/null 2>&1 || true
DESK="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"
if [ -d "$DESK" ]; then
  echo "$ENTRY" > "$DESK/mezuzah-checker.desktop"
  chmod +x "$DESK/mezuzah-checker.desktop"
  gio set "$DESK/mezuzah-checker.desktop" metadata::trusted true 2>/dev/null || true   # GNOME: "allow launching"
fi
echo "✓ The icon 'בודק מזוזות' is in the apps menu${DESK:+ and on the desktop ($DESK)}."
