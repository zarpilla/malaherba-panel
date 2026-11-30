#!/usr/bin/env bash
# Builds the image and puts it in the registry: deploy/publish.sh <account>/malaherba-panel. Tags: the commit, and latest.
# A public image has everything in it: the source and the page. Keys never are (.dockerignore).
set -euo pipefail
image=${1:?usage: deploy/publish.sh <account>/<name>}
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "there are changes with no commit" >&2; exit 1; }
tag=$(git rev-parse --short HEAD)
docker build --platform linux/amd64 -t "$image:$tag" -t "$image:latest" .
docker push "$image:$tag"
docker push "$image:latest"
echo "IMAGE=$image:$tag"
