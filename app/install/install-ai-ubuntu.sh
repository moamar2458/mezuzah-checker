#!/usr/bin/env bash
# Mezuzah Checker – installs the local AI (Ollama + Qwen) and the scanner helper on Ubuntu, and lets the app connect to them.
# Open it once:  bash ~/Downloads/install-ai-ubuntu.sh   (it asks for your computer password once)
# Only the PC helper (scanner + Hebrew voice):  bash ~/Downloads/install-ai-ubuntu.sh --scanner
# Everything stays on this computer. Running it again is safe: it only does what is missing.
# The Qwen size is chosen by how strong this computer is (the app chooses the same way):
#   graphics card 20GB+ → 27b · 9GB+ (or no card and 48GB RAM) → 9b · 4GB+ (or 12GB RAM) → 4b · weaker → 2b
pick_model() {
  local vram=0 v ram
  if command -v nvidia-smi >/dev/null 2>&1; then v=$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | sort -n | tail -1); v=${v%%.*}; [ -n "$v" ] && vram=$v; fi
  for f in /sys/class/drm/card*/device/mem_info_vram_total; do [ -r "$f" ] || continue; v=$(( $(cat "$f") / 1048576 )); [ "$v" -gt "$vram" ] && vram=$v; done
  ram=$(awk '/MemTotal/{print int($2/1048576)}' /proc/meminfo); vram=$(( vram / 1024 ))
  if [ "$vram" -ge 20 ]; then echo qwen3.5:27b
  elif [ "$vram" -ge 9 ] || { [ "$vram" -eq 0 ] && [ "$ram" -ge 48 ]; }; then echo qwen3.5:9b
  elif [ "$vram" -ge 4 ] || [ "$ram" -ge 12 ]; then echo qwen3.5:4b
  else echo qwen3.5:2b; fi
}
MODEL="${MODEL:-$(pick_model)}"
ORIGINS="https://moamar2458.github.io"
SITE="https://moamar2458.github.io/mezuzah-checker/app"
SCAN_PORT=17345
ONLY_SCANNER=0; case "$1" in --scanner|--voice|--helper) ONLY_SCANNER=1;; esac
VOICE_URL="https://huggingface.co/thewh1teagle/piper-he-noa/resolve/main"

# opened by a double-click without a terminal: open one, so the password can be typed
if [ ! -t 0 ] && command -v gnome-terminal >/dev/null; then exec gnome-terminal -- bash "$0" "$@"; fi

say() { echo; echo "== $*"; }
fail() { echo; echo "!! $*"; echo; read -rp "לחץ Enter לסגירה / Press Enter to close " _; exit 1; }

say "מתקין בינה מלאכותית מקומית לבודק המזוזות / Installing the local AI for the mezuzah checker"

if ! command -v curl >/dev/null; then sudo apt-get update && sudo apt-get install -y curl || fail "לא ניתן להתקין curl"; fi

