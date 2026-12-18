# Classical Japanese Workbench — Mac app: how changes reach users

Read ` HANDOFF.md` (note the leading space in the file name) for the app itself. This file is about the
workflow.

## The master copy is GitHub

- Source (public, MIT License): `xxbroger/classical-japanese-workbench`, branch `main`.
- Downloads and updates (public): `xxbroger/classical-japanese-workbench-releases`, set in
  `Resources/Info.plist` as `CJWUpdateRepo`.
- The user's Mac folder `~/Classical Japanese Workbench Local/` is a clone. It also holds
  things that are not in git: the OCR models (`ndlkotenocr-lite/`, `metom/model_repo`, `metom/models` with
  the personal Custom v3 model), `Library Sources/`, `dist/` and `.package-cache/`.

## Making a change (Claude)

1. Attach the source repo with push access (`add_repo` with owner `xxbroger`, repo
   `classical-japanese-workbench`, access `push`), clone it, and work in the clone. Don't edit the Mac
   folder through the device bridge at the same time, or the two copies drift apart.
2. Check what you can without a Mac. Run `node --check` on edited JS, and run headless Playwright tests
   of `Resources/WebUI` with a stubbed `window.webkit` bridge. There's no Swift compiler in the cloud: the
   build on the Mac is the compile check.
3. Commit with a message a colleague could read: by default it becomes the test build's release note. Push to
   `main`. Pushing doesn't build or publish anything.
4. Publish a test build **on the user's Mac**, when the user says so: `bash test-release.sh "What changed"`
   (`--dry-run` does everything except publish). It builds the last commit in a temporary copy and needs a
   clean folder that matches GitHub's `main`. To leave uncommitted work out of a build, run it from a
   separate `git worktree` of `main`.
5. Tell the user what changed, that the test build is ready to install from the app's menu with
   **Check for Updates…** (with **Receive Test Builds** turned on), and that they should run `git pull` in
   the Mac folder before building or editing there.
6. When the user says it's good, release it to everyone: run
   `gh workflow run release-to-everyone.yml --repo xxbroger/classical-japanese-workbench`
   (optionally with `-f version=1.1.7 -f notes="…"`), or have the user click **Run workflow** on GitHub.

## What the automation does

- `test-release.sh` (on the Mac) publishes test builds.
  - It builds with `build.sh` for Apple silicon and Intel, adds `metom/*.py` and runs the app's self-test.
  - The version is the newest published `v<number>` plus one in the last place.
  - It zips the app as `…-<ver>-mac-core-r<CJWRuntimeVersion>.zip`, signs it with the private release key
    (Ed25519 over the SHA-256) and publishes a **pre-release** to the releases repo.
- `.github/workflows/test-build.yml` does the same on one of GitHub's Macs, with the `CJW_SIGNING_KEY` and
  `RELEASES_TOKEN` secrets. It's a backup that only runs when started by hand: since 2026-12-14 GitHub has
  had no Mac free for it ("The job was not acquired by Runner of type hosted").
- A "core" build has no bundled Python or models (a few MB instead of about 300 MB). When installing
  one, `UpdateManager.swift` copies `Contents/Resources/{python,ndlkotenocr-lite,metom}` from the
  installed app, keeping any file the update brings, and re-signs the app ad hoc. A copy built with
  `build.sh` has no bundled runtime: it uses the project folder's models, and any core build fits it.
- Copies of the app only take pre-releases when **Receive Test Builds** (in the app menu) is on.
- `release-to-everyone.yml` turns a pre-release into a normal release, so every copy is offered it.

## When a full release is needed (the user runs it on the Mac)

`bash release.sh <new minor version, e.g. 1.2.0> "notes"` runs `package.sh`. That builds the whole app,
including Python and the models, plus the DMG for new users, and publishes `…-mac.zip`.

A full release is needed when:
- the bundled Python packages or OCR models in `package.sh` change. Raise `CJWRuntimeVersion` in
  `Resources/Info.plist` by one in the same change. Core builds are then only offered to copies that
  already have the new runtime, so older copies take the full release first.
- new colleagues need a fresh DMG with the current version.

## Changing the build instructions

The workflows are in `.github/workflows/`. Through the device bridge Claude can't write there, so
`setup-github.sh` moved them in from `ci-workflows/` at setup. In a cloud clone, editing them works, but
pushing them may be refused if the session's GitHub credentials lack the "workflow" permission. In that
case, give the user the file and have them commit it.

## The Windows app (separate repo): keep shared changes in step

