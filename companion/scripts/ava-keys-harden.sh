#!/bin/sh
# Ava Keys hardening (#60). Run it yourself, as yourself (not with sudo):
#
#   sh ava-keys-harden.sh
#
# It asks for your Mac password (sudo) and installs two things root-owned, so no program running as you can change what
# runs after you approve a Touch ID prompt:
#   1. offboard's vault, updated so the Touch ID prompt shows who asked and why on a line of its own
#      ("Requested by claude-code: run db migration"). Skipped when the installed vault already does.
#   2. the Ava Keys masker at /usr/local/libexec/ava-keys/mask, started by offboard's own root-owned node.
# Run it again after an Ava update only if Ava Keys says so (get_status: masker "root-stale").
# What it trusts: your offboard checkout (clean, at origin/main) and this Ava build's masker. Whatever it installs is
# trusted as root-owned from then on, so run it from a build you got from Ava's own update, not one an agent changed.
#
# Optional: $1 = the masker bundle (default: ava-keys-mask.mjs next to this script, or ../dist/ava-keys-mask.mjs);
# OFFBOARD_CHECKOUT = your offboard checkout (default ~/Desktop/26/Nexprove/offboard).
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
if [ -n "${1:-}" ]; then BUNDLE=$1
elif [ -f "$HERE/ava-keys-mask.mjs" ]; then BUNDLE=$HERE/ava-keys-mask.mjs
else BUNDLE=$HERE/../dist/ava-keys-mask.mjs
fi
OFFBOARD=${OFFBOARD_CHECKOUT:-$HOME/Desktop/26/Nexprove/offboard}
LIBEXEC=/usr/local/libexec/offboard
NODE=$LIBEXEC/node
DEST_DIR=/usr/local/libexec/ava-keys
DEST=$DEST_DIR/mask

if [ "$(id -u)" = 0 ]; then echo "Run this as yourself, not with sudo: it asks for your password when it needs it."; exit 1; fi
if [ ! -x "$NODE" ]; then echo "offboard's vault is not installed ($NODE is missing). Set it up first: node offboard.mjs vault init"; exit 1; fi
if [ ! -f "$BUNDLE" ]; then echo "$BUNDLE is missing: build Ava Brain first (pnpm build in companion)."; exit 1; fi

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

# ---- 1. offboard: who asked, on its own line of the prompt ----
if grep -q -- '"--label"' "$LIBEXEC/app/lib/vault-cli.mjs"; then
  echo "1/2 offboard: already shows who asked on its own line."
