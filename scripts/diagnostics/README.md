# Diagnostics

Read-only tools for investigating problems outside the code. None of them changes anything or
uses credentials.

| Script              | What it does                                                                                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `network-check.ps1` | On a network where `api.essqu.com` or `admin.essqu.com` fail: resolves the ESSQU names through the network's resolver and public ones, requests each site normally and with DNS bypassed, and says whether the problem is DNS, hostname filtering or the application. Writes a text file to send back. |

| `uptime-check.sh` | Hourly external check (`.github/workflows/uptime.yml`): the three hostnames, Core on its Vercel domain, Core's database (`/v1/health`), Core's reach to Supabase Auth (a dummy token must get 401) and DNS. A failed run is the alert (GitHub's workflow-failure email); the run's summary lists each check and its time to first byte. Runnable by hand: `bash scripts/diagnostics/uptime-check.sh`. |

Run `network-check.ps1` on the affected network (Windows 10 or later):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\diagnostics\network-check.ps1
```

On macOS or Linux, the same checks by hand:

```sh
nslookup api.essqu.com                      # the network's resolver
nslookup a9d637ec621b166f.vercel-dns-017.com
curl -s -o /dev/null -w '%{http_code}\n' https://api.essqu.com/v1/health
curl -s -o /dev/null -w '%{http_code}\n' --resolve api.essqu.com:443:216.198.79.1 https://api.essqu.com/v1/health
```

Background and how to read the results:
[the 2026-12-14 investigation](../../docs/investigations/2026-12-14-connectivity-and-membership.md).
