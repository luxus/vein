#!/usr/bin/env bash
# Isolated Bloodshot runner for VEIN — Forged in Blood.
# Never modifies /home/luxus/projects/bloodcheck or /home/luxus/projects/bloodshot
# (except populating gitignored pkg/ and .toolchain/ via bloodshot setup).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
VEIN_FILM_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$VEIN_FILM_DIR/.." && pwd)"
BLOODSHOT_DIR="${BLOODSHOT_DIR:-$REPO_ROOT/../bloodshot}"
BUILD_DIR="$VEIN_FILM_DIR/.build"
WS_DIR="$BUILD_DIR/bloodshot-ws"
BIN_DIR="$BUILD_DIR/bin"
ASSETS_DIR="$BUILD_DIR/assets"
LOCK_FILE="$BUILD_DIR/compile.lock"

# Re-exec inside the isolated flake devShell if not already there.
if [ "${IN_VEIN_FILM_SHELL:-0}" != "1" ]; then
  exec nix develop "path:$VEIN_FILM_DIR" --command "$0" "$@"
fi

# Ensure Nix Blood uses its matching Nix-store std-store.
unset BLOOD_STD_STORE
export BLOOD_BIN="${BLOOD_BIN:-$(command -v blood)}"
export BLOOD_CC="$VEIN_FILM_DIR/scripts/cc-wrapper.sh"
if [ -f "$WS_DIR/scripts/fonts-linux.conf" ]; then
  export FONTCONFIG_FILE="${FONTCONFIG_FILE:-$WS_DIR/scripts/fonts-linux.conf}"
elif [ -f "$BLOODSHOT_DIR/scripts/fonts-linux.conf" ]; then
  export FONTCONFIG_FILE="${FONTCONFIG_FILE:-$BLOODSHOT_DIR/scripts/fonts-linux.conf}"
fi
if [ -f /run/opengl-driver/share/vulkan/icd.d/nvidia_icd.json ]; then
  export VK_ICD_FILENAMES="${VK_ICD_FILENAMES:-/run/opengl-driver/share/vulkan/icd.d/nvidia_icd.json}"
fi

abs_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$PWD" "$1" ;;
  esac
}

cmd_setup() {
  if [ ! -d "$BLOODSHOT_DIR/pkg/ui" ] || [ ! -s "$BLOODSHOT_DIR/pkg/ui/linux/ui_linux.h" ]; then
    echo "film.sh setup: running bloodshot setup in $BLOODSHOT_DIR..." >&2
    "$BLOODSHOT_DIR/scripts/bloodshot" setup
  else
    echo "film.sh setup: $BLOODSHOT_DIR/pkg already populated." >&2
  fi
  local dirty
  dirty="$(git -C "$BLOODSHOT_DIR" status --porcelain)"
  if [ -n "$dirty" ]; then
    echo "film.sh setup: ERROR — $BLOODSHOT_DIR is not git-clean:" >&2
    echo "$dirty" >&2
    exit 1
  fi
  echo "film.sh setup: ok ($BLOODSHOT_DIR is git-clean)." >&2
}

