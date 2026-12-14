<#
.SYNOPSIS
  Read-only connectivity check for essqu.com, api.essqu.com and admin.essqu.com, for a network
  where some of them fail (see docs/investigations/2026-12-14-connectivity-and-membership.md).

.DESCRIPTION
  Separates the three possible failures:
    1. DNS: the network's resolver can't resolve the name (or its CNAME target);
    2. hostname filtering: the name resolves, but connections carrying it (TLS SNI) are blocked;
    3. the application: the connection works and the server answers with an error.
  It resolves each name through the network's own resolver and public resolvers, then requests each
  site normally, and again with DNS bypassed (curl --resolve, the real hostname in TLS). Nothing is
  changed and no credentials are used. Results go to the screen and to a text file to send back.

  Windows PowerShell 5.1 or later; uses Resolve-DnsName and the curl.exe that ships with Windows.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\diagnostics\network-check.ps1
#>
param([string]$Out = "essqu-network-check-$(Get-Date -Format 'yyyyMMdd-HHmmss').txt")

$ErrorActionPreference = 'Continue'
$lines = New-Object System.Collections.Generic.List[string]
function Add-Line([string]$text) { Write-Host $text; $lines.Add($text) }

$names = @('essqu.com', 'api.essqu.com', 'admin.essqu.com', 'engsoc-platform.vercel.app')
$urls = [ordered]@{
  'essqu.com'                  = 'https://essqu.com/'
  'api.essqu.com'              = 'https://api.essqu.com/v1/health'
  'admin.essqu.com'            = 'https://admin.essqu.com/admin/login'
  'engsoc-platform.vercel.app' = 'https://engsoc-platform.vercel.app/v1/health'
}
# Vercel addresses that serve every ESSQU hostname (checked 2026-12-14).
$vercelIps = @('216.198.79.1', '64.29.17.1', '76.76.21.21')

Add-Line "ESSQU network check  $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')"
$resolvers = (Get-DnsClientServerAddress -AddressFamily IPv4 | Where-Object { $_.ServerAddresses } | ForEach-Object { $_.ServerAddresses }) | Select-Object -Unique
Add-Line "This network's DNS resolvers: $($resolvers -join ', ')"
Add-Line ''

Add-Line '== 1. DNS'
$resolved = @{}
foreach ($n in $names) {
  foreach ($server in @($null, '1.1.1.1', '8.8.8.8')) {
    $label = if ($server) { $server } else { 'network resolver' }
    $sw = [Diagnostics.Stopwatch]::StartNew()
    try {
      $p = @{ Name = $n; Type = 'A'; DnsOnly = $true; ErrorAction = 'Stop' }
      if ($server) { $p.Server = $server }
      $r = Resolve-DnsName @p
      $sw.Stop()
      $chain = ($r | ForEach-Object { if ($_.Type -eq 'CNAME') { "CNAME $($_.NameHost)" } elseif ($_.Type -eq 'A') { "A $($_.IPAddress)" } }) -join ' | '
      if (-not $server) { $resolved[$n] = @($r | Where-Object { $_.Type -eq 'A' } | ForEach-Object { $_.IPAddress }) }
      Add-Line ("  {0,-28} {1,-17} {2,5} ms  {3}" -f $n, $label, $sw.ElapsedMilliseconds, $chain)
    } catch {
      $sw.Stop()
      Add-Line ("  {0,-28} {1,-17} FAILED after {2} ms: {3}" -f $n, $label, $sw.ElapsedMilliseconds, $_.Exception.Message)
    }
  }
}
Add-Line ''

function Invoke-Check([string]$url, [string[]]$extra) {
  $format = '%{http_code} dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total} ip=%{remote_ip}'
  $curlArgs = @('-s', '-o', 'NUL', '-m', '20', '-w', $format) + $extra + @($url)
  $result = & curl.exe @curlArgs 2>&1
  $code = $LASTEXITCODE
  if ($code -ne 0) { return "curl error $code ($(($result | Out-String).Trim()))" }
  return ($result | Out-String).Trim()
}

Add-Line '== 2. HTTPS, normally (DNS, connection, TLS, server)'
$normal = @{}
foreach ($n in $urls.Keys) {
  $r = Invoke-Check $urls[$n] @()
  $normal[$n] = $r
  Add-Line ("  {0,-28} {1}" -f $n, $r)
}
Add-Line ''

Add-Line '== 3. HTTPS with DNS bypassed (the real hostname in TLS, a known Vercel address)'
$bypass = @{}
foreach ($n in @('api.essqu.com', 'admin.essqu.com', 'essqu.com')) {
  foreach ($ip in $vercelIps) {
    $r = Invoke-Check $urls[$n] @('--resolve', "$($n):443:$ip")
    $bypass["$n $ip"] = $r
    Add-Line ("  {0,-17} via {1,-14} {2}" -f $n, $ip, $r)
  }
}
Add-Line ''

Add-Line '== 4. Reading'
function Test-Answer([string]$r) { return $r -match '^(2|3)\d\d ' }
foreach ($n in @('api.essqu.com', 'admin.essqu.com')) {
  $dnsOk = $resolved.ContainsKey($n) -and $resolved[$n].Count -gt 0
  $normalOk = Test-Answer $normal[$n]
  $bypassOk = @($vercelIps | Where-Object { Test-Answer $bypass["$n $_"] }).Count -gt 0
  if ($normalOk) { $verdict = 'works on this network right now.' }
  elseif (-not $dnsOk -and $bypassOk) { $verdict = 'DNS problem: the network resolver cannot resolve it, but the site answers when DNS is bypassed. Address records (A) instead of the CNAME are expected to fix it.' }
  elseif ($dnsOk -and $bypassOk) { $verdict = 'resolves and answers when DNS is bypassed, but not normally: compare the addresses in section 1 with the Vercel addresses (a filtered or wrong answer from the resolver).' }
  elseif (-not $bypassOk -and (Test-Answer $bypass["essqu.com $($vercelIps[0])"])) { $verdict = 'hostname filtering: the same Vercel address serves essqu.com but refuses this name. Ask the network administrators to allow this hostname (TLS SNI / web filter); a DNS change alone will not fix it.' }
  else { $verdict = 'no connection to Vercel at all from this network (not specific to this name).' }
  Add-Line ("  {0,-17} {1}" -f $n, $verdict)
}
Add-Line ''
Add-Line "Saved to $Out (contains no passwords or tokens; it does contain this network's resolver addresses)."
$lines | Set-Content -Path $Out -Encoding utf8
