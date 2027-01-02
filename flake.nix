{
  description = "Vein — native Path of Exile 2 price checker written in Blood";

  nixConfig = {
    extra-substituters = [
      "https://luxus.cachix.org"
      "https://nix-community.cachix.org"
    ];
    extra-trusted-public-keys = [
      "luxus.cachix.org-1:eW/nJy5bZow2D3wf59qy7a9mfiZNjshIK/BozwgIlLU="
      "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
    ];
  };

  inputs = {
    blood-nix.url = "github:grisetio/blood-nix";
    nixpkgs.follows = "blood-nix/nixpkgs";
  };

  outputs =
    { self, blood-nix, nixpkgs }:
    let
      version = "0.9.8";
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f:
        nixpkgs.lib.genAttrs systems (system: f system nixpkgs.legacyPackages.${system});

      bandagePackage = system: pkgs:
        let
          source = {
            x86_64-linux = {
              url = "https://github.com/anveld-dev/bandage/releases/download/v0.2.1/bandage-linux-x86_64.tar.gz";
              sha256 = "92348da06fc14528dc875fb6c1228c603b8c05235d4ddd63274ee32e7fdd3328";
            };
            aarch64-linux = {
              url = "https://github.com/anveld-dev/bandage/releases/download/v0.2.1/bandage-linux-arm64.tar.gz";
              sha256 = "8c58f475f627d9fd1dbd0720f78f66e6ee039dd6f205b873315d575fa8cd68ce";
            };
          }.${system} or (throw "Unsupported system for bandage: ${system}");
        in
        pkgs.stdenv.mkDerivation {
          pname = "bandage";
          version = "0.2.1";
          src = pkgs.fetchurl source;
          sourceRoot = ".";
          dontConfigure = true;
          dontBuild = true;
          nativeBuildInputs = nixpkgs.lib.optionals pkgs.stdenv.hostPlatform.isLinux [
            pkgs.autoPatchelfHook
          ];
          installPhase = ''
            install -Dm755 bandage "$out/bin/bandage"
          '';
        };

      runtimeDeps = pkgs: with pkgs; [
        fontconfig
        freetype
        harfbuzz
        libxcb
        libxkbcommon
        wayland
        dbus.lib
        libglvnd
        libei
      ];

      mkVein =
        system: pkgs:
        let
          bloodLib = blood-nix.lib.${system};
          binPath = pkgs.lib.makeBinPath [ pkgs.wl-clipboard pkgs.xclip pkgs.xdg-utils ];
          dlopenPath = pkgs.lib.makeLibraryPath [ pkgs.libglvnd pkgs.wayland pkgs.libei ];
        in
        bloodLib.buildBloodPackage {
          pname = "vein";
          inherit version;
          src = ./blood;
          entry = "vein_app.main";
          release = true;
          doCheck = true;

          nativeBuildInputs = [ pkgs.makeWrapper pkgs.pkg-config ];
          buildInputs = runtimeDeps pkgs;

          env = {
            NIX_CFLAGS_COMPILE = builtins.concatStringsSep " " [
              "-isystem ${pkgs.lib.getDev pkgs.harfbuzz}/include/harfbuzz"
              "-isystem ${pkgs.lib.getDev pkgs.freetype}/include/freetype2"
              "-DUI_LINUX_HAS_SHELL=1"
              "-DUI_LINUX_HAS_TEXT=1"
              "-DUI_LINUX_HAS_GLES=1"
            ];
          };

          postBuild = ''
            blood build vein_chrome_sync.main --release -o "$TMPDIR/blood-out/bin/vein-chrome-sync"
          '';

          postInstall = ''
            install -Dm755 "$TMPDIR/blood-out/bin/vein-chrome-sync" "$out/bin/vein-chrome-sync"
            mkdir -p \
              "$out/share/vein/data/locales" \
              "$out/share/vein/data/models" \
              "$out/share/vein/fonts" \
              "$out/share/vein/extensions/chrome-sync" \
              "$out/share/applications" \
              "$out/share/icons/hicolor/256x256/apps" \
              "$out/share/icons/hicolor/128x128/apps" \
              "$out/share/icons/hicolor/48x48/apps" \
              "$out/share/icons/hicolor/16x16/apps" \
              "$out/share/pixmaps"
            install -m644 vein_app/data/*.json vein_app/data/*.ndjson vein_app/data/*.png "$out/share/vein/data/"
            install -m644 vein_app/data/locales/*.json "$out/share/vein/data/locales/"
            install -m644 vein_app/data/models/*.mrwt vein_app/data/models/*.json "$out/share/vein/data/models/"
            install -m644 vein_app/assets/fonts/*.ttf vein_app/assets/fonts/LICENSE.txt "$out/share/vein/fonts/"
            cp -r ${./extensions/chrome-sync}/. "$out/share/vein/extensions/chrome-sync/"
            install -Dm644 ${./packaging/vein.desktop} "$out/share/applications/vein.desktop"
            install -Dm644 ${./packaging/vein.png} "$out/share/icons/hicolor/256x256/apps/vein.png"
            install -Dm644 ${./extensions/chrome-sync/icons/icon128.png} "$out/share/icons/hicolor/128x128/apps/vein.png"
            install -Dm644 ${./extensions/chrome-sync/icons/icon48.png} "$out/share/icons/hicolor/48x48/apps/vein.png"
            install -Dm644 ${./extensions/chrome-sync/icons/icon16.png} "$out/share/icons/hicolor/16x16/apps/vein.png"
            install -Dm644 ${./packaging/vein.png} "$out/share/pixmaps/vein.png"

            wrapProgram "$out/bin/vein" \
              --set-default VEIN_DATA "$out/share/vein/data" \
              --prefix LD_LIBRARY_PATH : "${dlopenPath}" \
              --suffix PATH : "${binPath}"
          '';

          meta = {
            description = "Native Path of Exile 2 price checker written in Blood";
            homepage = "https://github.com/luxus/vein";
            license = pkgs.lib.licenses.mit;
            mainProgram = "vein";
          };
        };
    in
    {
      packages = forAllSystems (system: pkgs: rec {
        vein = mkVein system pkgs;
        default = vein;
      });

      apps = forAllSystems (system: pkgs: rec {
        vein = {
          type = "app";
          program = "${mkVein system pkgs}/bin/vein";
        };
        default = vein;
      });

      overlays.default = final: _prev: {
        vein = mkVein final.stdenv.hostPlatform.system final;
      };

      devShells = forAllSystems (system: pkgs:
        let
          dlopenPath = pkgs.lib.makeLibraryPath [ pkgs.libglvnd pkgs.wayland pkgs.libei ];
        in
        {
          default = blood-nix.lib.${system}.mkDevShell {
            src = ./blood;
            buildInputs = runtimeDeps pkgs;
            packages = [
              (bandagePackage system pkgs)
              pkgs.just
              pkgs.python3
              pkgs.wl-clipboard
              pkgs.xclip
              pkgs.xdg-utils
              pkgs.pkg-config
              pkgs.file
            ];
            shellHook = ''
              export LD_LIBRARY_PATH="${dlopenPath}''${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
              export NIX_CFLAGS_COMPILE="''${NIX_CFLAGS_COMPILE:-} -isystem ${pkgs.lib.getDev pkgs.harfbuzz}/include/harfbuzz -isystem ${pkgs.lib.getDev pkgs.freetype}/include/freetype2 -DUI_LINUX_HAS_SHELL=1 -DUI_LINUX_HAS_TEXT=1 -DUI_LINUX_HAS_GLES=1"
              echo "Vein — PoE 2 Price Checker written in Blood"
              echo "just ci        — check, test, guards, bandage"
              echo "just vein-app  — build the overlay (EGL 1.5 + GLES 3.0)"
            '';
          };
        });
    };
}