cmd_stage() {
  mkdir -p "$BUILD_DIR" "$BIN_DIR" "$ASSETS_DIR"
  if [ ! -d "$BLOODSHOT_DIR/pkg/ui" ]; then
    cmd_setup
  fi

  if [ ! -d "$WS_DIR/src" ] || [ ! -d "$WS_DIR/pkg" ] || [ ! -d "$WS_DIR/tools" ]; then
    echo "film.sh stage: initializing $WS_DIR from $BLOODSHOT_DIR..." >&2
    mkdir -p "$WS_DIR"
    for item in workspace.blood scripts assets blood-lint.json pkg src tools; do
      rm -rf "$WS_DIR/$item"
      cp -a --reflink=auto "$BLOODSHOT_DIR/$item" "$WS_DIR/$item"
    done
    chmod -R u+w "$WS_DIR"
  fi

  # Sync vein_film/src/*.blood into staged flagship folder.
  mkdir -p "$WS_DIR/src/examples/flagship"
  for f in "$VEIN_FILM_DIR"/src/*.blood; do
    [ -f "$f" ] || continue
    cp -f "$f" "$WS_DIR/src/examples/flagship/$(basename "$f")"
  done

  # Stage Vein and SFX assets.
  mkdir -p "$ASSETS_DIR/screenshots" "$ASSETS_DIR/fonts" "$ASSETS_DIR/icons" "$ASSETS_DIR/sfx" "$ASSETS_DIR/brand"
  for f in "$REPO_ROOT"/docs/screenshots/*.png; do
    [ -f "$f" ] && cp -u "$f" "$ASSETS_DIR/screenshots/"
  done
  if [ -f "$REPO_ROOT/blood/vein_app/data/vein-logo.png" ]; then
    cp -u "$REPO_ROOT/blood/vein_app/data/vein-logo.png" "$ASSETS_DIR/brand/"
  fi
  for f in "$REPO_ROOT"/blood/vein_app/assets/fonts/Inter-*.ttf; do
    [ -f "$f" ] && cp -u "$f" "$ASSETS_DIR/fonts/"
  done
  for f in "$REPO_ROOT"/site/public/icons/*.png; do
    [ -f "$f" ] && cp -u "$f" "$ASSETS_DIR/icons/"
  done
  for f in "$BLOODSHOT_DIR"/assets/sfx/*.wav; do
    [ -f "$f" ] && cp -u "$f" "$ASSETS_DIR/sfx/"
  done

  # Expose staged assets at a short relative path inside WS_DIR.
  ln -sfn "$ASSETS_DIR" "$WS_DIR/vein_assets"
  # Ensure output directory exists inside workspace for films that write target/*.wav.
  mkdir -p "$WS_DIR/target"
}

resolve_target_entry() {
  local target="$1"
  local file=""
  if [ -f "$WS_DIR/src/examples/flagship/${target}.blood" ]; then
    file="$WS_DIR/src/examples/flagship/${target}.blood"
  else
    for f in "$WS_DIR"/src/examples/*/"${target}.blood"; do
      if [ -f "$f" ]; then
        file="$f"
        break
      fi
    done
  fi
  if [ -z "$file" ]; then
    echo "film.sh: unknown target '$target' (not found in $WS_DIR/src/examples/*/)" >&2
    exit 1
  fi
  local ns
  ns="$(awk '/^namespace[[:space:]]+/ { sub(/;$/, "", $2); print $2; exit }' "$file")"
  if [ -z "$ns" ]; then
    ns="bloodshot.${target}"
  fi
  printf '%s.main\n' "$ns"
}

build_entry() {
  local entry="$1"
  local out_bin="$2"
  mkdir -p "$BUILD_DIR" "$BIN_DIR"
  (
    exec 9>>"$LOCK_FILE"
    flock 9
    cd "$WS_DIR"
    local tmp_out="$out_bin.tmp.$$"
    BLOOD_CC="$BLOOD_CC" "$BLOOD_BIN" build "$entry" -o "$tmp_out"
    mv -f "$tmp_out" "$out_bin"
  )
}

cmd_build() {
  local target="${1:-vein_legend}"
  cmd_stage
  local entry
  entry="$(resolve_target_entry "$target")"
  echo "film.sh build: $entry -> $BIN_DIR/$target" >&2
  build_entry "$entry" "$BIN_DIR/$target"
}

cmd_verify() {
  cmd_build vein_legend
  cd "$WS_DIR"
  exec "$BIN_DIR/vein_legend" --lint "$@"
}

