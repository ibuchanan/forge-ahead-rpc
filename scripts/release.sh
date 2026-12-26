#!/usr/bin/env bash
set -euo pipefail

[[ $# == 0 ]] || { echo 'Usage: release (pushes origin main)' >&2; exit 1; }
[[ $(git symbolic-ref --short HEAD) == main ]] || { echo 'Release from main.' >&2; exit 1; }
[[ -z $(git status --porcelain --untracked-files=all) ]] || { echo 'Commit or remove local changes first.' >&2; exit 1; }

# Resume only an annotated release tag whose commit is HEAD and whose subject
# identifies that same tag. Atomic release pushes leave this exact state behind
# when the first push fails.
head_subject=$(git show -s --format=%s HEAD)
for candidate in $(git tag --points-at HEAD); do
  [[ $candidate == v* && $(git cat-file -t "refs/tags/$candidate") == tag ]] || continue
  [[ $head_subject == "chore(release): $candidate" ]] || continue
  if remote_tag=$(git ls-remote --exit-code --refs origin "refs/tags/$candidate"); then
    remote_tag=${remote_tag%%$'\t'*}
    remote_main=$(git ls-remote --exit-code origin refs/heads/main)
    remote_main=${remote_main%%$'\t'*}
    [[ $remote_tag == $(git rev-parse "refs/tags/$candidate") && $remote_main == $(git rev-parse HEAD) ]] && exit 0
    continue
  else
    status=$?
    [[ $status == 2 ]] || exit "$status"
  fi
  git -c push.followTags=false push --atomic origin main "refs/tags/$candidate"
  exit
done

npm run release:check
[[ -z $(git status --porcelain --untracked-files=all) ]] || { echo 'Checks changed the worktree; inspect before releasing.' >&2; exit 1; }

version=$(git cliff --offline --no-exec --bumped-version)
version=${version#v}
tag="v$version"
tmp=$(mktemp -d "$(git rev-parse --git-path .)/release.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
git cliff --offline --no-exec --tag "$tag" --output "$tmp/CHANGELOG.md"
bun run --bun npm version "$version" --no-git-tag-version --ignore-scripts --allow-same-version
cp "$tmp/CHANGELOG.md" CHANGELOG.md
git add -- package.json CHANGELOG.md
git commit -m "chore(release): $tag"
git tag -m "$tag" "$tag"
git -c push.followTags=false push --atomic origin main "refs/tags/$tag"
