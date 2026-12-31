# vein_film — "VEIN — Forged in Blood"

Isolated Bloodshot promo film workspace (24s, 1080p60, 120 BPM, 1,440 frames).
All build artifacts, staged Bloodshot workspace, and rendered media stay inside
`vein_film/.build/` and `vein_film/out/`.

## Usage

`scripts/film.sh` automatically enters the pinned Nix devShell (`vein_film/flake.nix`):

```bash
./scripts/film.sh setup                              # Populate ../bloodshot/pkg & confirm git-clean
./scripts/film.sh stage                              # Sync src/*.blood & Vein assets to .build/bloodshot-ws
./scripts/film.sh build [target]                     # Build bloodshot.<target>.main (default: vein_legend)
./scripts/film.sh verify [flags...]                  # Run CPU verifier (--lint) on vein_legend
./scripts/film.sh stills <out_dir> --at <frames>     # Render PNG stills
./scripts/film.sh render [out.mp4] [flags...]        # Render 1080p60 MP4 (--backend ffmpeg)
./scripts/film.sh qa [args...]                       # Run bloodshot.qa_cli.main
./scripts/film.sh test [flags...]                    # Run vein_legend_tests.blood if present
./scripts/film.sh catalog <query> [flags...]         # Search Bloodshot APIs via tools.catalog
./scripts/film.sh example <name> [args...]           # Build & run a built-in Bloodshot example
```

## File Size Policy

- All multi-file Bloodshot modules under `vein_film/src/*.blood` obey the repository `<= 800`-line limit (enforced by `vein-tool guards`).
- Standalone Baku scene scripts under `vein_film/baku/*.blood` (e.g. `vein_wall.blood`, executed directly via `ba run <file>`) are intentionally kept as single-file scripts and exempted from the `<= 800`-line rule.
