# VCamp Automated & E2E Validation Report

**Date:** 2026-12-03  
**Verified Release:** `release/VDart-Companion-Setup-x64.exe`  
**SHA-256:** `a1266e83e7fc0e5a452d0dbb24d7fbbbb7065147583c70ed35f301aaad9e862b`

---

## Verification Summary Matrix

| Suite / Check | Scope Covered | Result |
|---|---|---|
| `tests/test_attendance_system.py` | Device auth/spoof rejection, attendance timing, sleep/lock/overnight, OT engine, approvals, self-approval 403, exports, RBAC | **PASS** (Exit 0) |
| `tests/test_employee_dashboard_rbac.py` | Employee dashboard isolation, nickname/avatar persistence, strict RBAC | **PASS** (Exit 0) |
| `tests/test_backend_api.py` | Core FastAPI routes, Argon2id/JWT auth, consent, HR privacy & sentiment APIs | **PASS** (Exit 0) |
| `tests/test_ai_question_engine_full.py` | Categories, AI contextual question generation, non-repetition, fallback responses | **PASS** (Exit 0) |
| `tests/test_hr_dashboard_question_engine.py` | HR employee ID allocation, CSV/XLSX question upload & contextual engine | **PASS** (Exit 0) |
| `tests/test_data_isolation.py` | Live HTTP (`127.0.0.1:8000`) 12-check tenant isolation & audit log security suite | **PASS** (12/12 PASS, Exit 0) |
| `tests/test_sentiment_evaluation.py` | Live HTTP (`127.0.0.1:8000`) 46-sample multilingual benchmark (`89.13%` acc, `91.37%` Macro F1, `ta` 100.0%, `tanglish` 92.9%, `en` 77.8%) | **PASS** (Exit 0) |
| `tests/test_services.js` | Language detection & 9-category sentiment unit tests | **PASS** (Exit 0) |
| `dashboard` Production Build (`npm run build`) | `scripts/node-mem-safe.mjs build` (`tsc --noEmit` + Vite chunks) | **PASS** (Exit 0) |
| `dashboard` Dev Server + Chrome CDP UI E2E | HR Admin login (`admin@vcamp.ai`), all 5 HR lazy tabs, Logout, Employee login (`employee@vcamp.ai`), 3 Employee sections, 0 console errors, 0 HTTP 5xx | **PASS** (Exit 0) |
| `7za t` Archive Integrity Test | All `1324` files / `142` folders inside `VDart-Companion-Setup-x64.exe` | **PASS** (`Everything is Ok`) |
| Silent NSIS Install (`VDart-Companion-Setup-x64.exe /S`) | Installation using default Windows `%TEMP%`, EXE + bundled `vcamp-backend.exe` + Desktop & Start Menu `.lnk` shortcuts + Uninstaller | **PASS** (Exit 0) |
| Installed EXE E2E CDP Pass 1 (`app://vcamp/index.html`) | Auto-started `vcamp-backend.exe` health `200` (`sqlite` WAL), Sheru Bhai default + actions, Athletic Women + wave, Athletic Man + Save, native HW fingerprint (64-hex), idle sec, bounds, maximize/minimize/hide/show, attendance session & offline queue, 0 asset/console errors | **PASS** (Exit 0) |
| Installed EXE E2E CDP Pass 2 (Restart) | Persisted Athletic Man verified after full EXE restart, restored Sheru Bhai, native movement (`[141,46] -> [193,46]`), 0 leaked processes on exit | **PASS** (Exit 0) |
| Silent NSIS Uninstaller | `Uninstall VDart Companion.exe /S` verified `VDart Companion.exe` removed cleanly | **PASS** (Exit 0) |

---

## Remaining Notes / Blockers

- **Code Signing:** `VDart Companion.exe` and `VDart-Companion-Setup-x64.exe` are unsigned (`no code signing certificate configured`); no EV/OV Authenticode certificate exists in this environment, so Authenticode signing is external to CI/release secrets.
- **Git Large Assets:** Both root character directories (`Athletic_man/`, `Athletic_women/`, `sheru_bhai/`, `200.46 MB`) and `desktop/public/characters/` (`200.46 MB`) remain preserved per prompt constraints; neither was deleted to avoid breaking clones or existing character scripts.
