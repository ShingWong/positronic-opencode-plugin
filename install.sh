#!/usr/bin/env bash
# positronic one-line installer — fetches from GitHub, zero deps beyond git/node/python3
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/ShingWong/positronic-opencode-plugin/beta/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/ShingWong/positronic-opencode-plugin/beta/install.sh | bash -s -- --help
#   curl -fsSL ... | bash -s -- --global   # default: global (~/.config/opencode/opencode.jsonc)
#   curl -fsSL ... | bash -s -- --project  # project-local (.opencode/opencode.json)
set -euo pipefail

PLUGIN_REPO="https://github.com/ShingWong/positronic-opencode-plugin.git"
PLUGIN_BRANCH="${PLUGIN_BRANCH:-beta}"
ENGRAM_REPO="https://github.com/ShingWong/positronic-engram.git"
ENGRAM_REF="${ENGRAM_TAG:-main}"  # tag or branch; falls back to main if not found
INSTALL_ROOT="${POSITRONIC_HOME:-$HOME/.local/share/positronic}"
PLUGIN_DIR="$INSTALL_ROOT/positronic-opencode-plugin"
ENGRAM_DIR="$INSTALL_ROOT/positronic-engram"
CONFIG_GLOBAL="$HOME/.config/opencode/opencode.jsonc"
CONFIG_PROJECT=".opencode/opencode.json"
COMMANDS_DIR="$HOME/.config/opencode/commands"

MODE="global"
for arg in "$@"; do
  case "$arg" in
    --global) MODE="global" ;;
    --project) MODE="project" ;;
    --help|-h) echo "Usage: install.sh [--global|--project]"; echo "  --global  write to $CONFIG_GLOBAL (default, CID-friendly file://)"; echo "  --project write to $CONFIG_PROJECT"; exit 0 ;;
  esac
done

have() { command -v "$1" >/dev/null 2>&1; }
log() { printf "\033[1;34m[positronic]\033[0m %s\n" "$*"; }
warn() { printf "\033[1;33m[warn]\033[0m %s\n" "$*"; }
die() { printf "\033[1;31m[error]\033[0m %s\n" "$*"; exit 1; }

have git || die "git not found"
have node || die "node not found (need >=18)"
have npm || die "npm not found"
have python3 || die "python3 not found"

mkdir -p "$INSTALL_ROOT"
# --- plugin ---
if [ -d "$PLUGIN_DIR/.git" ]; then
  log "Updating plugin $PLUGIN_DIR ($PLUGIN_BRANCH)..."
  git -C "$PLUGIN_DIR" fetch origin "$PLUGIN_BRANCH" --depth 1 2>&1 | tail -n 5 || true
  git -C "$PLUGIN_DIR" checkout "$PLUGIN_BRANCH" 2>&1 | tail -n 5 || git -C "$PLUGIN_DIR" checkout -B "$PLUGIN_BRANCH" "origin/$PLUGIN_BRANCH" 2>&1 | tail -n 5 || true
  git -C "$PLUGIN_DIR" pull --ff-only 2>&1 | tail -n 5 || warn "git pull failed, using existing"
else
  log "Cloning plugin $PLUGIN_BRANCH -> $PLUGIN_DIR..."
  rm -rf "$PLUGIN_DIR"
  git clone --depth 1 --branch "$PLUGIN_BRANCH" "$PLUGIN_REPO" "$PLUGIN_DIR" 2>&1 | tail -n 5
fi
# --- engram ---
if [ -d "$ENGRAM_DIR/.git" ]; then
  log "Updating engram $ENGRAM_DIR..."
  git -C "$ENGRAM_DIR" fetch origin --depth 1 2>&1 | tail -n 5 || true
  # try tag/branch, else stay on main
  if git -C "$ENGRAM_DIR" rev-parse --verify "origin/$ENGRAM_REF" >/dev/null 2>&1; then
    git -C "$ENGRAM_DIR" checkout "$ENGRAM_REF" 2>&1 | tail -n 5 || true
  elif git -C "$ENGRAM_DIR" tag --list | grep -q "^$ENGRAM_REF$"; then
    git -C "$ENGRAM_DIR" checkout "tags/$ENGRAM_REF" 2>&1 | tail -n 5 || true
  fi
  git -C "$ENGRAM_DIR" pull --ff-only 2>&1 | tail -n 5 || true
else
  log "Cloning engram ($ENGRAM_REF) -> $ENGRAM_DIR..."
  rm -rf "$ENGRAM_DIR"
  if ! git clone --depth 1 --branch "$ENGRAM_REF" "$ENGRAM_REPO" "$ENGRAM_DIR" 2>&1 | tail -n 5; then
    warn "branch/tag $ENGRAM_REF not found, cloning main"
    git clone --depth 1 "$ENGRAM_REPO" "$ENGRAM_DIR" 2>&1 | tail -n 5
  fi
fi

log "Building plugin..."
# shellcheck disable=SC2164
cd "$PLUGIN_DIR"
npm install --silent 2>&1 | tail -n 5 || npm install 2>&1 | tail -n 20
npm run build 2>&1 | tail -n 10

