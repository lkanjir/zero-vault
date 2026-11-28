#!/usr/bin/env bash
set -euo pipefail

destination=${1:?Usage: install-cedar-verification-tools.sh DESTINATION}
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT

cedar_archive=cedar-policy-cli-experimental-x86_64-unknown-linux-gnu
cvc5_archive=cvc5-Linux-x86_64-static
curl --fail --silent --show-error --location --retry 3 --max-time 120 \
  --output "$scratch/cedar.tar.xz" \
  "https://github.com/cedar-policy/cedar/releases/download/cedar-policy-cli-v4.15.0/${cedar_archive}.tar.xz"
curl --fail --silent --show-error --location --retry 3 --max-time 120 \
  --output "$scratch/cvc5.zip" \
  "https://github.com/cvc5/cvc5/releases/download/cvc5-1.3.1/${cvc5_archive}.zip"

printf '%s  %s\n' \
  ec45d255bab4541426c37a75b8c6f4469d356f77c5e8f326d43d4fc0c39861b0 "$scratch/cedar.tar.xz" \
  1a1cda20d2df4938fa4944a69f33ddc9172e319ece0eed0aa09c4d7abede3ed1 "$scratch/cvc5.zip" \
  | sha256sum --check

tar -xJOf "$scratch/cedar.tar.xz" "$cedar_archive/cedar" > "$scratch/cedar"
unzip -p "$scratch/cvc5.zip" "$cvc5_archive/bin/cvc5" > "$scratch/cvc5"
mkdir -p -- "$destination"
install -m 755 -- "$scratch/cedar" "$scratch/cvc5" "$destination/"