else
  # Only a clean checkout at GitHub's main: the code built here becomes root-owned (offboard's own rule). A clean
  # checkout that is only behind is brought up to main first.
  # git with no hooks, fsmonitor or ext transport, so nothing in the checkout's own config runs here
  G() { git -c core.hooksPath=/dev/null -c core.fsmonitor= -c protocol.ext.allow=never -C "$OFFBOARD" "$@"; }
  ORIGIN=$(G remote get-url origin)
  case "$ORIGIN" in
    https://github.com/AviOfLagos/offboard.git|https://github.com/AviOfLagos/offboard) ;;
    *) echo "1/2 offboard: $OFFBOARD fetches from $ORIGIN, not GitHub's AviOfLagos/offboard; nothing installed."; exit 1 ;;
  esac
  G fetch -q origin main
  if [ -n "$(G status --porcelain)" ]; then
    echo "1/2 offboard: $OFFBOARD has local changes; nothing installed."
    exit 1
  fi
  # vault init copies every lib/*.mjs, tracked or not: no ignored or untracked file may sit where it builds from
  if [ -n "$(G ls-files --others -- lib native offboard.mjs)" ]; then
    echo "1/2 offboard: $OFFBOARD has extra files in lib/ or native/; nothing installed."
    exit 1
  fi
  if [ "$(G rev-parse HEAD)" != "$(G rev-parse origin/main)" ]; then
    if [ "$(G branch --show-current)" = main ] && G merge-base --is-ancestor HEAD origin/main; then
      G merge -q --ff-only origin/main
    else
      echo "1/2 offboard: $OFFBOARD is not on main at origin/main; nothing installed."
      exit 1
    fi
  fi
  # The index can hide edits (assume-unchanged, skip-worktree): refuse those, then compare the files with main itself
  if G ls-files -v | grep -q '^[a-zS]'; then
    echo "1/2 offboard: $OFFBOARD hides changes from git (assume-unchanged or skip-worktree); nothing installed."
    exit 1
  fi
  if ! G diff --no-ext-diff --no-textconv --quiet origin/main -- lib native offboard.mjs; then
    echo "1/2 offboard: $OFFBOARD differs from origin/main; nothing installed."
    exit 1
  fi
  if ! grep -q -- '"--label"' "$OFFBOARD/lib/vault-cli.mjs"; then
    echo "1/2 offboard: main at $OFFBOARD has no --label yet; nothing installed."
    exit 1
  fi
  # offboard installs only the official node from nodejs.org (it checks the signature); same version as installed now
  VER=$("$NODE" --version)
  case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) echo "unknown Mac type $(uname -m)"; exit 1 ;; esac
  NAME=node-$VER-darwin-$ARCH
  echo "1/2 offboard: downloading the official $NAME from nodejs.org..."
  curl -fsSL --proto '=https' -o "$TMP/$NAME.tar.gz" "https://nodejs.org/dist/$VER/$NAME.tar.gz"
  curl -fsSL --proto '=https' -o "$TMP/SHASUMS256.txt" "https://nodejs.org/dist/$VER/SHASUMS256.txt"
  (cd "$TMP" && grep "  $NAME.tar.gz\$" SHASUMS256.txt | shasum -a 256 -c - >/dev/null) || { echo "the download does not match nodejs.org's checksum; nothing installed"; exit 1; }
  tar -xzf "$TMP/$NAME.tar.gz" -C "$TMP"
  # Run by offboard's root-owned node, not a node on PATH that any of your programs could replace
  OUT=$(cd "$OFFBOARD" && env -i HOME="$HOME" PATH=/usr/bin:/bin "$NODE" offboard.mjs vault init --node "$TMP/$NAME/bin/node")
  LINE=$(printf '%s\n' "$OUT" | sed -n 's/^  \(cd .*\)$/\1/p' | head -n 1)
  if [ -z "$LINE" ]; then printf '%s\n' "$OUT"; echo "offboard vault init printed no install line; nothing installed"; exit 1; fi
  printf '%s\n' "$OUT"
  printf '1/2 offboard: run the install line above now? It asks for your Mac password. [y/N] '
  read -r ANSWER
  case "$ANSWER" in y|Y|yes) ;; *) echo "Nothing installed."; exit 1 ;; esac
  sh -c "$LINE"
  echo "1/2 offboard: done. The next vault use asks once for your login password (the keychain sees a new helper); that is expected."
fi

# ---- 2. the masker, root-owned, run by offboard's node ----
# The exact text Ava Brain writes for its own masker: a #! line, then the bundle without its own #! line
"$NODE" -e 'const fs=require("fs");const s=fs.readFileSync(process.argv[1],"utf8");fs.writeFileSync(process.argv[2],"#!"+process.argv[3]+"\n"+s.replace(/^#!.*\n/,""))' "$BUNDLE" "$TMP/mask" "$NODE"
grep -q 'ava-keys-mask-protocol/' "$TMP/mask" || { echo "$BUNDLE is not an Ava Keys masker; nothing installed"; exit 1; }
HASH=$(shasum -a 256 "$TMP/mask" | cut -d ' ' -f 1)
echo "2/2 masker: installing $DEST (sha256 $HASH; your Mac password)..."
sudo install -d -o root -g wheel -m 755 "$DEST_DIR"
sudo install -o root -g wheel -m 755 "$TMP/mask" "$DEST"
if ! echo "$HASH  $DEST" | shasum -a 256 -c - >/dev/null; then
  sudo rm -f "$DEST"
  echo "2/2 masker: the installed copy differs from what was checked, so it was removed. Run this again."
  exit 1
fi
echo "2/2 masker: done. Ava Keys now runs every approved command through $DEST."
