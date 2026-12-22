#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

REPO_NAME="${1:-Panda-Carrom-APK}"
echo "=== Panda Carrom Termux -> GitHub Actions APK Builder ==="

for tool in git gh unzip; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Installing missing tool: $tool..."
    pkg install -y "$tool"
  fi
done

# Auto-set Git identity if unset (avoids Git email auto-detection failure)
if [ -z "$(git config --global user.name || true)" ]; then
  git config --global user.name "nvadarsh"
fi
if [ -z "$(git config --global user.email || true)" ]; then
  git config --global user.email "nvadarsh@users.noreply.github.com"
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "Authenticate GitHub CLI:"
  gh auth login
fi

GH_USER="$(gh api user -q .login)"
FULL_REPO="${GH_USER}/${REPO_NAME}"

if [ ! -d ".git" ]; then
  git init -b main
fi
git add -A
if ! git diff --cached --quiet; then
  git commit -m "Panda Carrom mobile app + GitHub Actions APK build"
fi

if gh repo view "$FULL_REPO" >/dev/null 2>&1; then
  git remote remove origin 2>/dev/null || true
  git remote add origin "https://github.com/${FULL_REPO}.git"
  git branch -M main
  git push -u origin main --force
else
  gh repo create "$FULL_REPO" --public --source=. --remote=origin --push
fi

echo ""
echo "Pushed to: https://github.com/${FULL_REPO}"
echo "Waiting for GitHub Actions workflow to register..."
sleep 6
RUN_ID="$(gh run list -R "$FULL_REPO" -L 1 --json databaseId -q '.[0].databaseId' || true)"
if [ -n "$RUN_ID" ]; then
  echo "Watching build run #${RUN_ID} (~3-4 min)..."
  gh run watch "$RUN_ID" -R "$FULL_REPO" --exit-status
  mkdir -p /sdcard/Download/PandaCarrom
  gh run download "$RUN_ID" -R "$FULL_REPO" -n PandaCarrom-APK -D /sdcard/Download/PandaCarrom
  echo ""
  echo "SUCCESS! APK saved to:"
  echo "  /sdcard/Download/PandaCarrom/PandaCarrom.apk"
  echo "Direct browser download (Releases):"
  echo "  https://github.com/${FULL_REPO}/releases/tag/latest"
else
  echo "Open Actions tab to track the build:"
  echo "  https://github.com/${FULL_REPO}/actions"
fi
