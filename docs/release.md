# Release Checklist

Concise runbook for cutting a `vein` release (`vX.Y.Z`). Run every `blood`, `just`, and build command inside `nix develop path:.`.

## 1. Pre-Release Reference Check

- **If upgrading Blood:** pull `../blood` (`git -C ../blood fetch --tags && git -C ../blood pull --ff-only`) and inspect every commit between the previous and new pinned revisions (`git -C ../blood log --oneline <old_rev>..<new_rev>` plus relevant diffs) so new features, lints, breaking changes, and `pkg/ui` / `web/js` fixes are captured.
- **If checking UI parity or interaction patterns:** refresh the local UI reference clone first (`git -C ../hex pull --ff-only`).
- **Keep `site/src/ui-web/{host,render}.js` synced** with `blood/vendor/ui/web/js/{host,render}.js` whenever `blood/vendor/ui/` changes.

## 2. Version Bump (`old` -> `X.Y.Z`)

Update every active version string across:

- `blood/vein_app/package.blood`
- `blood/vein_chrome_sync/package.blood`
- `blood/vein_chrome_sync/main.blood`
- `blood/vein_trade/util.blood` (`APP_VERSION`, `DEFAULT_USER_AGENT`)
- `blood/vendor/ui/linux/gles_prog_cache.h` (`SGPC_APP_VER`)
- `flake.nix`
- `justfile` (`flatpak version="X.Y.Z":`)
- `packaging/ai.luxus.vein.yml.in` (template rendered with release tarball SHA-256 during release)
- `packaging/build-flatpak.sh`
- `packaging/build-appimage.sh`
- `packaging/vein.iss` (`AppVersion`)
- `packaging/ai.luxus.vein.metainfo.xml` (prepend `<release version="X.Y.Z" date="YYYY-MM-DD">`)
- `site/package.json`
- `site/src/worker.ts` (fallback release metadata, asset URLs, and `vein-site/X.Y.Z` User-Agents)
- `site/src/ml-proxy.ts`
- `site/src/bridge/vein-playground.js`
- `site/app/release.blood`
- `site/app/version_badge.blood`
- `site/app/app_tests.blood`
- `README.md`
- `docs/blood-ui-gaps.md`
- `CHANGELOG.md` (add `## [X.Y.Z] - YYYY-MM-DD` under `## [Unreleased]`)

Verify no stale references remain (ignoring historical entries in `CHANGELOG.md` and `packaging/ai.luxus.vein.metainfo.xml`):

```bash
rg -n '<old_version>' blood/ site/ packaging/ flake.nix justfile README.md docs/
```

## 3. Pre-Push Verification

1. **Blood workspace, C shims, guardrails, bandage, native builds, and screenshot gate:**
   ```bash
   nix develop path:. -c bash -c 'just blood-check && just blood-test && just blood-c-tests && just blood-guards && just bandage && just blood-dead && just vein-app && just vein-chrome-sync && LIBGL_ALWAYS_SOFTWARE=1 just screenshot-check'
   ```
2. **Visual inspection (whenever UI/FX changed):** render affected views with `--preview <view>` / `--item <clipboard.txt>` using `LIBGL_ALWAYS_SOFTWARE=1` inside `nix develop path:.` and inspect the PNGs.
3. **Web WASM, `blood-web` site, typecheck, and Cloudflare Workers bundle:**
   ```bash
   bash site/wasm/build.sh && bash site/build.sh && (cd site && npm run typecheck && npx cf build)
   ```
4. **Hermetic Nix package build & out-of-tree smoke test:**
   ```bash
   nix build path:.#default && ./result/bin/vein --help >/dev/null && printf 'Item Class: Body Armours\nRarity: Rare\nBrood Coat\nSlipstrike Vest\n--------\nQuality: +20%% (augmented)\nItem Level: 79\n--------\n+112(100-119) to maximum Life\n' | ./result/bin/vein parse >/dev/null && rm -f result
   ```

## 4. Commit, Tag, and Push

```bash
git status --short
git add -A
git commit -m "release: vX.Y.Z — <concise summary>"
git tag -a vX.Y.Z -m "Vein vX.Y.Z"
git push origin main && git push origin vX.Y.Z
gh run list --limit 3
```
