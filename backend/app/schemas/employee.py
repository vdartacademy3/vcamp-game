from pydantic import BaseModel, EmailStr, Field
from typing import Optional
from datetime import datetime
from ..models.user import EmployeeRole

class EmployeeResponse(BaseModel):
    id: int
    email: EmailStr
    username: str
    full_name: str
    role: EmployeeRole
    employee_code: Optional[str] = None
    department: str
    team: Optional[str] = None
    project: Optional[str] = None
    attendance_status: Optional[str] = None
    last_activity: Optional[datetime] = None
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True

class EmployeeUpdate(BaseModel):
    full_name: Optional[str] = None
    employee_code: Optional[str] = None
    department: Optional[str] = None
    team: Optional[str] = None
    project: Optional[str] = None
    attendance_status: Optional[str] = None
    role: Optional[EmployeeRole] = None
    is_active: Optional[bool] = None


class AdminResetPasswordRequest(BaseModel):
    new_password: str = Field(min_length=8, max_length=128)
