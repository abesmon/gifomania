#!/usr/bin/env bash
set -euo pipefail

version=$(node -p "require('./package.json').version")
if [[ "$version" != "$(node -p "require('./package-lock.json').version")" ||
      ! "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ||
      "${GITHUB_REF:?}" != "refs/tags/v$version" ]]; then
  echo 'Expected a stable vMAJOR.MINOR.PATCH tag matching the package and lockfile.' >&2
  exit 1
fi
if ! git merge-base --is-ancestor HEAD origin/main; then
  echo 'Only commits from main can be released.' >&2
  exit 1
fi
echo "version=$version" >> "${GITHUB_OUTPUT:?}"
