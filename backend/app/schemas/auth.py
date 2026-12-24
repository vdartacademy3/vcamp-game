from pydantic import BaseModel, EmailStr, Field
from typing import Optional
from ..models.user import EmployeeRole


class RegisterRequest(BaseModel):
    email: EmailStr
    username: str = Field(min_length=2, max_length=100)
    full_name: str = Field(min_length=1, max_length=255)
    password: str = Field(min_length=8, max_length=128)
    employee_code: Optional[str] = Field(default=None, max_length=64)
    department: Optional[str] = "Engineering"
    team: Optional[str] = Field(default=None, max_length=120)
    project: Optional[str] = Field(default=None, max_length=150)
    attendance_status: Optional[str] = Field(default="Active", max_length=40)


class AdminCreateEmployeeRequest(RegisterRequest):
    role: Optional[EmployeeRole] = EmployeeRole.EMPLOYEE


class LoginRequest(BaseModel):
    login: str
    password: str


class PasswordResetRequest(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    employee_id: int
    employee_code: Optional[str] = None
    email: str
    username: str
    full_name: str
    role: EmployeeRole
    department: str
    team: Optional[str] = None
    project: Optional[str] = None
