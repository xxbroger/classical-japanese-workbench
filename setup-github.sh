#!/usr/bin/env bash
# =============================================================================
# Classical Japanese Workbench — one-time setup for automatic test builds
#
#   bash setup-github.sh                       (source repo: xxbroger/classical-japanese-workbench)
#   bash setup-github.sh owner/other-name      (to use another name)
#
# Run it once, AFTER the first full release (bash release.sh 1.1.0 "…"). It:
#   1. saves the current work as a git commit on the branch "main"
#   2. creates a PRIVATE GitHub repo for the source code and connects this folder to it
#   3. stores two secrets in that repo, so GitHub can build and publish updates:
#        CJW_SIGNING_KEY  your release key (the same one release.sh uses)
#        RELEASES_TOKEN   a token allowed to publish to the public releases repo (you create it, step 5)
#   4. pushes the code. From then on every push to main makes a test build automatically.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SOURCE_REPO="${1:-xxbroger/classical-japanese-workbench}"
PB=/usr/libexec/PlistBuddy
PLIST="$SCRIPT_DIR/Resources/Info.plist"
KEY_FILE="$HOME/.classical-japanese-workbench/release-signing-key"

die() { printf '\n!! %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

# -----------------------------------------------------------------------------
step "[1/6] Checking what's needed"
command -v git >/dev/null || die "git is missing. Install Apple's command line tools: xcode-select --install"
command -v gh >/dev/null || die "The GitHub tool is missing. Install it with: brew install gh   then run: gh auth login"
gh auth status >/dev/null 2>&1 || gh auth login
[[ -f "$KEY_FILE" ]] || die "No release key yet. Make the first full release first:  bash release.sh 1.1.0 \"First version with automatic updates\""
PUBKEY="$($PB -c 'Print :CJWUpdatePublicKey' "$PLIST" 2>/dev/null || true)"
[[ -n "$PUBKEY" ]] || die "Resources/Info.plist has no CJWUpdatePublicKey yet. Run release.sh first."
RELEASES_REPO="$($PB -c 'Print :CJWUpdateRepo' "$PLIST")"
gh repo view "$RELEASES_REPO" >/dev/null 2>&1 || die "The releases repo $RELEASES_REPO doesn't exist yet. Run release.sh first (it creates it)."
# The GitHub build instructions arrive in ci-workflows/ (Claude can't write into .github): move them
if [[ -d ci-workflows ]]; then
  mkdir -p .github/workflows
  mv -f ci-workflows/*.yml .github/workflows/
  rmdir ci-workflows 2>/dev/null || true
fi
[[ -f .github/workflows/test-build.yml ]] || die ".github/workflows/test-build.yml is missing"
echo "    OK — releases go to $RELEASES_REPO, source will be in $SOURCE_REPO"

# -----------------------------------------------------------------------------
step "[2/6] Saving the current work in git (branch main)"
[[ -d .git ]] || git init -b main >/dev/null
git add -A
BIG=""
while IFS= read -r -d '' F; do
  [[ -f "$F" ]] || continue
  SIZE="$(stat -f %z "$F")"
  if (( SIZE > 50000000 )); then BIG+="  $F ($((SIZE / 1048576)) MB)"$'\n'; fi
done < <(git diff --cached --name-only -z)
[[ -z "$BIG" ]] || die "These files are too big for GitHub; add them to .gitignore first:
$BIG"
if ! git diff --cached --quiet; then
  git commit -m "Automatic updates through GitHub; test builds" >/dev/null
  echo "    Committed."
fi
BRANCH="$(git branch --show-current)"
if [[ "$BRANCH" != "main" ]]; then
  if git show-ref --verify --quiet refs/heads/main; then
    git merge-base --is-ancestor main HEAD \
      || die "Branch main has commits that $BRANCH doesn't. Merge them first (git checkout main && git merge $BRANCH), then run this again."
    git branch -f main HEAD
  else
    git branch main HEAD
  fi
  git checkout -q main
  echo "    Now on branch main (the branch $BRANCH is kept as it was)."
fi

# -----------------------------------------------------------------------------
step "[3/6] Private GitHub repo for the source code"
if git remote get-url origin >/dev/null 2>&1; then
  echo "    Already connected: $(git remote get-url origin)"
elif gh repo view "$SOURCE_REPO" >/dev/null 2>&1; then
  git remote add origin "https://github.com/$SOURCE_REPO.git"
  echo "    Connected to the existing repo $SOURCE_REPO"
else
  gh repo create "$SOURCE_REPO" --private --source . --remote origin \
    --description "Classical Japanese Workbench (Mac app) — source code" >/dev/null
  echo "    Created https://github.com/$SOURCE_REPO (private)"
fi
gh auth setup-git >/dev/null 2>&1 || true
SOURCE_REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
VIS="$(gh repo view --json visibility -q .visibility)"
if [[ "$VIS" != "PRIVATE" ]]; then
  read -r -p "    Warning: $SOURCE_REPO is $VIS, so anyone can read the source code. Continue anyway? [y/N] " A
  [[ "$A" =~ ^[Yy] ]] || die "Stopped. Make the repo private on GitHub (Settings → Danger Zone), then run again."
fi

# -----------------------------------------------------------------------------
step "[4/6] Storing the release key as a GitHub secret"
gh secret set CJW_SIGNING_KEY --repo "$SOURCE_REPO" < "$KEY_FILE"
echo "    CJW_SIGNING_KEY saved (only GitHub's build can read it; nobody can view it again)."

# -----------------------------------------------------------------------------
step "[5/6] Permission to publish to $RELEASES_REPO"
if gh secret list --repo "$SOURCE_REPO" 2>/dev/null | grep -q '^RELEASES_TOKEN'; then
  echo "    RELEASES_TOKEN is already set."
else
  cat <<EOF

    GitHub needs a token that may publish releases in $RELEASES_REPO.
    A page will open where you create it:

      Token name ........ Workbench releases
      Expiration ........ the longest offered (you'll redo this step when it expires)
      Repository access . Only select repositories → $(basename "$RELEASES_REPO")
      Permissions ....... Repository permissions → Contents → Read and write

    Then click "Generate token" and copy it.

EOF
  read -r -p "    Press Return to open the page… " _
  open "https://github.com/settings/personal-access-tokens/new" 2>/dev/null || true
  read -r -s -p "    Paste the token here (it stays hidden) and press Return: " TOKEN
  echo
  [[ -n "$TOKEN" ]] || die "No token entered. Run this script again when you have it."
  GH_TOKEN="$TOKEN" gh api "repos/$RELEASES_REPO" -q .full_name >/dev/null 2>&1 \
    || die "GitHub didn't accept that token. Check that you copied all of it."
  printf '%s' "$TOKEN" | gh secret set RELEASES_TOKEN --repo "$SOURCE_REPO"
  unset TOKEN
  echo "    RELEASES_TOKEN saved."
fi

# -----------------------------------------------------------------------------
step "[6/6] Uploading the source code"
git push -u origin main

cat <<EOF

==> Done.
    The first test build is starting now (it takes about 5 minutes):
      https://github.com/$SOURCE_REPO/actions
    GitHub emails you if a build fails.

    In the app, turn on  Classical Japanese Workbench menu → Receive Test Builds
    to be offered each test build. When one is good, release it to colleagues at
      https://github.com/$SOURCE_REPO/actions/workflows/release-to-everyone.yml  → Run workflow
EOF