- The Windows app is built from the public repo `xxbroger/classical-japanese-workbench-web` (on the user's
  Windows PC: `%USERPROFILE%\Projects\classical-japanese-workbench-web`, with this repo cloned next to it).
  Its `CLAUDE.md` describes it; its interface is `src/`, an Electron app in `desktop/`.
- `app.js`, `sources.js`, `export.js`, `dictionary.js`, `ai-agent.js`, `styles.css` and `index.html` exist in
  both `Resources/WebUI/` here and `src/` there, differing only where an edition needs to. When a change here
  isn't Mac-specific, port it to `src/` in that repo too (and the other way round), and tell the user. That
  repo's `desktop/` tests (`npm.cmd test`, Windows only) check the Windows side.
- The releases repo is shared. Windows releases are tagged `windows-v<version>` and carry
  `…-windows-setup.exe` + `.sig`, signed with the same key. Mac scripts and the Mac updater ignore them; never
  edit or delete them from here. The release tagged `windows-latest` is the Windows permanent download link
  (refreshed by the Windows repo's "release to everyone"); leave it alone too.
- The release tagged `mac-latest` is the Mac permanent download link: one asset,
  `Classical-Japanese-Workbench-mac.dmg`, a fixed-name copy of the newest full release's disk image, never marked
  Latest. `release.sh` refreshes it. Core test builds released with "Release to everyone" have no disk image, so the
  link keeps the last full installer and the app updates itself after installing. It has no update zip, so the Mac
  updater skips it; `release.sh`'s version check and `release-to-everyone.yml` only read `v<number>` tags. The front
  page links both permanent links and tells people not to pick from the Releases list (GitHub can't pin releases;
  the list is by date, so test builds land on top).
- The releases repo's front page is `README.md` + Japanese `README.ja.md` (downloads for both apps, features,
  shortcuts, how to cite, licence). Its Mac install steps mirror `Resources/Package/READ ME FIRST.txt`: change
  them together. The Windows repo's `CLAUDE.md` ("Sharing") says how they're edited.
- The guides `Resources/Package/Quick Start.pdf` and `Getting Started Guide.pdf` (sources and rebuild steps in
  the `… source/` folders next to them) are also published on the releases repo as `guides/Mac-Quick-Start.pdf` and
  `guides/Mac-Getting-Started-Guide.pdf`, linked from both READMEs under "Guides". After changing a guide, upload
  the new PDF there too (`gh api -X PUT repos/…/contents/guides/<file>` with the current `sha`).
- Licence and credits (open source since 2026-12-13): both source repos are **public** under the **MIT
  License**. The user stays anonymous: the copyright holder is "the author of Classical Japanese Workbench"
  (never a personal name). `LICENSE` (repo root) and `Resources/WebUI/LICENSE.txt` hold the MIT text;
  `Resources/WebUI/THIRD-PARTY-NOTICES.txt` lists every bundled component and the sample texts' sources (sample
  transcriptions/translations are CC BY-SA 4.0). All of these are identical to the Windows repo's root `LICENSE`
  and `src/` copies and the releases repo's `LICENSE` / `THIRD-PARTY-NOTICES.txt`; the app menu's **License and
  Credits** opens them. The copyright line ("… MIT License.") is also in `Info.plist` (`NSHumanReadableCopyright`,
  shown in About), `AppDelegate.swift` (About text) and `READ ME FIRST.txt`. `CITATION.cff` drives GitHub's
  "Cite this repository". If a bundled component changes (Python packages in `package.sh`, models), update the
  notices in all three places.
- **Anonymity in a public repo**: commit as `the author of Classical Japanese Workbench
  <358550564+xxbroger@users.noreply.github.com>` (set `git config user.name/user.email` in every clone). Never
  write the user's name, home-folder paths (`/Users/<name>/…`, `C:\Users\<name>\…`), cloud-folder names or
  affiliation into files, commit messages or notes: use `~/…` or `%USERPROFILE%\…`. The history was rewritten on
  2026-12-13 to remove these. (`CFBundleIdentifier` still contains `edu.berkeley`; it can't change without a
  migration plan, see Never.)

## Never

- Commit or print the private key `~/.classical-japanese-workbench/release-signing-key`. It is also a
  GitHub secret. Losing it means existing copies reject every future update.
- Change `CJWUpdatePublicKey`, `CFBundleIdentifier` or the asset naming
  (`-mac.zip`, `-mac-core-r<N>.zip`, `.sig`) without a migration plan: installed copies depend on them.
- Commit the OCR models, `Library Sources/` or `dist/`. They're git-ignored.
- Publish a version number lower than one already released. `release.sh` checks this, and test
  builds always count up.
