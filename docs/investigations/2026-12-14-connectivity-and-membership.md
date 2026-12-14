# Connectivity, latency and membership status — investigation, 14 December 2026

**Status (2026-12-14, 13:30 UTC):**

- **Done:** the investigation, including the Vercel logs and settings for both production
  projects.
- **Committed and pushed to `salim`** (Preview deployments only; production deploys from `main`):
  the reliability fixes, the move to Tokyo and the uptime check.
- **Awaiting the owner:**
  - the campus test, which decides the DNS change;
  - the credential rotation;
  - merging to `main`, which deploys.
- **Production untouched:** DNS, credentials and the database are unchanged; nothing is
  promoted.

Scope: `essqu.com` (website, ESWebsite, Vercel project `essqu-web`), `api.essqu.com` and
`admin.essqu.com` (Core, engsoc-platform, Vercel project `engsoc-platform`), and the Supabase
project behind both. Reported symptoms:

- on the university network `api.` and `admin.` "do not load at all" while `essqu.com` loads;
- the website shows "Unavailable: Your membership status couldn't be loaded right now" after
  signing in;
- both occasionally at home.

Reported window: 2026-12-14 14:43–15:43 Oman (10:43–11:43 UTC).

Labels: **Confirmed** (measured or read from logs, settings or source), **Hypothesis** (consistent
with all evidence, not yet tested where it fails), **Ruled out**, **Unknown**.

## 1. Executive summary

There are three separate problems.

| #   | Problem                                        | Finding                                                                                                                                                                | Resolution                                                                                                                                      |
| --- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A   | `api.`/`admin.essqu.com` unreachable on campus | **Confirmed** to fail before Vercel: no failed request was recorded. The mechanism (DNS of the CNAME, or hostname filtering) is a **Hypothesis** until the campus test | Campus test (`scripts/diagnostics/network-check.ps1`), then Vercel's rank-1 A records instead of the CNAME (only if the test shows DNS)         |
| B   | "Membership status couldn't be loaded"         | **Confirmed**: every membership request that reached Vercel succeeded. On campus the request never arrives (A); elsewhere one slow or failed attempt was final         | Fixed (website `819f73d`, Core `51780d6`): retries, request IDs, reference, Try again, one shared request; fully resolved on campus only with A |
| C   | Slow server responses                          | **Confirmed**: functions in Washington, database and Auth in Tokyo. The membership route spends ~1 s inside the function for an 11 ms query                            | Functions moved to Tokyo `hnd1` (Core `b653fb0`, website `5833b2f`); measured 9–17× faster server time for database routes                      |

**Other findings:**

- Production uses the database these documents call staging (**Confirmed**, 2.11).
- The website's "0.4% function errors" match 5 image-optimizer 400s out of 1,261 requests in the
  window. They don't reproduce and are unrelated (2.3).
- A service-role key and the Storage S3 keys were exposed in a local session log; rotation plan in
  section 8.

## 2. Evidence

Tests marked "from Oman" ran on the owner's PC on a home network (an Omani ISP, IPv4 only). The
investigator ran nothing from the university network.

### 2.1 University network (reported by the owner)

`https://engsoc-platform.vercel.app` and `https://essqu.com` load; `https://admin.essqu.com` and
`https://api.essqu.com` don't. The first three names are the same Vercel project and deployment
for Core.

### 2.2 Vercel request logs for the window (Confirmed)

Request logs for 10:43–11:43 UTC were complete (no further pages):

- **Core:** 969 requests.
  - **Every request succeeded:** 915 × 200, 36 × 204, 12 × 304, 4 × 201, 1 × 307, and one
    expected 404 (a member's own registration on a form they hadn't joined).
  - **No 5xx, and the firewall allowed every request.**
  - 703 requests came from Oman through the Mumbai edge: `admin.` 601 times and `api.` 102 times.
    The other 266 were the website's server calling Core.
- **Every `/v1/me/membership` request answered 200** (preflights 204), and **duplicates are
  visible**: two identical GETs in the same second, six times (fixed).
- Of the five sessions created in the window, the other four match a successful membership request
  within a second (10:55:14, 10:55:50, 11:18:35 and the rest). The session created at 10:56:52 has
  no membership request after it.
- Hobby keeps request logs only for a short recent period (asking from 11 December was refused as
  needing Observability Plus), and function logs for the last 30 minutes.

### 2.3 Website requests (Confirmed)

