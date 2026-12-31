#!/usr/bin/env bash
# Configures GitHub Actions PR permissions and mandatory Branch Protection Rules
# for `develop` (Quality) and `main` (Production) on AuronForge/ultron.
set -euo pipefail

REPO="${1:-AuronForge/ultron}"

echo "[1/3] Enabling GitHub Actions to create Pull Requests on $REPO..."
gh api -X PUT "repos/$REPO/actions/permissions/workflow" \
  -f default_workflow_permissions=read \
  -F can_approve_pull_request_reviews=true

echo "[2/3] Configuring Branch Protection on develop (Quality Gates obrigatórios)..."
gh api -X PUT "repos/$REPO/branches/develop/protection" \
  -H "Accept: application/vnd.github+json" \
  --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Governance & DLP Gate",
      "Quality Matrix (ubuntu-latest)",
      "Quality Matrix (windows-latest)"
    ]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
EOF

echo "[3/3] Configuring Branch Protection on main (Staging/Homologação Gates obrigatórios)..."
gh api -X PUT "repos/$REPO/branches/main/protection" \
  -H "Accept: application/vnd.github+json" \
  --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Staging Governance, Strict SemVer & Audit",
      "Staging Matrix (ubuntu-latest)",
      "Staging Matrix (windows-latest)"
    ]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "require_code_owner_reviews": false,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
EOF

echo "[OK] Branch protection & GitHub Actions PR permissions configured on $REPO!"
