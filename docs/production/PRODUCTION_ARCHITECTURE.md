# Production Architecture

## System Topology
```
+-------------------------------+       HTTPS / TLS       +--------------------------------+
|  HR Dashboard (React + Vite)  | ----------------------> |  FastAPI Backend (Render)      |
|  Hosted: Vercel / Netlify     |                         |  uvicorn / gunicorn (ASGI)     |
+-------------------------------+                         |  - Auth & RBAC                 |
                                                          |  - Attendance & OT Engine      |
+-------------------------------+       HTTPS / TLS       |  - AI Question & Sentiment     |
|  VDart Companion (.exe / .msi)| ----------------------> |  - Device Verification         |
|  Windows Tauri Desktop Agent  |                         +---------------+----------------+
|  - Background Win32 Monitor   |                                         | PostgreSQL (TLS)
|  - Offline Sync Queue         |                                         v
|  - 3D Interactive Companion   |                         +--------------------------------+
+-------------------------------+                         | Managed PostgreSQL 16 (Render) |
                                                          | - Alembic Migrations           |
                                                          | - Connection Pooling           |
                                                          | - Automated Daily Snapshots    |
                                                          +--------------------------------+
```

## Responsibilities by Layer
- **Frontend (`dashboard/`)**: Static React SPA deployed to global CDN edge (`Vercel` or `Netlify`) with strict security headers and HTTPS requests to `VITE_API_BASE_URL`.
- **Desktop (`desktop/`)**: Distributed as signed/checksummed `VDart-Companion-Setup.exe` (NSIS) / `.msi`. Runs native Win32 lifecycle monitoring independently of companion overlay visibility and buffers attendance events offline in local vault storage until HTTPS connectivity resumes.
- **Backend (`backend/`)**: Stateless FastAPI API (`gunicorn`/`uvicorn`), enforcing RBAC (`EMPLOYEE`, `ADMIN`, `SUPER_ADMIN`), device identity checks, rate limiting, and server-side attendance/OT calculations.
- **Database**: Managed PostgreSQL 16 with Alembic versioned migrations, unique constraints preventing duplicate daily/OT records, and automated provider snapshots.
