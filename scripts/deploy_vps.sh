#!/bin/bash
set -e

WEB_PARENT="/home/admin/domains/baocao.vgvina.com"
WEB_ROOT="$WEB_PARENT/public_html"
WEB_TEMP="$WEB_PARENT/public_html_new"
WEB_PREV="$WEB_PARENT/public_html_prev"

HKD_PARENT="/home/admin/domains/hkd.vgvina.com"
HKD_ROOT="$HKD_PARENT/public_html"
HKD_TEMP="$HKD_PARENT/public_html_new"
HKD_PREV="$HKD_PARENT/public_html_prev"

echo "=== Starting safe deployment to baocao + hkd (keeping public_html_prev for 1-click rollback) ==="

deploy_site() {
  local PARENT_DIR="$1"
  local SITE_ROOT="$2"
  local SITE_TEMP="$3"
  local SITE_PREV="$4"
  local SITE_LABEL="$5"

  [ -d "$SITE_TEMP" ] && rm -rf "$SITE_TEMP"

  local WELL_KNOWN_BACKUP=""
  if [ -d "$SITE_ROOT/.well-known" ]; then
    WELL_KNOWN_BACKUP="/tmp/well-known-${SITE_LABEL}-$(date +%s)"
    cp -r "$SITE_ROOT/.well-known" "$WELL_KNOWN_BACKUP"
  fi

  mkdir -p "$SITE_TEMP"
  tar -xzf /tmp/dist.tar.gz -C "$SITE_TEMP/"

  # Rotate previous backup so 1-click rollback is always available
  [ -d "$SITE_PREV" ] && rm -rf "$SITE_PREV"
  [ -d "$SITE_ROOT" ] && mv "$SITE_ROOT" "$SITE_PREV"
  mv "$SITE_TEMP" "$SITE_ROOT"

  if [ -n "$WELL_KNOWN_BACKUP" ] && [ -d "$WELL_KNOWN_BACKUP" ]; then
    cp -r "$WELL_KNOWN_BACKUP" "$SITE_ROOT/.well-known"
    rm -rf "$WELL_KNOWN_BACKUP"
  fi

  chown -R admin:admin "$SITE_ROOT"
  find "$SITE_ROOT" -type d -exec chmod 755 {} \;
  find "$SITE_ROOT" -type f -exec chmod 644 {} \;

  echo "=== $SITE_LABEL deployed (previous build kept at $SITE_PREV) ==="
}

deploy_site "$WEB_PARENT" "$WEB_ROOT" "$WEB_TEMP" "$WEB_PREV" "baocao"

if [ -d "$HKD_PARENT" ]; then
  deploy_site "$HKD_PARENT" "$HKD_ROOT" "$HKD_TEMP" "$HKD_PREV" "hkd"
fi

rm -f /tmp/dist.tar.gz

echo "=== Reloading OpenLiteSpeed web server ==="
if command -v systemctl >/dev/null 2>&1; then
  systemctl reload lsws 2>/dev/null || systemctl restart lsws 2>/dev/null || true
elif [ -f /usr/local/lsws/bin/lswsctrl ]; then
  /usr/local/lsws/bin/lswsctrl reload 2>/dev/null || true
fi

echo "=== Safe deployment completed ==="