# ---------- the scanner helper (SANE): the app scans from the Wi-Fi / USB scanner through it ----------
install_scanner() {
  say "מתקין את עוזר המחשב: סורק + קול עברי / Installing the PC helper: scanner (SANE) + Hebrew voice"
  NEED=""
  command -v scanimage >/dev/null || NEED="$NEED sane-utils"
  dpkg -s sane-airscan >/dev/null 2>&1 || NEED="$NEED sane-airscan"
  command -v python3 >/dev/null || NEED="$NEED python3"
  python3 -c "import ensurepip" >/dev/null 2>&1 || NEED="$NEED python3-venv"
  if [ -n "$NEED" ]; then sudo apt-get update && sudo apt-get install -y $NEED || fail "לא ניתן להתקין את SANE / could not install SANE ($NEED)"; fi
  DIR="$HOME/.local/share/mezuzah-checker"; mkdir -p "$DIR"
  HERE="$(cd "$(dirname "$0")" && pwd)"
  if [ -f "$HERE/scan-helper.py" ]; then cp "$HERE/scan-helper.py" "$DIR/scan-helper.py"
  else curl -fsSL "$SITE/install/scan-helper.py" -o "$DIR/scan-helper.py" || fail "לא ניתן להוריד את עוזר הסורק / could not download the scanner helper"; fi
  # the clear Hebrew voice for the read-out: Piper (offline, free) with the "noa" voice (CC BY 4.0, thewh1teagle/piper-he-noa)
  echo "   מתקין קול עברי ברור להקראה / installing the Hebrew voice (Piper, about 80 MB)"
  [ -x "$DIR/venv/bin/pip" ] || { rm -rf "$DIR/venv"; python3 -m venv "$DIR/venv"; } || fail "לא ניתן ליצור סביבת Python / could not make the Python environment"
  "$DIR/venv/bin/python" -c "import piper" >/dev/null 2>&1 || "$DIR/venv/bin/pip" install -q --upgrade piper-tts || fail "ההתקנה של Piper נכשלה / Piper install failed"
  mkdir -p "$DIR/voice"
  for f in he_IL-noa-medium.onnx he_IL-noa-medium.onnx.json; do
    if [ ! -s "$DIR/voice/$f" ]; then curl -fL --retry 3 -o "$DIR/voice/$f.part" "$VOICE_URL/$f" && mv -f "$DIR/voice/$f.part" "$DIR/voice/$f"; fi
    [ -s "$DIR/voice/$f" ] || fail "ההורדה של הקול נכשלה / the voice download failed"
  done
  mkdir -p ~/.config/systemd/user
  { echo "[Unit]"; echo "Description=Mezuzah Checker scanner helper (SANE)"; echo "After=network-online.target"
    echo "[Service]"; echo "ExecStart=$DIR/venv/bin/python $DIR/scan-helper.py"; echo "Environment=MEZUZAH_SCAN_PORT=$SCAN_PORT"
    echo "Restart=always"; echo "RestartSec=3"; echo "[Install]"; echo "WantedBy=default.target"; } > ~/.config/systemd/user/mezuzah-scan-helper.service
  # starts with the computer, also before you log in (asks for the password only when this is not on yet)
  loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q "=yes" || sudo loginctl enable-linger "$USER" >/dev/null 2>&1
  systemctl --user daemon-reload && systemctl --user enable mezuzah-scan-helper >/dev/null 2>&1 && systemctl --user restart mezuzah-scan-helper \
    || fail "לא ניתן להפעיל את עוזר הסורק / could not start the scanner helper"
  for i in $(seq 15); do curl -s -m 2 http://127.0.0.1:$SCAN_PORT/status >/dev/null && break; sleep 1; done
  curl -s -m 2 -H "Origin: $ORIGINS" http://127.0.0.1:$SCAN_PORT/status | grep -q '"ok": true' || fail "עוזר הסורק לא עלה / the scanner helper did not start"
  echo "   ✓ the scanner helper runs, and starts by itself when the computer starts"
  if curl -s -m 2 -H "Origin: $ORIGINS" http://127.0.0.1:$SCAN_PORT/status | grep -q '"voice": true'; then
    echo "   ✓ הקול העברי מוכן / the Hebrew voice is ready – a test sentence:"
    T="$DIR/voice/test.wav"
    curl -s -m 90 -H "Origin: $ORIGINS" -H "Content-Type: application/json" -d '{"text":"שלום. זו בדיקת הקול של בודק המזוזות. מקום שלוש מתוך שתים עשרה: שורה שתיים, האות ה, במילה והיו."}' -o "$T" http://127.0.0.1:$SCAN_PORT/speak
    (command -v pw-play >/dev/null && pw-play "$T") || (command -v paplay >/dev/null && paplay "$T") || (command -v aplay >/dev/null && aplay -q "$T") || true
  else echo "   ! the Hebrew voice is not ready (the read-out uses the browser's voice)"; fi
  echo "   מחפש סורקים… / looking for scanners…"
  LIST=$(curl -s -m 60 -H "Origin: $ORIGINS" "http://127.0.0.1:$SCAN_PORT/scanners?fresh=1")
  if echo "$LIST" | grep -q '"id"'; then echo "   ✓ $(echo "$LIST" | grep -o '"name": "[^"]*"' | head -3 | cut -d'"' -f4 | tr '\n' ' ')"
  else echo "   ! no scanner found now – check that it is on and on the same Wi-Fi (you can look again in the app)"; fi
}
if [ "$ONLY_SCANNER" = 1 ]; then
  install_scanner
  say "✓ הכול מוכן! חזור לבודק המזוזות – יופיע שם 'סורק מחובר'. / All done! The checker shows 'scanner connected'."
  read -rp "לחץ Enter לסגירה / Press Enter to close " _
  exit 0
fi

if ! command -v ollama >/dev/null; then
  say "1/4 מתקין את Ollama / Installing Ollama (needs the internet and your password)"
  curl -fsSL https://ollama.com/install.sh | sh || fail "ההתקנה של Ollama נכשלה / Ollama install failed"
else
  say "1/4 Ollama כבר מותקן / Ollama is already installed"
fi

say "2/4 מפעיל את Ollama עם המחשב, ומאפשר לאתר של הבודק להתחבר / Starting Ollama with the computer + OLLAMA_ORIGINS"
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

say "3/4 עוזר הסורק / the scanner helper"
install_scanner

say "4/4 מוריד את Qwen ($MODEL – הגודל שמתאים למחשב הזה; זה לוקח זמן) / Downloading Qwen"
ollama pull "$MODEL" || fail "ההורדה של Qwen נכשלה / Qwen download failed"

CODE=$(curl -s -m 3 -o /dev/null -w "%{http_code}" -H "Origin: $ORIGINS" http://127.0.0.1:11434/api/tags)
[ "$CODE" = "200" ] || fail "האתר עדיין חסום ($CODE) – Ollama לא קיבל את OLLAMA_ORIGINS / the site is still blocked"
echo "   ✓ the checker site can reach Qwen (200)"

say "✓ הכול מוכן! חזור לבודק המזוזות – יופיע שם 'מחובר'. / All done! Go back to the checker: it shows 'connected'."
read -rp "לחץ Enter לסגירה / Press Enter to close " _
