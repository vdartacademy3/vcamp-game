# Frontend Deployment Guide (React HR & Employee Dashboard)

## Build Configuration
The frontend dashboard lives in `dashboard/` and compiles via Vite (`npm run build` -> `dist/`).

### Required Build Environment Variable
Set `VITE_API_BASE_URL` (or `VITE_BACKEND_URL`) to the live HTTPS backend base URL ending in `/api`:
```env
VITE_API_BASE_URL=https://api.example.com/api
```

## Deploying to Vercel (Configured via `dashboard/vercel.json`)
1. Import repository on Vercel and set **Root Directory** to `dashboard`.
2. Framework preset: **Vite** (`npm run build`, output `dist`).
3. Add environment variable `VITE_API_BASE_URL=https://api.example.com/api`.
4. Deploy. SPA routes rewrite safely to `/index.html`, and response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`) are applied automatically.

## Deploying to Netlify (Configured via `dashboard/netlify.toml`)
1. Connect repository on Netlify with Base directory `dashboard`, build command `npm run build`, publish directory `dist`.
2. Add `VITE_API_BASE_URL` in Site Environment Variables.
3. Deploy with automatic HTTPS certificate provisioning.

## Post-Deploy Check
- Open `https://app.example.com`, verify zero console errors, confirm sign-in reaches `https://api.example.com/api/auth/login`, and confirm Admin-only vs Employee isolation.
