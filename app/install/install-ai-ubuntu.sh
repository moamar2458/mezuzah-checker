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

say "2/3 מאפשר לאתר של הבודק להתחבר / Letting the checker site connect (OLLAMA_ORIGINS)"
if command -v systemctl >/dev/null && systemctl list-unit-files ollama.service >/dev/null 2>&1 && [ -n "$(systemctl list-unit-files ollama.service | grep ollama)" ]; then
  sudo mkdir -p /etc/systemd/system/ollama.service.d
  # also: less memory (one model, one question at a time, a smaller memory for the model) – for PCs without much memory
  printf '[Service]\nEnvironment="OLLAMA_ORIGINS=%s"\nEnvironment="OLLAMA_MAX_LOADED_MODELS=1"\nEnvironment="OLLAMA_NUM_PARALLEL=1"\nEnvironment="OLLAMA_FLASH_ATTENTION=1"\nEnvironment="OLLAMA_KV_CACHE_TYPE=q8_0"\n' "$ORIGINS" | sudo tee /etc/systemd/system/ollama.service.d/mezuzah-checker.conf >/dev/null
  sudo systemctl daemon-reload && sudo systemctl enable ollama >/dev/null 2>&1; sudo systemctl restart ollama
else
  # no system service: start it for this user, with the setting
  grep -q OLLAMA_ORIGINS ~/.profile 2>/dev/null || printf 'export OLLAMA_ORIGINS="%s" OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0\n' "$ORIGINS" >> ~/.profile
  export OLLAMA_ORIGINS="$ORIGINS" OLLAMA_MAX_LOADED_MODELS=1 OLLAMA_NUM_PARALLEL=1 OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0; (nohup ollama serve >/dev/null 2>&1 &)
fi
for i in $(seq 30); do curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null && break; sleep 1; done
curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null || fail "Ollama לא עלה / Ollama did not start"

say "3/3 מוריד את Qwen ($MODEL, בערך 3.4GB – זה לוקח זמן) / Downloading Qwen"
ollama pull "$MODEL" || fail "ההורדה של Qwen נכשלה / Qwen download failed"

CODE=$(curl -s -m 3 -o /dev/null -w "%{http_code}" -H "Origin: $ORIGINS" http://127.0.0.1:11434/api/tags)
[ "$CODE" = "200" ] || fail "האתר עדיין חסום ($CODE) / the site is still blocked"

say "✓ הכול מוכן! חזור לבודק המזוזות – יופיע שם 'מחובר'. / All done! Go back to the checker: it shows 'connected'."
read -rp "לחץ Enter לסגירה / Press Enter to close " _
