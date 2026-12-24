# Backup, Recovery & Rollback Procedures

## 1. PostgreSQL Production Backups
- **Managed Provider Snapshots**: Enable automated daily backups + Point-In-Time Recovery (PITR) on Render PostgreSQL / Neon.
- **Manual Logical Dump (`pg_dump`)**:
```bash
pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" -f "vcamp_pg_$(date +%Y%m%d_%H%M%S).dump"
```
- **Restore Procedure**:
```bash
pg_restore --clean --if-exists --no-owner --no-acl -d "$DATABASE_URL" vcamp_pg_YYYYMMDD_HHMMSS.dump
```

## 2. Development SQLite Hot Backup
Admin API endpoint `POST /api/system/backup` executes `sqlite3.Connection.backup()` atomically in development mode (`VCAMP_DATA_DIR/backups/`) and confirms managed PostgreSQL status in production.

## 3. Desktop Offline Queue & Crash Recovery
- Events generated during internet outages persist in `vcamp_attendance_event_queue` (both Tauri app-data store and local cache) and flush chronologically on network reconnect (`online` event + 60s timer).
- Unclosed power-loss sessions close automatically upon next OS login using the last confirmed heartbeat (`is_estimated=True`). If post-shift hours are involved, `OvertimeRecord` enters `Needs Review` until confirmed by HR.

## 4. Application Rollback Strategy
1. **Schema Rollback**: Test `alembic downgrade -1` against staging before reverting code revisions.
2. **Backend/Frontend Rollback**: Re-deploy the previous verified commit/build in Render and Vercel/Netlify (`Deployments -> Instant Rollback`).
3. **Desktop Rollback**: Distribute prior signed/checksummed `VDart-Companion-Setup.msi`/`.exe` release artifact from `release/` or GitHub Releases.
