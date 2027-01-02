#!/usr/bin/env bash
# Wrapper to invoke `../blood-sound` (Blood 0.0.29) silently (`BLOOD_SOUND_SILENT=1`)
# while keeping `../blood-sound` git-clean at all times (trap ... EXIT cleanup).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BSOUND_ROOT="$(cd "$REPO_ROOT/../blood-sound" && pwd)"
SCORE_SRC="${VEIN_SCORE_SRC:-$SCRIPT_DIR/audio/vein_intro_score.blood}"
SCORE_NAME="${VEIN_SCORE_NAME:-vein_intro_score}"
STAGED_SCORE="$BSOUND_ROOT/examples/scores/${SCORE_NAME}.blood"

mkdir -p "$SCRIPT_DIR/build" "$REPO_ROOT/dist"

cleanup() {
  rm -f "$STAGED_SCORE"
}
trap cleanup EXIT

find_blood_029() {
  local cand=""
  for cand in /nix/store/*-blood-0.0.29/bin/blood; do
    if [[ -x "$cand" ]]; then
      if "$cand" --version 2>/dev/null | grep -q '0\.0\.29'; then
        printf '%s\n' "$cand"
        return 0
      fi
    fi
  done
  return 1
}

BLOOD_BIN="$(find_blood_029 || true)"
if [[ -z "$BLOOD_BIN" ]]; then
  echo "run_blood_sound.sh: could not locate Blood 0.0.29 in /nix/store" >&2
  exit 1
fi

export BLOOD_BIN
export BLOOD_SOUND_SILENT=1
export VEIN_REPO_ROOT="$REPO_ROOT"

check_bsound_clean() {
  if [[ -n "$(git -C "$BSOUND_ROOT" status --short)" ]]; then
    echo "ERROR: $BSOUND_ROOT is not git-clean!" >&2
    git -C "$BSOUND_ROOT" status --short >&2
    exit 1
  fi
}

mode="${1:-help}"
shift || true

case "$mode" in
  list)
    (cd "$BSOUND_ROOT" && ./scripts/sounds list)
    check_bsound_clean
    ;;
  instruments)
    (cd "$BSOUND_ROOT" && ./scripts/sounds instruments "$@")
    check_bsound_clean
    ;;
  render)
    OUT_WAV="${1:-$REPO_ROOT/dist/vein_intro_soundtrack.wav}"
    mkdir -p "$(dirname "$OUT_WAV")"
    cp -f "$SCORE_SRC" "$STAGED_SCORE"
    (cd "$BSOUND_ROOT" && VEIN_REPO_ROOT="$REPO_ROOT" BLOOD_SOUND_OUT="$OUT_WAV" ./scripts/sounds render "$SCORE_NAME" "$OUT_WAV")
    rm -f "$STAGED_SCORE"
    check_bsound_clean
    ;;
  qa|spec|voice-clean|voice-mod|prosody|transcribe)
    (cd "$BSOUND_ROOT" && ./scripts/sounds "$mode" "$@")
    check_bsound_clean
    ;;
  *)
    echo "usage: $0 {list|instruments|render [out.wav]|qa|spec|voice-clean|voice-mod|prosody|transcribe} [args...]" >&2
    exit 2
    ;;
esac
