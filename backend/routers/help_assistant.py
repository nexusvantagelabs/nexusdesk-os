"""
Help & Playbook + Dedicated Help Chat Assistant API (`NexusDesk Guide`).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from core.config import BASE_DIR, get_edition_capabilities
from services.help_assistant import (
    ask_help_assistant,
    get_help_config,
    get_sanitized_runtime_snapshot,
    get_selectable_help_agents,
    load_help_kb,
    save_help_config,
)

router = APIRouter(tags=["help_assistant"])

# Registry of standalone interactive HTML playbooks served inside Help & Playbook -> Playbooks tab.
PLAYBOOKS_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "warroom",
        "title": "War Room Playbook",
        "subtitle": "Visual flow, all 11 slash commands, branches, dispatch, Parallel Rounds & prompt examples",
        "icon": "🏛️",
        "file": "docs/warroom-guide.html",
        "status": "live",
        "pro_only": False,
    },
    {
        "id": "ai-teammates",
        "title": "Meet AI Teammates",
        "subtitle": "Visual overview & live showcases: Front-Office ↔ Back-Office War Room flow, emoji reactions, 5D guardrails & customization",
        "icon": "🧑‍💼",
        "file": "docs/ai-teammates-guide.html",
        "status": "live",
        "pro_only": True,
    },
    {
        "id": "ai-teammates-playbook",
        "title": "AI Teammates Playbook",
        "subtitle": "Hands-on operator manual: Day-1 onboarding, WhatsApp commands, group trigger modes, .xlsx sync, emoji reactions & War Room recipes",
        "icon": "📘",
        "file": "docs/ai-teammates-playbook.html",
        "status": "live",
        "pro_only": True,
    },
]


@router.get("/api/help/playbooks")
def api_list_help_playbooks():
    ed = (get_edition_capabilities() or {}).get("edition", "oss")
    items = []
    for pb in PLAYBOOKS_CATALOG:
        fpath = BASE_DIR / pb["file"]
        if fpath.is_file():
            items.append({
                "id": pb["id"],
                "title": pb["title"],
                "subtitle": pb["subtitle"],
                "icon": pb["icon"],
                "url": f"/api/help/playbooks/{pb['id']}",
                "status": pb["status"],
                "pro_only": bool(pb.get("pro_only", False)),
            })
    return {"edition": ed, "playbooks": items}


@router.get("/assets/teammates/{filename}")
def api_get_teammate_portrait(filename: str):
    """Serve git-tracked Playbook teammate portraits directly from docs/assets/teammates/."""
    safe_name = Path(filename).name
    if not safe_name.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
        raise HTTPException(status_code=404, detail="Portrait not found")
    portraits_dir = (BASE_DIR / "docs" / "assets" / "teammates").resolve()
    fpath = (portraits_dir / safe_name).resolve()
    if not fpath.is_file() or portraits_dir not in fpath.parents:
        raise HTTPException(status_code=404, detail="Portrait not found")
    return FileResponse(fpath)


@router.get("/assets/playbook/{filename}")
def api_get_playbook_asset(filename: str):
    """Serve git-tracked AI Teammates Playbook UI screencaps from docs/assets/playbook/."""
    safe_name = Path(filename).name
    if not safe_name.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
        raise HTTPException(status_code=404, detail="Playbook asset not found")
    assets_dir = (BASE_DIR / "docs" / "assets" / "playbook").resolve()
    fpath = (assets_dir / safe_name).resolve()
    if not fpath.is_file() or assets_dir not in fpath.parents:
        raise HTTPException(status_code=404, detail="Playbook asset not found")
    return FileResponse(fpath)


@router.get("/api/help/playbooks/{playbook_id}")
def api_get_help_playbook(playbook_id: str):
    pb = next((p for p in PLAYBOOKS_CATALOG if p["id"] == playbook_id), None)
    if not pb:
        raise HTTPException(status_code=404, detail="Playbook not found")
    fpath = (BASE_DIR / pb["file"]).resolve()
    if not fpath.is_file() or not str(fpath).startswith(str(BASE_DIR.resolve())):
        raise HTTPException(status_code=404, detail="Playbook file missing")
    return FileResponse(fpath, media_type="text/html; charset=utf-8")


class HelpConfigRequest(BaseModel):
    agent_id: Optional[str] = ""
    agent_name: Optional[str] = ""
    include_diagnostics: Optional[bool] = None


class HelpChatRequest(BaseModel):
    message: str
    history: Optional[List[Dict[str, Any]]] = None
    agent_id: Optional[str] = None
    include_diagnostics: bool = True


@router.get("/api/help/kb")
def api_get_help_kb():
    return load_help_kb()


@router.get("/api/help/agents")
def api_get_help_agents():
    agents = get_selectable_help_agents()
    cfg = get_help_config()
    return {
        "agents": agents,
        "selected": cfg,
        "snapshot": get_sanitized_runtime_snapshot(),
    }


@router.post("/api/help/config")
def api_save_help_config(req: HelpConfigRequest):
    cfg = save_help_config(
        agent_id=req.agent_id or "",
        agent_name=req.agent_name or "",
        include_diagnostics=req.include_diagnostics,
    )
    return {"status": "ok", "selected": cfg}


class HelpExportTableRequest(BaseModel):
    headers: List[str]
    rows: List[List[str]]
    filename: Optional[str] = "nexusdesk_guide_table"


@router.post("/api/help/export-xlsx")
def api_help_export_xlsx(req: HelpExportTableRequest):
    """Export a rendered Help Guide Markdown table to a real .xlsx workbook."""
    import io
    import re
    from fastapi.responses import StreamingResponse
    try:
        import openpyxl
        from openpyxl.styles import Font, PatternFill
    except ImportError:
        raise HTTPException(status_code=501, detail="openpyxl is not installed on this host. Use CSV export instead.")

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "NexusDesk Guide"

    header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
    header_font = Font(bold=True, color="34D399")
    if req.headers:
        ws.append([str(h) for h in req.headers])
        for col_idx in range(1, len(req.headers) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
    for r in req.rows:
        ws.append([str(c) for c in r])

    for col in ws.columns:
        max_len = max((len(str(c.value or "")) for c in col), default=10)
        ws.column_dimensions[col[0].column_letter].width = min(max(max_len + 3, 12), 55)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    safe_name = re.sub(r"[^a-zA-Z0-9_\-]", "_", (req.filename or "nexusdesk_guide_table"))[:48] or "nexusdesk_guide_table"
    return StreamingResponse(
        buf,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}.xlsx"'},
    )


@router.post("/api/help/chat")
async def api_help_chat(req: HelpChatRequest):
    try:
        return await ask_help_assistant(
            question=req.message,
            history=req.history,
            agent_ref=req.agent_id,
            include_diagnostics=req.include_diagnostics,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
