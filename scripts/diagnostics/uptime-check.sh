#!/usr/bin/env bash
# External uptime check of the public hostnames, run hourly by .github/workflows/uptime.yml and
# runnable by hand. Read-only: no credentials, no data written. Exits non-zero when a check fails,
# so GitHub's workflow-failure notification is the alert.
#
# What each check tells apart (docs/investigations/2026-12-14-connectivity-and-membership.md):
# - the custom domains against the default Vercel domain: a domain problem, or the deployment;
# - Core's health: the database answers;
# - the member check with a dummy token: Core reaches Supabase Auth (401 = Auth answered;
#   503 = Auth unreachable from Core).
set -u

SLOW_SECONDS="${SLOW_SECONDS:-3}"
FAILED=0
REPORT=""

# A JWT-shaped token Supabase will refuse: it never identifies anyone.
b64() { printf '%s' "$1" | base64 | tr -d '=\n' | tr '/+' '_-'; }
DUMMY_TOKEN="$(b64 '{"alg":"ES256","typ":"JWT"}').$(b64 '{"sub":"00000000-0000-4000-8000-000000000000","exp":1}').bm90LWEtcmVhbC1zaWduYXR1cmU"

row() { REPORT="${REPORT}| $1 | $2 | $3 | $4 |"$'\n'; }

check() {
  local name="$1" expect="$2" url="$3"
  shift 3
  local body out code ttfb
  body="$(mktemp)"
  out="$(curl -sS -o "$body" -m 20 -w '%{http_code} %{time_starttransfer}' "$@" "$url" 2>&1)" || true
  code="${out%% *}"
  ttfb="${out##* }"
  if [[ ! "$code" =~ ^[0-9]{3}$ ]]; then
    code="none"
    ttfb="-"
  fi
  local verdict="ok"
  if [[ ! "$code" =~ ^($expect)$ ]]; then
    verdict="FAILED (expected $expect)"
    FAILED=1
    echo "::error title=$name::$url answered $code (expected $expect): ${out:0:200}"
  elif [[ "$name" == "Core health" ]] && ! grep -q '"status":"ok"' "$body"; then
    verdict="FAILED (status not ok)"
    FAILED=1
    echo "::error title=$name::$url did not report status ok"
  elif [[ "$ttfb" != "-" ]] && awk -v t="$ttfb" -v s="$SLOW_SECONDS" 'BEGIN { exit !(t > s) }'; then
    verdict="slow"
    echo "::warning title=$name::$url took ${ttfb}s to first byte"
  fi
  rm -f "$body"
  row "$name" "$code" "$ttfb" "$verdict"
  printf '%-34s %-5s %-9s %s\n' "$name" "$code" "$ttfb" "$verdict"
}

dns_check() {
  local name="$1" host="$2"
  if ! command -v dig >/dev/null 2>&1; then
    row "DNS $host" "-" "-" "skipped (no dig)"
    return
  fi
  local answer
  answer="$(dig +short +time=5 +tries=2 "$host" A @1.1.1.1 | grep -E '^[0-9.]+$' | tr '\n' ' ')"
  if [[ -z "$answer" ]]; then
    FAILED=1
    echo "::error title=$name::$host has no A record through 1.1.1.1"
    row "$name" "none" "-" "FAILED"
  else
    row "$name" "A" "-" "ok ($answer)"
  fi
  printf '%-34s %s\n' "$name" "${answer:-none}"
}

check "Website" "200" "https://essqu.com/"
check "Website www redirect" "301|308" "https://www.essqu.com/"
check "Core health" "200" "https://api.essqu.com/v1/health"
check "Dashboard sign-in page" "200" "https://admin.essqu.com/admin/login"
check "Core on its Vercel domain" "200" "https://engsoc-platform.vercel.app/v1/health"
check "Core reaches Supabase Auth" "401" "https://api.essqu.com/v1/me/membership" \
  -H "Origin: https://essqu.com" -H "Authorization: Bearer ${DUMMY_TOKEN}"
dns_check "DNS api.essqu.com" "api.essqu.com"
dns_check "DNS admin.essqu.com" "admin.essqu.com"

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "### ESSQU uptime $(date -u +%Y-%m-%dT%H:%MZ)"
    echo
    echo "| Check | Answer | First byte (s) | Result |"
    echo "| --- | --- | --- | --- |"
    printf '%s' "$REPORT"
  } >>"$GITHUB_STEP_SUMMARY"
fi
exit "$FAILED"
