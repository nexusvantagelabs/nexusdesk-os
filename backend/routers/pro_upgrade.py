"""
API Router for Settings -> Go Pro (status & one-time code upgrade).
"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from services.pro_upgrade import get_pro_status, redeem_and_upgrade_to_pro

router = APIRouter(tags=["pro_upgrade"])


class ProUpgradeRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=64)


@router.get("/api/system/pro/status")
def api_pro_status():
    return get_pro_status()


@router.post("/api/system/pro/upgrade")
def api_pro_upgrade(req: ProUpgradeRequest):
    result = redeem_and_upgrade_to_pro(req.code)
    if not result.get("ok"):
        return JSONResponse(status_code=400, content=result)
    return result
