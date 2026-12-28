{ pkgs, lib, ... }:
let
  dlopenLibs = lib.makeLibraryPath [
    pkgs.wayland
    pkgs.libxkbcommon
    pkgs.fontconfig.lib
    pkgs.libglvnd
    pkgs.mesa
  ];
in
{
  packages = [
    pkgs.git
    pkgs.just
    pkgs.python3
    pkgs.clang
    pkgs.lld
    pkgs.pkg-config
    pkgs.wayland
    pkgs.libxkbcommon
    pkgs.libxcb
    pkgs.xorgproto
    pkgs.harfbuzz
    pkgs.freetype
    pkgs.fontconfig
    pkgs.libglvnd
    pkgs.mesa
    pkgs.ffmpeg
  ];

  env = {
    LD_LIBRARY_PATH = dlopenLibs;
  };

  enterShell = ''
    echo "Vein — PoE 2 Price Checker written in Blood"
    echo "just vein-app    — build the overlay (direct-dlopen EGL 1.5 + GLES 3.0)"
    echo "just ci          — check, test, guards"
  '';
}
