# Signs files with our company's certificate, which Microsoft keeps. The workflow signed in to Azure
# before, so there is no password here.
param([Parameter(Mandatory, ValueFromRemainingArguments)][string[]]$Files)
$ErrorActionPreference = 'Stop'
foreach ($name in 'SIGNING_ENDPOINT', 'SIGNING_ACCOUNT', 'SIGNING_PROFILE') {
  if (-not [Environment]::GetEnvironmentVariable($name)) { throw "$name isn't set up yet." }
}
if (-not (Get-Module -ListAvailable ArtifactSigning)) {
  Install-Module ArtifactSigning -RequiredVersion 0.1.22 -Force -Repository PSGallery -Scope CurrentUser
}
Invoke-ArtifactSigning -Endpoint $env:SIGNING_ENDPOINT -CodeSigningAccountName $env:SIGNING_ACCOUNT `
  -CertificateProfileName $env:SIGNING_PROFILE -Files ($Files -join ',') -FileDigest SHA256 `
  -TimestampRfc3161 'http://timestamp.acs.microsoft.com' -TimestampDigest SHA256
foreach ($file in $Files) {
  $signature = Get-AuthenticodeSignature $file
  if ($signature.Status -ne 'Valid') { throw "$file isn't signed: $($signature.StatusMessage)" }
  if ($signature.SignerCertificate.Subject -notmatch 'Cherry Bridge AI Solutions LLC') {
    throw "$file names another publisher: $($signature.SignerCertificate.Subject)"
  }
  Write-Host "$file is signed by $($signature.SignerCertificate.Subject)"
}
