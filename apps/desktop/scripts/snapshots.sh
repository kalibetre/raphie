#!/usr/bin/env bash
# Renders every scene in light and dark into target/snapshots, headless
# (Rune's --snap: same renderer as the window, no window, no network).
# Needs a GPU, so it runs locally rather than in CI. The images are for
# looking at and for pull requests; target/ is ignored, so none are committed.
set -euo pipefail
cd "$(dirname "$0")/.."
out=target/snapshots
mkdir -p "$out"
cargo build -p raphie-desktop
bin=target/debug/raphie-desktop
# 1280x800 at 2x is the size of the web workspace's reference screenshots, so
# the two can be compared side by side. --chrome draws the traffic lights
# where macOS puts them.
for scene in sign-in sign-in-this-mac device-code onboarding onboarding-teammate onboarding-work onboarding-provider new-conversation conversation-opened bot-setup teammate-setup scheduled-failures conversations unread inbox inbox-empty conversation conversation-quote attachments image-viewer model-picker model-picker-favorites model-picker-family permissions composer composer-full-access composer-context composer-nearly-full tools tools-unfinished reply-failed streaming working approval card-timeline card-earlier card-week card-list card-sources card-board card-item \
  settings-account settings-appearance settings-profile settings-profile-edited settings-profile-instructions \
  settings-models settings-models-filter settings-providers settings-providers-add settings-providers-sign-in settings-providers-subscription \
  settings-memory settings-memory-hindsight settings-memories settings-memories-editing \
  settings-mcp settings-mcp-command \
  settings-channels settings-channels-discord settings-channels-telegram \
  settings-sandbox settings-sandbox-container \
  settings-workspace settings-workspace-folder \
  settings-work settings-work-edit settings-work-running conversation-work \
  settings-jobs settings-jobs-create \
  settings-account settings-account-unreachable settings-account-runtime-down \
  settings-account-runtimes settings-account-pairing settings-account-pairing-code \
  settings-account-handoff-links settings-account-handoff-links-remote handoff-remote handoff-remote-task mentions-remote \
  settings-owner settings-owner-edited \
  composer-slash settings-skills settings-skills-editor settings-skills-new settings-skills-import \
  settings-diagnostics settings-activity settings-about settings-about-update settings-about-nightly dev-build nightly-build \
  settings-history settings-history-restore settings-profile-presets conversation-self-updates conversation-skill-notes settings-skills-by-bot settings-new-bot add-teammate-work add-teammate-work-knows settings-delete-bot; do
  for theme in light dark; do
    "$bin" --snap "$out/$scene-$theme.png" --scene "$scene" --theme "$theme" \
      --size 1280x800 --scale 2 --at 1.5 --chrome
  done
done
echo "Wrote $(ls "$out" | wc -l | tr -d ' ') snapshots to apps/desktop/target/snapshots"
