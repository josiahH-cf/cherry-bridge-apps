#!/bin/bash
# Signs one throwaway program with our certificate and lets Apple check it. Nothing is published.
set -euo pipefail
for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_SIGNING_IDENTITY APPLE_API_ISSUER APPLE_API_KEY NOTARY_KEY; do
  [ -n "${!name:-}" ] || { echo "$name isn't set up yet."; exit 1; }
done
work=$(mktemp -d)
keychain="$work/test.keychain-db"
trap 'security delete-keychain "$keychain" 2>/dev/null; rm -rf "$work"' EXIT
umask 077

printf '%s' "$APPLE_CERTIFICATE" | base64 -d > "$work/certificate.p12"
printf '%s' "$NOTARY_KEY" > "$work/notary.p8"
password=$(uuidgen)
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/certificate.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain" login.keychain-db

echo 'int main(void) { return 0; }' | cc -x c - -o "$work/throwaway"
codesign --force --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" --keychain "$keychain" "$work/throwaway"
codesign --verify --strict --verbose=2 "$work/throwaway"
codesign -dv --verbose=2 "$work/throwaway" 2>&1 | grep '^Authority=Developer ID Application: Cherry Bridge AI Solutions LLC'
ditto -c -k "$work/throwaway" "$work/throwaway.zip"
xcrun notarytool submit "$work/throwaway.zip" --wait --timeout 20m \
  --key "$work/notary.p8" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" | tee "$work/said"
grep -q 'status: Accepted' "$work/said"
echo "Apple accepted it."
