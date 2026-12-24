# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path
from PyInstaller.utils.hooks import collect_all, collect_submodules

block_cipher = None

backend_dir = Path(SPECPATH)
repo_root = backend_dir.parent

datas = []
questions_json = repo_root / "data" / "questions_db.json"
if questions_json.exists():
    datas.append((str(questions_json), "data"))

binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "argon2",
    "_cffi_backend",
    "sqlalchemy.dialects.sqlite",
    "multipart",
    "email_validator",
    "jwt",
    "openpyxl",
]

for pkg in ("app", "argon2", "uvicorn", "fastapi", "starlette", "pydantic", "openpyxl"):
    try:
        pkg_datas, pkg_bins, pkg_hidden = collect_all(pkg)
        datas += pkg_datas
        binaries += pkg_bins
        hiddenimports += pkg_hidden
    except Exception:
        hiddenimports += collect_submodules(pkg)

a = Analysis(
    [str(backend_dir / "desktop_server.py")],
    pathex=[str(backend_dir)],
    binaries=binaries,
    datas=datas,
    hiddenimports=list(dict.fromkeys(hiddenimports)),
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "IPython",
        "pytest",
        "sklearn",
        "scipy",
        "numpy",
        "tensorflow",
        "tensorboard",
        "torch",
        "torchvision",
        "torchaudio",
        "h5py",
        "pandas",
        "cv2",
        "PIL",
        "playwright",
        "sympy",
        "numba",
        "llvmlite",
        "onnxruntime",
        "pyarrow",
        "jax",
        "triton",
        "boto3",
        "botocore",
        "notebook",
        "jupyter",
        "Cython",
        "setuptools",
        "wheel",
        "pip",
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="vcamp-backend",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    name="vcamp-backend",
)