# optional python deps (best-effort, handles PEP 668)
if [ -f "$ENGRAM_DIR/engine/pyproject.toml" ]; then
  log "Installing engram python package (best-effort)..."
  python3 -m pip install -q --break-system-packages -e "$ENGRAM_DIR/engine" 2>&1 | tail -n 5 || python3 -m pip install -q -e "$ENGRAM_DIR/engine" 2>&1 | tail -n 5 || warn "pip install -e engram failed (you can run manually: python3 -m pip install --break-system-packages -e $ENGRAM_DIR/engine)"
fi
if ! python3 -c "import positronic_ai" >/dev/null 2>&1; then
  log "Installing positronic-agent-interface (best-effort)..."
  python3 -m pip install -q --break-system-packages "git+https://github.com/ShingWong/positronic-agent-interface.git" 2>&1 | tail -n 5 || python3 -m pip install -q "git+https://github.com/ShingWong/positronic-agent-interface.git" 2>&1 | tail -n 5 || warn "pip install positronic-agent-interface failed"
fi

# --- opencode config ---
PLUGIN_URI="file://$PLUGIN_DIR"
mkdir -p "$(dirname "$CONFIG_GLOBAL")"
if [ "$MODE" = "global" ]; then
  TARGET="$CONFIG_GLOBAL"
else
  mkdir -p "$(dirname "$CONFIG_PROJECT")"
  TARGET="$CONFIG_PROJECT"
fi
log "Configuring $TARGET -> $PLUGIN_URI"

# create or patch JSONC/JSON safely (string-aware comment stripper; never corrupts URLs)
if [ ! -f "$TARGET" ]; then
  printf '{\n  "$schema": "https://opencode.ai/config.json",\n  "plugin": ["%s"]\n}\n' "$PLUGIN_URI" > "$TARGET"
else
  python3 - "$TARGET" "$PLUGIN_URI" <<'PY'
import json, pathlib, sys

p, uri = pathlib.Path(sys.argv[1]), sys.argv[2]
raw = p.read_text(encoding="utf-8")

def strip_jsonc(s: str) -> str:
    out, i, n = [], 0, len(s)
    in_str, esc = False, False
    while i < n:
        ch = s[i]
        if in_str:
            out.append(ch)
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            i += 1
            continue
        if ch == '"':
            in_str = True
            out.append(ch)
            i += 1
        elif ch == "/" and i + 1 < n and s[i + 1] == "/":
            i += 2
            while i < n and s[i] != "\n":
                i += 1
        elif ch == "/" and i + 1 < n and s[i + 1] == "*":
            i += 2
            while i + 1 < n and not (s[i] == "*" and s[i + 1] == "/"):
                i += 1
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)

try:
    data = json.loads(strip_jsonc(raw))
    if not isinstance(data, dict):
        raise ValueError("top-level config is not an object")
except Exception as exc:
    sys.stderr.write(f"[warn] refusing to overwrite unparseable config {p}: {exc}\n")
    sys.exit(1)

plugins = data.get("plugin")
if not isinstance(plugins, list):
    plugins = []
plugins = [x for x in plugins if not (isinstance(x, str) and "positronic-opencode-plugin" in x)]
plugins.insert(0, uri)
data["plugin"] = plugins
data.setdefault("$schema", "https://opencode.ai/config.json")
p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY
fi
cat "$TARGET" | head -n 20

# --- legacy dash command files (purged) ---
# /positronic:* palette entries are registered by the plugin itself
# (src/index.ts positronicCommands). The old generated positronic-*.md
# files duplicated every verb as /positronic-<verb> and pinned a stale
# model, so the palette listed each command twice. Purge them.
if ls "$COMMANDS_DIR"/positronic-*.md >/dev/null 2>&1; then
  log "Removing legacy dash command files -> $COMMANDS_DIR"
  rm -f "$COMMANDS_DIR"/positronic-*.md
fi

# --- verify ---
log "Verifying..."
node "$PLUGIN_DIR/dist/cli.js" info --json 2>&1 | head -n 20 || warn "cli info failed"
if grep -q "positronic-opencode-plugin" "$TARGET"; then log "Config OK: $TARGET"; else warn "Config missing plugin entry"; fi
if ls "$COMMANDS_DIR"/positronic-*.md >/dev/null 2>&1; then warn "Legacy dash command files still present"; else log "Slash commands OK (single set: /positronic:*)"; fi
if [ -f "$PLUGIN_DIR/dist/index.js" ] && grep -q "chat.message" "$PLUGIN_DIR/dist/index.js"; then log "Build OK: chat.message hook present"; else warn "Build missing chat.message"; fi

cat <<EOF

\033[1;32mDone.\033[0m One-line update for CI/CD:
  cd $PLUGIN_DIR && git pull && npm run build
  # or re-run: curl -fsSL https://raw.githubusercontent.com/ShingWong/positronic-opencode-plugin/beta/install.sh | bash

Next:
  positronic init --brain kairos --profile long_term --embed lexical   # or: /positronic:init in opencode TUI
  positronic stats --json
  # restart opencode TUI to see /positronic:* slashes

EOF
