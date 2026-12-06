#!/bin/bash
set -e

rollback_site() {
  local SITE_ROOT="$1"
  local SITE_PREV="$2"
  local SITE_TMP="${SITE_ROOT}_rollback_tmp"
  local SITE_LABEL="$3"

  if [ ! -d "$SITE_PREV" ]; then
    echo "[SKIP] No previous release found at $SITE_PREV for $SITE_LABEL"
    return 0
  fi

  [ -d "$SITE_TMP" ] && rm -rf "$SITE_TMP"
  [ -d "$SITE_ROOT" ] && mv "$SITE_ROOT" "$SITE_TMP"
  mv "$SITE_PREV" "$SITE_ROOT"
  [ -d "$SITE_TMP" ] && mv "$SITE_TMP" "$SITE_PREV"

  echo "=== Rolled back $SITE_LABEL to previous release ==="
}

rollback_site "/home/admin/domains/baocao.vgvina.com/public_html" "/home/admin/domains/baocao.vgvina.com/public_html_prev" "baocao"
rollback_site "/home/admin/domains/hkd.vgvina.com/public_html" "/home/admin/domains/hkd.vgvina.com/public_html_prev" "hkd"

if command -v systemctl >/dev/null 2>&1; then
  systemctl reload lsws 2>/dev/null || systemctl restart lsws 2>/dev/null || true
elif [ -f /usr/local/lsws/bin/lswsctrl ]; then
  /usr/local/lsws/bin/lswsctrl reload 2>/dev/null || true
fi

echo "=== 1-Click Rollback completed ==="
