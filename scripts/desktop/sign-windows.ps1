# Signs Windows PE binaries (.exe, .dll, .node) with Microsoft Azure Trusted Signing.
# Reads configuration strictly from environment variables (zero secrets in the repository):
#   AZURE_SIGN_ENDPOINT      e.g. https://weu.codesigning.azure.net/
#   AZURE_SIGN_ACCOUNT       Trusted Signing account name
#   AZURE_SIGN_CERT_PROFILE  Certificate profile name
#   AZURE_SIGN_DLIB_PATH     Optional path to Azure.CodeSigning.Dlib.dll (auto-detected if omitted)
#   AZURE_SIGN_TIMESTAMP_URL Optional RFC3161 server (default: http://timestamp.acs.microsoft.com)
#
# Authentication uses DefaultAzureCredential (GitHub OIDC via azure/login@v2, or local `az login`).
param(
  [Parameter(Mandatory = $true, Position = 0, ValueFromRemainingArguments = $true)]
  [string[]]$Files,

  [string]$TimestampUrl = $(if ($env:AZURE_SIGN_TIMESTAMP_URL) { $env:AZURE_SIGN_TIMESTAMP_URL } else { "http://timestamp.acs.microsoft.com" }),

  [switch]$SkipVerify
)

$ErrorActionPreference = "Stop"

function Require-Env([string]$Name) {
  $value = [Environment]::GetEnvironmentVariable($Name)
  if ([string]::IsNullOrWhiteSpace($value)) {
    throw "Missing required environment variable: $Name (configure Azure Trusted Signing before enabling signing)."
  }
  return $value.Trim()
}

function Find-SignTool {
  if ($env:SIGNTOOL_PATH -and (Test-Path $env:SIGNTOOL_PATH)) {
    return $env:SIGNTOOL_PATH
  }
  $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }

  $kitRoots = @(
    "${env:ProgramFiles(x86)}\Windows Kits\10\bin",
    "${env:ProgramFiles}\Windows Kits\10\bin"
  )
  foreach ($root in $kitRoots) {
    if (-not (Test-Path $root)) { continue }
    $candidate = Get-ChildItem -Path $root -Filter "signtool.exe" -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\signtool\.exe$' } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($candidate) { return $candidate.FullName }
  }
  throw "signtool.exe not found. Install Windows 10/11 SDK Signing Tools or set SIGNTOOL_PATH."
}

function Find-Dlib {
  if ($env:AZURE_SIGN_DLIB_PATH) {
    if (-not (Test-Path $env:AZURE_SIGN_DLIB_PATH)) {
      throw "AZURE_SIGN_DLIB_PATH does not exist: $($env:AZURE_SIGN_DLIB_PATH)"
    }
    return (Resolve-Path $env:AZURE_SIGN_DLIB_PATH).Path
  }

  $searchRoots = @(
    "$env:USERPROFILE\.nuget\packages\microsoft.trusted.signing.client",
    "$env:LOCALAPPDATA\Microsoft\TrustedSigning",
    "${env:ProgramFiles}\WindowsPowerShell\Modules\TrustedSigning",
    "$env:USERPROFILE\Documents\PowerShell\Modules\TrustedSigning"
  )
  foreach ($root in $searchRoots) {
    if (-not (Test-Path $root)) { continue }
    $candidate = Get-ChildItem -Path $root -Filter "Azure.CodeSigning.Dlib.dll" -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.FullName -match '\\x64\\' } |
      Sort-Object FullName -Descending |
      Select-Object -First 1
    if ($candidate) { return $candidate.FullName }
  }
  throw "Azure.CodeSigning.Dlib.dll not found. Install Microsoft.Trusted.Signing.Client and set AZURE_SIGN_DLIB_PATH."
}

$endpoint = Require-Env "AZURE_SIGN_ENDPOINT"
$account = Require-Env "AZURE_SIGN_ACCOUNT"
$profile = Require-Env "AZURE_SIGN_CERT_PROFILE"
$signtool = Find-SignTool
$dlib = Find-Dlib

$resolvedFiles = @()
foreach ($file in $Files) {
  if (-not (Test-Path $file)) {
    throw "File to sign does not exist: $file"
  }
  $resolvedFiles += (Resolve-Path $file).Path
}
if ($resolvedFiles.Count -eq 0) {
  throw "No files provided to sign."
}

$metadataFile = Join-Path ([System.IO.Path]::GetTempPath()) ("cadrega-trusted-signing-" + [guid]::NewGuid().ToString("N") + ".json")
try {
  $metadata = @{
    Endpoint               = $endpoint
    CodeSigningAccountName = $account
    CertificateProfileName = $profile
  }
  $metadata | ConvertTo-Json -Depth 2 | Set-Content -Path $metadataFile -Encoding UTF8

  # Sign in small batches to avoid command-line length limits while reusing the token session.
  $batchSize = 16
  for ($i = 0; $i -lt $resolvedFiles.Count; $i += $batchSize) {
    $end = [Math]::Min($i + $batchSize - 1, $resolvedFiles.Count - 1)
    $batch = $resolvedFiles[$i..$end]
    Write-Host "[sign-windows] Signing $($batch.Count) file(s) via Azure Trusted Signing ($account / $profile)..."
    & $signtool sign /v /fd SHA256 /tr $TimestampUrl /td SHA256 /dlib $dlib /dmdf $metadataFile @batch
    if ($LASTEXITCODE -ne 0) {
      throw "signtool sign failed with exit code $LASTEXITCODE"
    }
  }

  if (-not $SkipVerify) {
    foreach ($file in $resolvedFiles) {
      & $signtool verify /pa /q $file
      if ($LASTEXITCODE -ne 0) {
        throw "signtool verify /pa failed for $file (exit code $LASTEXITCODE)"
      }
    }
    Write-Host "[sign-windows] Verified Authenticode signatures on $($resolvedFiles.Count) file(s)."
  }
} finally {
  if (Test-Path $metadataFile) {
    Remove-Item -Force $metadataFile -ErrorAction SilentlyContinue
  }
}
