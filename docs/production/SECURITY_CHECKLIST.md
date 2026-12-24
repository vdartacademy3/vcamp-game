# Security Audit & Production Checklist

## Verified Protections
- **Password Hashing**: Argon2 (`argon2-cffi`) via `backend/app/auth/security.py`.
- **JWT Security**: Requires explicit `VCAMP_JWT_SECRET`/`JWT_SECRET` >= 32 characters in production; 24-hour expiration + server-side `EmployeeSession.is_revoked` invalidation on logout.
- **Role-Based Access Control (RBAC)**:
  - All HR Employee Directory, Attendance, OT Policy, OT Decision, Device Approval, and Question Management routes require `Depends(require_admin)`.
  - Employees can only inspect their own attendance/OT (`/api/attendance/my-ot`, `/my-summary`), conversations (`/api/conversations`), reminders, and companion preferences.
  - Self-approval of OT is blocked explicitly (`HTTP 403`) even for Administrators.
- **Workstation Authentication**:
  - Physical hardware SHA-256 fingerprint (`MachineGuid` + OS volume serial) + per-device random secret (`device_secret_hash`).
  - Browser-preview fingerprints are rejected (`403`) to prevent browser-based attendance spoofing.
- **File Uploads**:
  - 3D models (`companion_service.py`): strict `.glb`/`.gltf` extension + `glTF` header magic-byte check, 1 MB chunked upload streaming capped at 50 MB, UUID filename prefixing, `.resolve().is_relative_to()` path traversal guard.
  - Question uploads (`question_file_parser.py`): MIME/extension validation, schema checks, and duplicate hashing.
- **API Hardening & Secret Hygiene**:
  - Zero provider API keys embedded in frontend/desktop bundles (`VITE_GROQ_API_KEY` removed from `companionStore.ts`).
  - Security headers attached on all responses (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cache-Control: no-store`, `X-Request-ID`).
  - Rate limiting on `/api/auth/login`, `/api/auth/register`, `/api/attendance/sync`, `/api/attendance/ot/requests`, and `/api/attendance/hr/ot/records/{id}/decision`.
  - Redacting log formatter strips Bearer tokens, `gsk_*`, `sk-*`, and JSON password/secret fields.
- **Employee Privacy Notice**: Surfaced directly in `EmployeePortalModule.tsx` & `EmployeeAccountTab.tsx` detailing workstation metadata scope and explicit non-collection of keystrokes, screenshots, files, or browser history.
