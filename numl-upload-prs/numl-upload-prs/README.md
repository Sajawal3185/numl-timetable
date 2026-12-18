# Upload PRs 4 and 5

Both branches are made from `main` and are independent, so they can be reviewed in any order.

Each folder has:
- `*.patch`: the commit, to apply with git
- `files/`: the changed files at their repo paths (copy them over your checkout instead)
- `PR_DESCRIPTION.md`: paste into the PR

## Option A: apply the patch
    git checkout main && git pull origin main
    git checkout -b fix/upload-preview-revalidation
    git am --ignore-whitespace path\to\pr4-preview-revalidation\pr4-preview-revalidation.patch
    git push -u origin fix/upload-preview-revalidation

    git checkout main
    git checkout -b fix/upload-backend-validation
    git am --ignore-whitespace path\to\pr5-backend-validation\pr5-backend-validation.patch
    git push -u origin fix/upload-backend-validation

If `git am` complains about line endings, use Option B.

## Option B: copy the files
Create the branch from `main`, copy the contents of `files/` over the repo (same paths), then:
    git add -A
    git commit -m "<message from the patch>"
    git push -u origin <branch>

Open PR 4 and PR 5 against `main`.
