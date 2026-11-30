#!/usr/bin/env bash
# Mezuzah Checker – installs the local AI (Ollama + Qwen) on Ubuntu, and lets the app connect to it.
# Open it once:  bash ~/Downloads/install-ai-ubuntu.sh   (it asks for your computer password once)
# Everything stays on this computer. Running it again is safe: it only does what is missing.
MODEL="qwen3.5:4b"
ORIGINS="https://moamar2458.github.io"

# opened by a double-click without a terminal: open one, so the password can be typed
if [ ! -t 0 ] && command -v gnome-terminal >/dev/null; then exec gnome-terminal -- bash "$0" "$@"; fi

say() { echo; echo "== $*"; }
fail() { echo; echo "!! $*"; echo; read -rp "לחץ Enter לסגירה / Press Enter to close " _; exit 1; }

say "מתקין בינה מלאכותית מקומית לבודק המזוזות / Installing the local AI for the mezuzah checker"

if ! command -v curl >/dev/null; then sudo apt-get update && sudo apt-get install -y curl || fail "לא ניתן להתקין curl"; fi

if ! command -v ollama >/dev/null; then
  say "1/3 מתקין את Ollama / Installing Ollama (needs the internet and your password)"
  curl -fsSL https://ollama.com/install.sh | sh || fail "ההתקנה של Ollama נכשלה / Ollama install failed"
else
  say "1/3 Ollama כבר מותקן / Ollama is already installed"
fi

say "2/3 מפעיל את Ollama עם המחשב, ומאפשר לאתר של הבודק להתחבר / Starting Ollama with the computer + OLLAMA_ORIGINS"
ENVS="OLLAMA_ORIGINS=$ORIGINS OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0"
if command -v systemctl >/dev/null && systemctl list-unit-files ollama.service 2>/dev/null | grep -q '^ollama.service'; then
  # the system service (made by the Ollama installer): the settings go into the service itself, and it starts with the computer
  sudo mkdir -p /etc/systemd/system/ollama.service.d
  { echo "[Service]"; for e in $ENVS; do echo "Environment=\"$e\""; done; } | sudo tee /etc/systemd/system/ollama.service.d/mezuzah-checker.conf >/dev/null
  sudo systemctl daemon-reload
  sudo systemctl unmask ollama >/dev/null 2>&1
  sudo systemctl enable ollama >/dev/null 2>&1 || fail "לא ניתן להפעיל את Ollama עם המחשב / could not enable the service"
  sudo systemctl restart ollama
  systemctl is-enabled ollama >/dev/null 2>&1 && echo "   ✓ Ollama starts by itself when the computer starts"
  systemctl show ollama -p Environment | grep -q "OLLAMA_ORIGINS=$ORIGINS" && echo "   ✓ OLLAMA_ORIGINS=$ORIGINS is set for the service"
elif command -v systemctl >/dev/null; then
  # no system service: a service of this user, started with the computer (linger) – with the setting inside it
  OLL=$(command -v ollama)
  mkdir -p ~/.config/systemd/user
  { echo "[Unit]"; echo "Description=Ollama (for the mezuzah checker)"; echo "After=network-online.target"; echo "[Service]"; echo "ExecStart=$OLL serve"; for e in $ENVS; do echo "Environment=\"$e\""; done; echo "Restart=always"; echo "RestartSec=3"; echo "[Install]"; echo "WantedBy=default.target"; } > ~/.config/systemd/user/ollama.service
  sudo loginctl enable-linger "$USER" >/dev/null 2>&1
  pkill -f "ollama serve" 2>/dev/null; sleep 1
  systemctl --user daemon-reload && systemctl --user enable --now ollama || fail "לא ניתן להפעיל את Ollama / could not start Ollama"
  echo "   ✓ Ollama starts by itself when the computer starts (user service)"
else
  grep -q OLLAMA_ORIGINS ~/.profile 2>/dev/null || echo "export $ENVS" >> ~/.profile
  grep -q "ollama serve" ~/.profile 2>/dev/null || echo '(pgrep -f "ollama serve" >/dev/null || nohup ollama serve >/dev/null 2>&1 &)' >> ~/.profile
  export $ENVS; (nohup ollama serve >/dev/null 2>&1 &)
fi
for i in $(seq 30); do curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null && break; sleep 1; done
curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null || fail "Ollama לא עלה / Ollama did not start"

say "3/3 מוריד את Qwen ($MODEL, בערך 3.4GB – זה לוקח זמן) / Downloading Qwen"
ollama pull "$MODEL" || fail "ההורדה של Qwen נכשלה / Qwen download failed"

CODE=$(curl -s -m 3 -o /dev/null -w "%{http_code}" -H "Origin: $ORIGINS" http://127.0.0.1:11434/api/tags)
[ "$CODE" = "200" ] || fail "האתר עדיין חסום ($CODE) – Ollama לא קיבל את OLLAMA_ORIGINS / the site is still blocked"
echo "   ✓ the checker site can reach Qwen (200)"

say "✓ הכול מוכן! חזור לבודק המזוזות – יופיע שם 'מחובר'. / All done! Go back to the checker: it shows 'connected'."
read -rp "לחץ Enter לסגירה / Press Enter to close " _
