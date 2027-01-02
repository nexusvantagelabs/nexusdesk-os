"""
NexusDesk War Room Next-Step Advisor & Parent-to-Branch Dispatcher Routes (BL-WAR-66)
=====================================================================================
Isolated sub-router mounted under `routers/war_room/__init__.py`.
"""

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from services.war_room.advisor_dispatch import (
    build_dispatch_plan,
    build_room_advice,
    execute_dispatch_batch,
    get_room_dispatches,
)

router = APIRouter(tags=["war_room_dispatch"])


class DispatchDraftRequest(BaseModel):
    instruction: Optional[str] = ""


class DispatchLaunchRequest(BaseModel):
    instruction: Optional[str] = ""
    items: List[Dict[str, Any]] = []


@router.get("/api/war-room/rooms/{room_id}/advise")
def get_war_room_advice(room_id: str):
    """Returns instant, live-state next-step advice for a War Room or Branch."""
    try:
        return build_room_advice(room_id)
    except ValueError as ve:
        raise HTTPException(status_code=404, detail=str(ve))


@router.post("/api/war-room/rooms/{room_id}/dispatch/draft")
def draft_war_room_dispatch(room_id: str, req: DispatchDraftRequest):
    """Drafts an editable Parent-to-Branch dispatch plan across open child branches."""
    try:
        return build_dispatch_plan(room_id, req.instruction or "")
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.post("/api/war-room/rooms/{room_id}/dispatch/launch")
async def launch_war_room_dispatch(room_id: str, req: DispatchLaunchRequest):
    """Launches selected child branches concurrently with isolated locks & sandboxes."""
    try:
        run = await execute_dispatch_batch(room_id, req.items, req.instruction or "")
        return {"status": "launched", "dispatch": run}
    except ValueError as ve:
        raise HTTPException(status_code=400, detail=str(ve))


@router.get("/api/war-room/rooms/{room_id}/dispatches")
def list_war_room_dispatches(room_id: str, limit: int = 5):
    """Lists recent Parent-to-Branch dispatch rollup records for a parent room."""
    return {"room_id": room_id, "dispatches": get_room_dispatches(room_id, limit=limit)}
