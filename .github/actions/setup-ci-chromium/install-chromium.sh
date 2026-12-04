#!/usr/bin/env bash
# Installs the pinned Playwright Chromium and its apt dependencies.
#
# Runner images ship third-party apt repositories (packages.microsoft.com and
# others) that Chromium does not need. When one of them is unavailable,
# `apt-get update` aborts the whole install, so retry once with only the
# Ubuntu archive enabled. A second failure is a real failure.
#
# The .deb files apt installed are kept beside the browser cache, each with its
# exact version. When the Ubuntu mirror is slow (25 MB took 10 minutes on
# 2026-10-22, 11 MB took 3.5 minutes on 2026-11-20), apt installs the same
# packages from disk and only refreshes its package lists. Their fingerprint
# goes to the step output `debs`, so the cache is saved again only when apt
# installed a different set (for example, an Ubuntu update of mesa).
#
# A mirror can also stop answering without closing the connection. apt then waits
# until the step's 15 minutes run out (seen four times on 2026-10-31), so it gets a
# stall limit that lets its own retries and the retry below run.
set -euo pipefail

sources_dir=${APT_SOURCES_DIR:-/etc/apt/sources.list.d}
disabled_dir=${APT_DISABLED_SOURCES_DIR:-/etc/apt/sources.list.d.ci-disabled}
archives_dir=${APT_ARCHIVES_DIR:-/var/cache/apt/archives}
deb_cache=${CHROMIUM_DEB_CACHE:-$HOME/.cache/hhr-chromium-debs}
browsers_dir=${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}
apt_conf_dir=${APT_CONF_DIR:-/etc/apt/apt.conf.d}
sudo_cmd=${CI_SUDO-sudo}

limit_apt_stalls() {
  printf 'Acquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nAcquire::Retries "2";\n' |
    $sudo_cmd tee "$apt_conf_dir/99hhr-ci-stall-limit" >/dev/null
}

has_cached_chromium() {
  [ -d "$browsers_dir" ] || return 1
  local binary
  binary=$(find "$browsers_dir" -maxdepth 4 -path '*/chromium*' -type f \
    \( -name 'chrome' -o -name 'headless_shell' -o -name 'chrome-headless-shell' \) 2>/dev/null | head -n 1)
  [ -n "$binary" ] && [ -x "$binary" ]
}

offline_dpkg_attempted=0

install_from_cached_debs() {
  [ -d "$deb_cache" ] || return 1
  has_cached_chromium || return 1
  command -v dpkg >/dev/null 2>&1 || return 1
  local debs=()
  local deb
  for deb in "$deb_cache"/*.deb; do
    [ -f "$deb" ] && debs+=("$deb")
  done
  [ "${#debs[@]}" -gt 0 ] || return 1

  offline_dpkg_attempted=1
  if $sudo_cmd env DEBIAN_FRONTEND=noninteractive dpkg -i --auto-deconfigure --skip-same-version "${debs[@]}"; then
    local audit
    audit=$(dpkg --audit 2>&1 || true)
    if [ -z "$audit" ]; then
      echo "Installed ${#debs[@]} cached Chromium dependency packages offline (skipped apt-get update)."
      return 0
    fi
  fi

  echo "::warning::Offline cached Chromium dependency install failed; falling back to apt-get."
  return 1
}

repair_dpkg_if_needed() {
  [ "$offline_dpkg_attempted" -eq 1 ] || return 0
  command -v dpkg >/dev/null 2>&1 || return 0
  command -v apt-get >/dev/null 2>&1 || return 0
  local audit
  audit=$(dpkg --audit 2>&1 || true)
  [ -n "$audit" ] || return 0
  echo "::warning::Repairing interrupted dpkg state before Playwright apt-get install."
  $sudo_cmd env DEBIAN_FRONTEND=noninteractive dpkg --configure -a || true
  $sudo_cmd apt-get update -qq || true
  $sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get -y -f install || true
}

seed_cached_debs() {
  # A cache miss has no folder yet; under pipefail a failing find would abort the install.
  [ -d "$deb_cache" ] || return 0
  local count
  count=$(find "$deb_cache" -maxdepth 1 -name '*.deb' | wc -l | tr -d ' ')
  [ "$count" -gt 0 ] || return 0
  $sudo_cmd mkdir -p "$archives_dir"
  find "$deb_cache" -maxdepth 1 -name '*.deb' -exec $sudo_cmd cp {} "$archives_dir/" \;
  echo "Reusing $count cached Chromium dependency packages."
}

# File names apt gives each installed package: name_version_arch.deb, with the
# epoch colon written as %3a.
installed_deb_names() {
  dpkg-query -W -f='${db:Status-Abbrev}|${Package}_${Version}_${Architecture}.deb\n' |
    awk -F'|' '$1 ~ /^ii/ { print $2 }' | sed 's/:/%3a/g'
}

keep_installed_debs() {
  mkdir -p "$deb_cache"
  find "$archives_dir" -maxdepth 1 -name '*.deb' -exec cp {} "$deb_cache/" \; 2>/dev/null || true
  local installed deb
  installed=$(installed_deb_names)
  # Versions apt replaced or never installed would be restored, and saved, forever.
  for deb in "$deb_cache"/*.deb; do
    [ -f "$deb" ] || continue
    grep -qxF "$(basename "$deb")" <<<"$installed" || rm -f -- "$deb"
  done
  local fingerprint
  fingerprint=$(find "$deb_cache" -maxdepth 1 -name '*.deb' -exec basename {} \; | LC_ALL=C sort | cksum | cut -d' ' -f1)
  echo "Keeping $(find "$deb_cache" -maxdepth 1 -name '*.deb' | wc -l | tr -d ' ') installed Chromium dependency packages (set $fingerprint)."
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    printf 'debs=%s\n' "$fingerprint" >> "$GITHUB_OUTPUT"
  fi
}

install_chromium() {
  repair_dpkg_if_needed
  npx playwright install --with-deps chromium
}

limit_apt_stalls
if install_from_cached_debs; then
  keep_installed_debs
  exit 0
fi

seed_cached_debs
if install_chromium; then
  keep_installed_debs
  exit 0
fi

echo "::warning::Chromium install failed; retrying once with only the Ubuntu apt sources."
$sudo_cmd mkdir -p "$disabled_dir"
for source in "$sources_dir"/*; do
  [ -f "$source" ] || continue
  if grep -qE '(archive|security|ports)\.ubuntu\.com|apt-mirrors\.txt' "$source"; then
    continue
  fi
  echo "Disabling third-party apt source: $(basename "$source")"
  $sudo_cmd mv "$source" "$disabled_dir/"
done

install_chromium
keep_installed_debs