- 1,261 requests in the window, 1,235 from Oman. The firewall blocked 4 (WordPress scanners).
- There were 5 × 400 on `/_next/image`, on event pages, in Chrome desktop and iOS. 5/1,261 =
  0.40%, the dashboard's "function errors".
- Vercel's logged paths drop query strings (0 of 3,315 have one), so the rejected image addresses
  are unknown. All 79 optimizer addresses on the current event pages answer 200, so these are most
  likely browsers holding an older page or cover version.
- **Unrelated to A–C.**

### 2.4 The campus test in the logs (Confirmed, with a caveat)

- **Between 11:57 and 12:03 UTC**, `engsoc-platform.vercel.app` was loaded from Oman, all
  successfully, by:
  - desktop Chrome 158;
  - Chrome on iOS 159;
  - Safari 27.2;
  - WhatsApp's link preview.
- **In the same minutes, no request from those browsers reached `api.` or `admin.`.** The only
  Oman traffic to them was the investigator's own curl tests.
- **Interpretation:** if the custom domains were tried during the test, those requests did not
  reach Vercel. The failure is in the network path (DNS, TCP or TLS), not in Vercel or Core.
- **Caveat:** the logs carry a country, not an address, and a browser version is shared by many
  visitors. This supports, but cannot prove, that a particular device's request never arrived.
- The same browser families reached `admin.` (12:07, 12:25) and `api.` (from 12:24) later,
  presumably from another network.

### 2.5 Vercel settings (Confirmed)

| Setting                  | Core (`engsoc-platform`)                                            | Website (`essqu-web`)                                                           |
| ------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Plan                     | Hobby (team `eng-crafters`)                                         | Hobby                                                                           |
| Function region (before) | `iad1` (Washington), Fluid compute                                  | `iad1`, Fluid compute                                                           |
| Production branch        | `main` (`salim` pushes build Previews)                              | `main`                                                                          |
| Deployment protection    | Standard: all URLs except custom domains                            | Same                                                                            |
| Firewall, last 24 h      | No rules; every request allowed; Attack Mode and Bot Protection off | DDoS mitigation challenged 282 and blocked 21 (peak 01:00 UTC); no custom rules |
| Cron jobs                | 2 daily (the Hobby maximum)                                         | None                                                                            |
| Domains                  | `api.`, `admin.`, `engsoc-platform.vercel.app`, all verified        | `essqu.com`, `www.` → `essqu.com`, `essqu-web.vercel.app`                       |
| Observability            | Function logs and metrics: last 30 minutes only on Hobby            | Same                                                                            |

### 2.6 DNS and Vercel's domain configuration (Confirmed)