cmd_stills() {
  if [ $# -lt 1 ]; then
    echo "usage: film.sh stills <out_dir> --at <frames> [flags...]" >&2
    exit 2
  fi
  local out_dir
  out_dir="$(abs_path "$1")"
  shift
  mkdir -p "$out_dir"
  cmd_build vein_legend
  cd "$WS_DIR"
  exec "$BIN_DIR/vein_legend" --stills "$out_dir" "$@"
}

cmd_render() {
  local out_mp4="$VEIN_FILM_DIR/out/vein_legendary.mp4"
  if [ $# -ge 1 ] && [ "${1#-}" = "$1" ]; then
    out_mp4="$(abs_path "$1")"
    shift
  fi
  mkdir -p "$(dirname "$out_mp4")"
  cmd_build vein_legend
  cd "$WS_DIR"
  exec "$BIN_DIR/vein_legend" --render "$out_mp4" --backend ffmpeg "$@"
}

cmd_qa() {
  cmd_stage
  echo "film.sh qa: building bloodshot.qa_cli.main -> $BIN_DIR/qa" >&2
  build_entry "bloodshot.qa_cli.main" "$BIN_DIR/qa"
  cd "$WS_DIR"
  exec "$BIN_DIR/qa" "$@"
}

cmd_test() {
  cmd_stage
  local test_file="$WS_DIR/src/examples/flagship/vein_legend_tests.blood"
  if [ ! -f "$test_file" ]; then
    echo "film.sh test: no vein_legend_tests.blood found; nothing to run." >&2
    exit 0
  fi
  (
    exec 9>>"$LOCK_FILE"
    flock 9
    cd "$WS_DIR"
    BLOOD_CC="$BLOOD_CC" "$BLOOD_BIN" test "src/examples/flagship/vein_legend_tests.blood" "$@"
  )
}

cmd_catalog() {
  cmd_stage
  echo "film.sh catalog: building tools.catalog.main -> $BIN_DIR/tool-catalog" >&2
  build_entry "tools.catalog.main" "$BIN_DIR/tool-catalog"
  cd "$WS_DIR"
  exec "$BIN_DIR/tool-catalog" "$@"
}

cmd_example() {
  if [ $# -lt 1 ]; then
    echo "usage: film.sh example <name> [args...]" >&2
    exit 2
  fi
  local name="$1"
  shift
  cmd_build "$name"
  cd "$WS_DIR"
  exec "$BIN_DIR/$name" "$@"
}

# Exact premultiplied src_over 3-stage blend in planar RGB (gbrp, zero YUV subsampling halos):
#   T     = O1 - O0          (transmission = 1 - alpha)
#   M     = Plate * T / 255  (attenuated background)
#   Final = O0 + M           (composited RGB)
composite_premul_matte_filter() {
  printf '%s' \
    "[0:v]format=gbrp[plate];" \
    "[1:v]format=gbrp,split=2[o0_t][o0_f];" \
    "[2:v]format=gbrp[o1];" \
    "[o1][o0_t]blend=all_expr='clip(A-B,0,255)'[trans];" \
    "[plate][trans]blend=all_expr='clip(A*B/255,0,255)'[mul];" \
    "[o0_f][mul]blend=all_expr='clip(A+B,0,255)'[comp]"
}

# Check whether all frames [start..end] exist in dir using printf format fmt.
baku_chunk_complete() {
  local dir="$1"
  local start="$2"
  local end="$3"
  local fmt="$4"
  local f fname
  for ((f = start; f <= end; f++)); do
    printf -v fname "$fmt" "$f"
    if [ ! -s "$dir/$fname" ]; then
      return 1
    fi
  done
  return 0
}

# Render one Baku Cycles act (300 frames) in restart-safe chunks of BAKU_CHUNK_SIZE (default 60).
render_baku_act_chunks() {
  local act_num="$1"
  local out_dir="$2"
  local total_frames=300
  local ba_bin="${BAKU_BIN:-/run/current-system/sw/bin/ba}"
  local ba_device="${BAKU_DEVICE:-OPTIX}"
  local ba_spp="${BAKU_SPP:-32}"
  local ba_fmt="${BAKU_FRAME_FMT:-frame_%04d.png}"
  local ba_base="${BAKU_FRAME_BASE:-1}"
  local chunk="${BAKU_CHUNK_SIZE:-60}"
  local scene_script="${BAKU_SCENE_SCRIPT:-$VEIN_FILM_DIR/baku/vein_wall.blood}"
  local sess="vein-wall-act${act_num}-$$"

  if [ ! -x "$ba_bin" ]; then
    echo "film.sh hybrid-render: ERROR — Baku CLI not executable at $ba_bin" >&2
    exit 1
  fi
  if [ ! -f "$scene_script" ]; then
    echo "film.sh hybrid-render: ERROR — Baku scene script not found at $scene_script" >&2
    exit 1
  fi

  mkdir -p "$out_dir"
  local end_all=$((ba_base + total_frames - 1))
  local need_any=0
  local s e
  for ((s = ba_base; s <= end_all; s += chunk)); do
    e=$((s + chunk - 1))
    if [ "$e" -gt "$end_all" ]; then e="$end_all"; fi
    if ! baku_chunk_complete "$out_dir" "$s" "$e" "$ba_fmt"; then
      need_any=1
      break
    fi
  done

  if [ "$need_any" -eq 0 ]; then
    echo "film.sh hybrid-render: Act $act_num Baku plates complete ($total_frames frames in $out_dir), skipping." >&2
    return 0
  fi

  local ba_ld="/run/opengl-driver/lib:${LD_LIBRARY_PATH:-}"
  echo "film.sh hybrid-render: opening warm Baku session '$sess' (act=$act_num, device=$ba_device, spp=$ba_spp)..." >&2
  # shellcheck disable=SC2064
  trap "LD_LIBRARY_PATH='$ba_ld' '$ba_bin' --session '$sess' session.shutdown >/dev/null 2>&1 || true" RETURN

  LD_LIBRARY_PATH="$ba_ld" "$ba_bin" run "$scene_script" \
    --session "$sess" \
    --arg "act=$act_num" \
    --no-qa

  for ((s = ba_base; s <= end_all; s += chunk)); do
    e=$((s + chunk - 1))
    if [ "$e" -gt "$end_all" ]; then e="$end_all"; fi
    if baku_chunk_complete "$out_dir" "$s" "$e" "$ba_fmt"; then
      echo "film.sh hybrid-render: Act $act_num chunk $s..$e already exists, skipping." >&2
      continue
    fi
    echo "film.sh hybrid-render: Act $act_num rendering Baku chunk $s..$e -> $out_dir..." >&2
    LD_LIBRARY_PATH="$ba_ld" "$ba_bin" --session "$sess" render.sequence \
      "{\"out_dir\":\"$out_dir\",\"frame_start\":$s,\"frame_end\":$e,\"chunk_size\":$chunk,\"width\":1920,\"height\":1080,\"samples\":$ba_spp,\"device\":\"$ba_device\",\"file_format\":\"PNG\"}"
    if ! baku_chunk_complete "$out_dir" "$s" "$e" "$ba_fmt"; then
      echo "film.sh hybrid-render: ERROR — Act $act_num chunk $s..$e incomplete after render." >&2
      exit 1
    fi
  done
}

cmd_matte_test() {
  local out_dir="${1:-$BUILD_DIR/matte-test}"
  out_dir="$(abs_path "$out_dir")"
  mkdir -p "$out_dir/bg0" "$out_dir/bg1"
  cmd_build vein_legend
  cd "$WS_DIR"

  echo "film.sh matte-test: rendering Act 1 (f240) and Act 5 (f1350) black/white mattes..." >&2
  "$BIN_DIR/vein_legend" --stills "$out_dir/bg0" --at f240,f1350 --set overlay_bg=1
  "$BIN_DIR/vein_legend" --stills "$out_dir/bg1" --at f240,f1350 --set overlay_bg=2

  # Synthetic dark obsidian-to-slate gradient plate matching 1920x1080.
  local plate="$out_dir/dummy_plate.png"
  ffmpeg -y -v error -f lavfi \
    -i "color=c=0x16121a:s=1920x1080:d=1" \
    -vf "format=gbrp,geq=r='clip(18+44*(Y/H)+24*exp(-((X-W*0.5)*(X-W*0.5)/(W*W*0.045))),0,255)':g='clip(14+22*(Y/H)+10*exp(-((X-W*0.5)*(X-W*0.5)/(W*W*0.045))),0,255)':b='clip(22+32*(Y/H)+12*exp(-((X-W*0.5)*(X-W*0.5)/(W*W*0.045))),0,255)'" \
    -frames:v 1 "$plate"

  local filter
  filter="$(composite_premul_matte_filter);[comp]format=rgb24[out]"
  for f in f240 f1350; do
    ffmpeg -y -v error \
      -i "$plate" \
      -i "$out_dir/bg0/${f}.png" \
      -i "$out_dir/bg1/${f}.png" \
      -filter_complex "$filter" \
      -map "[out]" -frames:v 1 "$out_dir/comp_${f}.png"
    echo "film.sh matte-test: wrote $out_dir/comp_${f}.png" >&2
  done
}

cmd_hybrid_render() {
  local out_mp4="$VEIN_FILM_DIR/out/vein_legendary.mp4"
  if [ $# -ge 1 ] && [ "${1#-}" = "$1" ]; then
    out_mp4="$(abs_path "$1")"
    shift
  fi

  local ba_fmt="${BAKU_FRAME_FMT:-frame_%04d.png}"
  local ba_base="${BAKU_FRAME_BASE:-1}"
  local baku_dir="$BUILD_DIR/baku_frames"
  local act1_plates="$baku_dir/act1"
  local act5_plates="$baku_dir/act5"
  local hyb_dir="$BUILD_DIR/hybrid"
  mkdir -p "$(dirname "$out_mp4")" "$act1_plates" "$act5_plates" "$hyb_dir"

  # 1. Render Baku Cycles Act 1 (300f) and Act 5 (300f) in restart-safe 60-frame chunks.
  render_baku_act_chunks 1 "$act1_plates"
  render_baku_act_chunks 5 "$act5_plates"

  # 2. Build vein_legend and render Bloodshot mattes + Acts 2–4B + mastered 24.0s WAV.
  cmd_build vein_legend
  cd "$WS_DIR"

  local a1_o0="$hyb_dir/act1_o0.rgb.mov"
  local a1_o1="$hyb_dir/act1_o1.rgb.mov"
  local a5_o0="$hyb_dir/act5_o0.rgb.mov"
  local a5_o1="$hyb_dir/act5_o1.rgb.mov"
  local mid_mov="$hyb_dir/acts234.rgb.mov"
  local mix_wav="$hyb_dir/soundtrack.wav"
  local a1_comp="$hyb_dir/act1_comp.rgb.mov"
  local a5_comp="$hyb_dir/act5_comp.rgb.mov"

  echo "film.sh hybrid-render: exporting mastered 24.0s WAV (via --lint)..." >&2
  VEIN_EXPORT_WAV="$mix_wav" "$BIN_DIR/vein_legend" --lint --json >/dev/null

  echo "film.sh hybrid-render: rendering Bloodshot Act 1 matte pair (f0..f300)..." >&2
  "$BIN_DIR/vein_legend" --render "$a1_o0" --backend ffmpeg --from f0 --to f300 --set overlay_bg=1
  "$BIN_DIR/vein_legend" --render "$a1_o1" --backend ffmpeg --from f0 --to f300 --set overlay_bg=2

  echo "film.sh hybrid-render: rendering Bloodshot Acts 2–4B (f300..f1140)..." >&2
  "$BIN_DIR/vein_legend" --render "$mid_mov" --backend ffmpeg --from f300 --to f1140 --set overlay_bg=0

  echo "film.sh hybrid-render: rendering Bloodshot Act 5 matte pair (f1140..f1440)..." >&2
  "$BIN_DIR/vein_legend" --render "$a5_o0" --backend ffmpeg --from f1140 --to f1440 --set overlay_bg=1
  "$BIN_DIR/vein_legend" --render "$a5_o1" --backend ffmpeg --from f1140 --to f1440 --set overlay_bg=2

  # 3. Exact premultiplied src_over composite in planar RGB (gbrp) for Acts 1 & 5.
  local filter
  filter="$(composite_premul_matte_filter);[comp]format=rgb24[out]"

  echo "film.sh hybrid-render: compositing Act 1 over Baku Cycles plates..." >&2
  ffmpeg -y -v error \
    -framerate 60 -start_number "$ba_base" -i "$act1_plates/$ba_fmt" \
    -i "$a1_o0" \
    -i "$a1_o1" \
    -filter_complex "$filter" \
    -map "[out]" -frames:v 300 -c:v ffv1 -level 3 -pix_fmt bgr0 -r 60 "$a1_comp"

  echo "film.sh hybrid-render: compositing Act 5 over Baku Cycles plates..." >&2
  ffmpeg -y -v error \
    -framerate 60 -start_number "$ba_base" -i "$act5_plates/$ba_fmt" \
    -i "$a5_o0" \
    -i "$a5_o1" \
    -filter_complex "$filter" \
    -map "[out]" -frames:v 300 -c:v ffv1 -level 3 -pix_fmt bgr0 -r 60 "$a5_comp"

  # 4. Concatenate exact 1,440 frames (300 + 840 + 300) + mastered WAV -> BT.709 yuv420p MP4.
  echo "film.sh hybrid-render: encoding final 1,440-frame BT.709 MP4 -> $out_mp4..." >&2
  ffmpeg -y -v error \
    -i "$a1_comp" \
    -i "$mid_mov" \
    -i "$a5_comp" \
    -i "$mix_wav" \
    -filter_complex "[0:v]format=rgb24,setsar=1[v0];[1:v]format=rgb24,setsar=1[v1];[2:v]format=rgb24,setsar=1[v2];[v0][v1][v2]concat=n=3:v=1:a=0,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[vout]" \
    -map "[vout]" -map "3:a:0" \
    -frames:v 1440 -r 60 \
    -c:v libx264 -preset slow -crf 15 -pix_fmt yuv420p \
    -color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv \
    -c:a aac -b:a 256k -ar 48000 -ac 2 -shortest \
    -movflags +faststart \
    "$out_mp4"

  # 5. Run Bloodshot QA on decoded delivery.
  local qa_dir="$hyb_dir/qa-frames"
  rm -rf "$qa_dir"
  mkdir -p "$qa_dir"
  ffmpeg -v error -xerror -nostdin -i "$out_mp4" -map 0:v:0 \
    -fps_mode passthrough -start_number 0 "$qa_dir/%06d.png"
  ffmpeg -v error -xerror -nostdin -i "$out_mp4" -map 0:a:0 \
    -c:a pcm_s16le "$qa_dir/mix.wav"
  cmd_qa --frames "$qa_dir" --fps 60 --audio "$qa_dir/mix.wav" --strict-small-patch
}

sub="${1:-help}"
shift || true

case "$sub" in
  setup) cmd_setup "$@" ;;
  stage) cmd_stage "$@" ;;
  build) cmd_build "$@" ;;
  verify) cmd_verify "$@" ;;
  stills) cmd_stills "$@" ;;
  render) cmd_render "$@" ;;
  hybrid-render) cmd_hybrid_render "$@" ;;
  matte-test) cmd_matte_test "$@" ;;
  qa) cmd_qa "$@" ;;
  test) cmd_test "$@" ;;
  catalog) cmd_catalog "$@" ;;
  example) cmd_example "$@" ;;
  help|--help|-h)
    cat <<'USAGE'
usage: vein_film/scripts/film.sh <subcommand> [args...]

Subcommands:
  setup                       Populate ../bloodshot/pkg via bloodshot setup & verify git-clean
  stage                       Copy Bloodshot workspace to .build/bloodshot-ws and stage Vein assets
  build [target]              Build bloodshot.<target>.main (default: vein_legend)
  verify [flags...]           Build vein_legend and run --lint
  stills <dir> --at <frames>  Build vein_legend and render stills to <dir>
  render [out.mp4] [flags...] Build vein_legend and render 1080p60 MP4 via ffmpeg backend
  hybrid-render [out.mp4]     Render Baku Cycles Acts 1/5 + Bloodshot mattes/Acts 2-4B + exact RGB composite + QA
  matte-test [out_dir]        Smoke-test exact-alpha premultiplied composite on f240 & f1350 dummy plate
  qa [args...]                Build and run bloodshot.qa_cli.main
  test [flags...]             Run blood test on vein_legend_tests.blood if present
  catalog <query> [flags...]  Build and run tools.catalog.main
  example <name> [args...]    Build and run a Bloodshot example in staged workspace
USAGE
    ;;
  *)
    echo "film.sh: unknown subcommand '$sub'" >&2
    exit 2
    ;;
esac
