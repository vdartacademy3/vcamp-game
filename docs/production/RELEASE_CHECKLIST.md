# Production Release Checklist (v3.0.0 / Desktop v1.0.0)

| Item | Status | Notes |
|---|---|---|
| Full project security & code audit | Completed | See `PROJECT_AUDIT.md` |
| PostgreSQL schema, pooling & Alembic (`0001`) | Completed | SQLite rejected when `VCAMP_ENV=production` |
| SQLite-to-PostgreSQL data migration script | Completed | `scripts/migrate_sqlite_to_postgres.py` |
| Automatic attendance + Overtime (OT) engine | Completed | Separate late login, potential OT & HR-approved OT |
| HR & minimal Employee web UIs + production builds | Completed | Zero `localhost:8000` or API key leaks in `dist/` |
| Hosting configs (`render.yaml`, `vercel.json`, `netlify.toml`) | Completed | Ready for GitHub + Render + Vercel connection |
| GitHub Actions CI/CD & Windows build workflows | Completed | `.github/workflows/ci-cd.yml`, `windows-installer.yml` |
| Unsigned Windows `.exe` / `.exe` Setup / `.msi` built | Completed | Outputs in `release/` with SHA-256 `checksums.txt` |
| Production `docs/production/` suite (12 docs) + `CHANGELOG.md` | Completed | Verified against repository |
| Re-build Windows installer with live `VITE_API_BASE_URL` | Pending User Action | Set `VCAMP_API_BASE_URL` once backend URL is provisioned |
| Cloud provisioning, HTTPS domain & Authenticode signing | Pending User Action | Requires cloud credentials, DNS & signing cert |
| Physical Windows workstation install/sleep/shutdown test | Pending User Action | Execute 10-step sign-off on real target laptop |
