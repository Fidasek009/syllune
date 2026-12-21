#!/usr/bin/env bash
set -euo pipefail
version="${RELEASE_TAG#v}"
files=(
  "artifacts/read-aloud-$version-chrome.zip"
  "artifacts/read-aloud-$version-firefox.zip"
  "artifacts/read-aloud-$version-sources.zip"
  "artifacts/read-aloud-$version-store-assets.zip"
  "artifacts/SHA256SUMS"
)
if ! gh release view "$RELEASE_TAG" >/dev/null 2>&1; then
  gh release create "$RELEASE_TAG" --draft --verify-tag --generate-notes
fi
if test "$(gh release view "$RELEASE_TAG" --json isDraft --jq .isDraft)" = true; then
  gh release upload "$RELEASE_TAG" "${files[@]}" --clobber
  gh release edit "$RELEASE_TAG" --draft=false --latest
  exit 0
fi
assets="$(gh release view "$RELEASE_TAG" --json assets --jq '.assets[].name')"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
for file in "${files[@]}"; do
  name="$(basename "$file")"
  if ! grep -Fxq "$name" <<<"$assets"; then
    gh release upload "$RELEASE_TAG" "$file"
    continue
  fi
  gh release download "$RELEASE_TAG" --pattern "$name" --dir "$temp"
  if ! cmp "$file" "$temp/$name"; then
    echo "Published asset differs: $name" >&2
    exit 1
  fi
done
