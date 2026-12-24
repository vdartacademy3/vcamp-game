import uuid
from pathlib import Path
from sqlalchemy.orm import Session
from fastapi import UploadFile, HTTPException, status
from ..models.user import Employee
from ..models.companion import CompanionProfile, CompanionModelAsset
from ..config import settings

class CompanionService:
    @staticmethod
    def get_or_create_profile(db: Session, employee: Employee) -> CompanionProfile:
        """Retrieves or creates the personal companion profile for an employee."""
        profile = db.query(CompanionProfile).filter(CompanionProfile.employee_id == employee.id).first()
        if not profile:
            profile = CompanionProfile(
                employee_id=employee.id,
                companion_name="VCamp",
                personality_tone="supportive",
                active_language="auto",
                selected_voice="Microsoft Heera - English (India)",
                speech_rate=1.0,
                speech_pitch=1.0,
                auto_speak=True,
                robot_size="medium",
                selected_character_id="sheru_bhai",
            )
            db.add(profile)
            db.commit()
            db.refresh(profile)
        return profile

    @staticmethod
    def upload_3d_model(db: Session, employee: Employee, file: UploadFile) -> CompanionModelAsset:
        """Saves and associates a validated GLB/GLTF 3D model with the employee."""
        safe_name = Path(file.filename or "custom_model.glb").name
        ext = safe_name.rsplit(".", 1)[-1].lower() if "." in safe_name else ""
        if ext not in ["glb", "gltf"]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only .glb and .gltf 3D model formats are supported"
            )

        raw_head = file.file.read(16)
        file.file.seek(0)
        if ext == "glb" and not raw_head.startswith(b"glTF"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid GLB file signature"
            )

        # Employee isolated directory with traversal & streaming size protection
        emp_upload_dir = (settings.UPLOAD_DIR / f"emp_{employee.id}").resolve()
        emp_upload_dir.mkdir(parents=True, exist_ok=True)
        unique_name = f"{uuid.uuid4().hex[:8]}_{safe_name}"
        target_path = (emp_upload_dir / unique_name).resolve()
        if not target_path.is_relative_to(emp_upload_dir):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid upload filename path",
            )

        file_size = 0
        chunk_size = 1024 * 1024  # 1MB
        with open(target_path, "wb") as buffer:
            while True:
                chunk = file.file.read(chunk_size)
                if not chunk:
                    break
                file_size += len(chunk)
                if file_size > settings.MAX_UPLOAD_SIZE_BYTES:
                    buffer.close()
                    target_path.unlink(missing_ok=True)
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"File exceeds maximum allowed size of {settings.MAX_UPLOAD_SIZE_BYTES // (1024*1024)}MB",
                    )
                buffer.write(chunk)

        # Deactivate any previous active model for this employee
        db.query(CompanionModelAsset).filter(
            CompanionModelAsset.employee_id == employee.id
        ).update({"is_active": False})

        # Store clean URL/object-storage reference in DB rather than raw host filesystem paths
        public_prefix = (settings.OBJECT_STORAGE_PUBLIC_BASE_URL or "").strip().rstrip("/")
        stored_uri = (
            f"{public_prefix}/companion_models/emp_{employee.id}/{unique_name}"
            if public_prefix
            else f"/uploads/companion_models/emp_{employee.id}/{unique_name}"
        )
        model_asset = CompanionModelAsset(
            employee_id=employee.id,
            model_name=safe_name,
            file_path=stored_uri,
            file_size_bytes=file_size,
            model_format=ext,
            is_active=True
        )
        db.add(model_asset)
        db.commit()
        db.refresh(model_asset)
        return model_asset

companion_service = CompanionService()