| Name             | What the visitor's resolver must produce                                                    |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `essqu.com`      | A records directly (Cloudflare flattens the apex; no CNAME is returned)                     |
| `api.`, `admin.` | `CNAME a9d637ec621b166f.vercel-dns-017.com` (Vercel's zone on AWS Route 53), then A records |
| `www.`           | `CNAME 04bb17f4f7c6ce4d.vercel-dns-017.com`, then A records; redirects to `essqu.com`       |
| `*.vercel.app`   | A records directly (zone `vercel.app`)                                                      |

- `essqu.com` is on Cloudflare DNS (DNS only, not proxied), with no DNSSEC, no AAAA records and no
  CAA records, TTL 300 s.
- From Oman, 10 of 10 lookups succeeded for every name through the router, `1.1.1.1`, `8.8.8.8`
  and `9.9.9.9`, and all four Route 53 nameservers answered.
- This home network drops DNS queries for `dns.google` on every resolver, so name-based DNS
  filtering exists on at least one Omani network path.
- **Vercel's own configuration** for `api.` and `admin.` (its domain-configuration API) lists these
  supported records:
  - **A records, rank 1:** `216.198.79.1` and `64.29.17.1`; rank 2: `76.76.21.21`;
  - **CNAME, rank 1:** the current `a9d637ec621b166f.vercel-dns-017.com`; rank 2:
    `cname.vercel-dns.com`;
  - certificates are issued by HTTP challenge, so A records keep renewal working.
- With DNS bypassed, Vercel serves `api.` and `admin.` with valid certificates on every one of
  those addresses.
- Certificates are valid on all names (Let's Encrypt; `*.vercel.app` uses Google Trust Services),
  HTTP/2 is negotiated, and no HTTP/3 is advertised.

### 2.7 Production performance from Vercel's own logs (Confirmed, `iad1`)

Function duration inside the function, real visitors, 12:24–12:32 UTC (168 Core and 75 website
invocations, no errors, 6 cold starts of about 0.37 s):

| Route                                                  | Median                                   | Worst seen |
| ------------------------------------------------------ | ---------------------------------------- | ---------- |
| Core `GET /v1/me/membership`                           | 1,059 ms                                 | 2,593 ms   |
| Core `GET /v1/me/profile`                              | 981 ms                                   | 1,306 ms   |
| Core `GET /v1/events`                                  | 653 ms                                   | 2,541 ms   |
| Core `GET /v1/health`                                  | 319 ms                                   | 328 ms     |
| Core dashboard pages (membership, members, leadership) | 9–30 ms when cached; 1.3–4.0 s otherwise | 4,043 ms   |
| Website `/`                                            | 488 ms                                   | 930 ms     |

The membership routine runs in 11 ms in the database (2.9). The rest is round trips from
Washington to Tokyo: Supabase Auth, then the query.

### 2.8 Controlled benchmark: Washington against Tokyo (Confirmed)

**Method:**

- The current production deployments (`iad1`) were compared with builds of the Tokyo commits
  deployed to the Production environment with `--skip-domain`. Those builds are **not promoted**:
  - Core: `engsoc-platform-1oo7whs03-eng-crafters.vercel.app`;
  - website: `essqu-4bouueyxy-eng-crafters.vercel.app`.
- Both were reached by the same path (deployment URL with the project's automation bypass), in 15
  interleaved rounds after one cold round, from Oman.
- Server time comes from each deployment's function logs.

| Request                                | Client TTFB after TLS, median (`iad1` → `hnd1`) | Server time, median (`iad1` → `hnd1`) |
| -------------------------------------- | ----------------------------------------------- | ------------------------------------- |
| Preflight (no Auth, no database)       | 0.31 s → 0.28 s                                 | 7 → 10 ms                             |
| Membership route, Supabase Auth check  | **0.97 s → 0.33 s**                             | **662 → 77 ms**                       |
| `/v1/health` (one query)               | 0.61 s → 0.27 s                                 | 307 → 18 ms                           |
| Core home page (database)              | 0.30 s → 0.25 s                                 | 317 → 31 ms                           |
| Core event page (database)             | 0.31 s → 0.25 s                                 | 314 → 26 ms                           |
| Admin sign-in page                     | 0.32 s → 0.26 s                                 | 14 → 12 ms                            |
| Website `/login` (no Core call)        | 0.33 s → 0.27 s                                 | 29 → 23 ms                            |
| Website home, **Core still in `iad1`** | 0.73 s → **1.01 s**                             | 511 → **815 ms**                      |

- **Cold first requests on the Tokyo builds:** 0.6–1.1 s.
- **The last row is the mixed state** (the website in Tokyo calling Core in Washington), and it is
  worse. **Core and the website must move together**, Core first.
- The website's home page with both in Tokyo wasn't measured: the controlled Core build is behind
  deployment protection, so the website can't call it. It is expected to fall well below today's
  0.73 s, because its time is spent waiting on Core.

### 2.9 Database (production, read-only) (Confirmed)

- PostgreSQL 17.6, 19 of 60 connections in use, no deadlocks.
- Routine means since 2026-09-13:
  - `get_my_membership` 11.3 ms over 1,503 calls;
  - `get_dashboard_access` 6.5 ms;
  - `get_own_profile` 8.7 ms;
  - `list_public_events` about 10 ms.
- **Slowest statements the app has ever run:** `get_membership_review_overview` 10.4 s once (mean
  12 ms) and `get_my_membership` 5.8 s once. Nothing has taken longer than 15 s.
- `app_runtime` has no `statement_timeout` (server default 120 s).

### 2.10 Supabase Auth and sign-ins (Confirmed)

- Supabase Auth answers from Oman in 0.31–0.39 s, with spikes to 1.3 s.
- Session tokens are ES256. Supabase doesn't write the Auth audit log to the database.
- Five sessions were created in the window (2.2).

### 2.11 Which database production uses (Confirmed)

- The live `essqu.com/login` page and the admin dashboard's browser code reference only the
  Supabase project called staging.
- All 6 events linked from the live `essqu.com/events` are rows of that database, which has exactly
  6 published events.

## 3. Causes

| Rank | Cause                                                                                       | Label                                          | Evidence                                                                                                                                                                                                               |
| ---- | ------------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Campus failures happen before Vercel                                                        | **Confirmed** (strongly supported; caveat 2.4) | No failed `api.`/`admin.` request exists in the logs; the firewall blocked nothing on Core; the same deployment works as `engsoc-platform.vercel.app` on campus; no matching requests from the test browsers (2.2–2.5) |
| 1a   | …because the campus resolver or DNS filter fails on the CNAME target `*.vercel-dns-017.com` | Hypothesis (most likely)                       | The only difference between the working and failing names is a CNAME the visitor's resolver must follow; DNS firewalls evaluate every name in a CNAME chain                                                            |
| 1b   | …or the campus firewall filters the hostnames `api.`/`admin.essqu.com`                      | Hypothesis                                     | Hostname-rated filters could rate the subdomains apart from `essqu.com` (a domain registered 2026-10-06)                                                                                                               |
| 2    | One failed or slow membership request was final                                             | **Confirmed**, fixed                           | Source (no retry); duplicates in the logs                                                                                                                                                                              |
| 3    | Functions in Washington, database and Auth in Tokyo                                         | **Confirmed**, fixed on `salim`                | 2.7, 2.8                                                                                                                                                                                                               |
| 4    | No time limits on the Auth check and database connect; none on statements                   | **Confirmed**; first two fixed                 | Source and settings (2.9)                                                                                                                                                                                              |

**Ruled out:**

- Vercel's firewall, Attack Mode and Bot Protection (nothing blocked on Core).
- Errors or timeouts in Core (none in the window).
- TLS certificates and IP routing (shared with working names).
- DNSSEC and IPv6 (neither in use).
- CORS (correct for `https://essqu.com`).
- Database capacity (19 of 60 connections, millisecond routines).
- The region, for the "does not load" symptom (the region only affects speed).

The network-check script decides between 1a and 1b: whether the campus resolver answers for
`api.essqu.com`, and whether the site answers when DNS is bypassed.

## 4. Changes made

### 4.1 Commits on `salim` (pushed; production deploys only from `main`)

| Repository | Commit    | Change                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Website    | `819f73d` | Membership status: up to 3 attempts on network errors, timeouts and 408/425/429/5xx (never 401/403/404 or a malformed answer), 600 ms then 1.8 s ±25%, `Retry-After` up to 5 s, 8 s per attempt and 20 s in all; `X-Request-Id: web-<reference>-<attempt>`; a reference code, **Try again**, an automatic retry when back online; the page and the menu share one request |
| Core       | `51780d6` | A 5 s limit on the Supabase Auth check behind every `/v1/me` route (503 instead of a hang); `member_auth_unavailable` and `own_membership_failed` logged with the request ID; a 10 s database connect timeout (30 s before)                                                                                                                                               |
| Core       | `b653fb0` | `"regions": ["hnd1"]` in `vercel.json`; cron jobs unchanged                                                                                                                                                                                                                                                                                                               |
| Website    | `5833b2f` | `vercel.json` with `"regions": ["hnd1"]`                                                                                                                                                                                                                                                                                                                                  |
| Core       | `1a30237` | Hourly external uptime check (`.github/workflows/uptime.yml`, `scripts/diagnostics/uptime-check.sh`) and the campus diagnostic (`scripts/diagnostics/network-check.ps1`)                                                                                                                                                                                                  |
| Both       | docs      | This report and the known gaps                                                                                                                                                                                                                                                                                                                                            |

**Not changed:**

- authentication and authorization rules;
- the CORS policy;
- the database;
- DNS;
- credentials;
- the projects' default region (still `iad1`; `vercel.json` overrides it per deployment).

### 4.2 Tests

- **Core:** 1,263 passed, 3 skipped, including new tests for the Auth limit, the request-ID logs
  and the abort; types, lint and format clean.
- **Website:** 278 of 281. The 3 failures (page visibility from `config/site-features.json`) also
  fail on the clean previous commit (17 of 20 in those files pass there), so they predate this
  work. Types and lint clean.
- **Browser check** (local website, simulated session, Core answered by the test): 7 of 7.
  - recovery after a network error and a 503;
  - one shared chain of 3 attempts (not 6);
  - request IDs per attempt;
  - after 3 failures, the message, reference and **Try again**, still signed in;
  - **Try again** recovers;
  - recovery when the browser comes back online.
- **Uptime script:** run by hand, all HTTP checks passed. The DNS checks run on GitHub's Linux
  runners.
- **Vercel Preview builds** of every pushed commit: Ready.

## 5. Rollout

1. **Merge `salim` into `main` for Core, then for the website, minutes apart.** The mixed state is
   slower (2.8).
2. **Check after each deploy:**
   - `X-Vercel-Id` shows `::hnd1::`;
   - `npx vercel@latest logs function-invocations --scope eng-crafters --project engsoc-platform`
     shows `functionRegion: hnd1`;
   - the membership route's median duration falls from ~1 s to ~0.1 s;
   - run the Uptime workflow once by hand (it starts hourly once it is on `main`);
   - the next day, both cron jobs ran.
3. **The controlled builds** in 2.8 are not promoted and can be deleted:
   `npx vercel@latest remove <url> --scope eng-crafters`.

**Rollback:**

- **Region:** revert `b653fb0` or `5833b2f` and redeploy. Alternatively, Vercel's Instant Rollback
  to the previous production deployment.
- **Code fixes:** revert `51780d6` or `819f73d`.
- None of these touch data.

## 6. Proposed, awaiting approval

| Priority | Change                                                                                                                                                                | Why                                                                                                                     | Rollback                                         |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| 1        | Rotate the credentials (section 8)                                                                                                                                    | Security                                                                                                                | Not applicable                                   |
| 2        | Run `network-check.ps1` on campus                                                                                                                                     | Decides 1a or 1b                                                                                                        | None needed                                      |
| 3        | If 1a: `api` and `admin` as A records `216.198.79.1` and `64.29.17.1` in Cloudflare, DNS only (Vercel's rank 1). If 1b: ask the university to allow the two hostnames | Removes the CNAME the campus resolver must follow                                                                       | Restore the CNAMEs (TTL 300 s)                   |
| 4        | `ALTER ROLE app_runtime SET statement_timeout = '30s'` (a migration)                                                                                                  | A stuck statement fails instead of holding a function for 120 s. The slowest legitimate statement on record took 10.4 s | `ALTER ROLE app_runtime RESET statement_timeout` |
| 5        | `Access-Control-Max-Age` 600 → 7200 s for the member routes                                                                                                           | The profile page sends 10 preflights per view (logs); Chrome would keep them for 2 h (Safari caps at 10 min)            | Revert                                           |
| 6        | One `/v1/me/overview` for the profile page                                                                                                                            | 10 parallel cross-origin requests and 10 preflights per page view                                                       | Not applicable                                   |

**Not recommended:**

- **Cloudflare's proxy in front of Vercel.** Vercel advises against it: its firewall and Bot
  Protection lose visibility, and certificate renewals can break. Every visitor would also reach
  Vercel from Cloudflare addresses, which Core's per-address rate limits would group together.
- **A same-origin proxy for `/me/*`.** It is only worth it if 1b is confirmed and the university
  can't allow the hostnames, and it can't cover the dashboard.
- **Paid observability.** The uptime check covers availability for free.

## 7. Outstanding

- **The campus test, then the DNS decision:** 6.3.
- **Credential rotation:** section 8.
- **Merge and deploy:** section 5.
- **The five image 400s:** reproduce on an event page with an older cover if they recur in the
  uptime summaries.
- **Hobby observability:** request logs only for a short recent period, function logs and metrics
  for 30 minutes. Keep the uptime summaries as the long-term record.

## 8. Credential rotation (required)

On 2026-12-14 the values of `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_S3_ACCESS_KEY_ID` and
`SUPABASE_S3_SECRET_ACCESS_KEY` were printed into an AI-assisted session's local log. They are in
no repository or commit. Treat them as compromised: the service-role key bypasses row-level
security.

**Where they are configured** (`vercel env ls`, names only):

- `SUPABASE_SERVICE_ROLE_KEY` in Core's Production, Preview, Preview for branch `staging`, and
  Development environments;
- the S3 keys in Core's Production only;
- each developer's `engsoc-platform/.env.local`.

**Where they are used** (source):

- the service-role key: Core `lib/auth/admin.ts` (account erasure and immediate activation) and the
  Access page;
- the S3 keys: Core `lib/membership/storage.ts`, the S3 client for every bucket.

The website and CI use none of them.

**Service-role key:**

1. In Supabase, create a **secret key** and a **publishable key** (API Keys).
2. Set Core's `SUPABASE_SERVICE_ROLE_KEY` in every environment listed above, and
   `NEXT_PUBLIC_SUPABASE_ANON_KEY`, plus the website's `SUPABASE_ANON_KEY`, to the new keys.
3. Deploy a Preview and check sign-in, the membership status, the dashboard and the Access page;
   then deploy Production.
4. **Disable the legacy API keys**, which revokes the exposed key.

**S3 keys:**

1. Create a new access key.
2. Replace both variables in Production and `.env.local`.
3. Redeploy, then check an event cover, a member photo, a project image and a verification
   document.
4. **Revoke the old key.**
