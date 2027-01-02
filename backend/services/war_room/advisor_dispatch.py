"""
NexusDesk War Room Next-Step Advisor & Parent-to-Branch Dispatcher (BL-WAR-66)
=============================================================================
1. Parses optional `<suggest_next>{...}</suggest_next>` recommendation tags emitted by agents.
2. Computes instant, zero-token live room advice (`build_room_advice`) grounded in real
   branch topology, deliverables, panelist roster, and recent transcript state.
3. Builds editable Parent-to-Branch Dispatch plans (`build_dispatch_plan`) and launches
   selected child branches concurrently (`execute_dispatch_batch`) using each branch's
   own isolated lock, transcript, and sandbox, posting a live rollup back to the parent.
"""

import asyncio
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from core.config import DATA_DIR, broadcast_event
from services.war_room.execution import (
    append_war_room_message,
    get_room_sandbox_path,
    read_war_room_history,
)
from services.war_room.goal_runner import start_goal_loop
from services.war_room.participants import get_all_rooms

DISPATCH_STATE_FILE = DATA_DIR / "war_room_dispatches.json"
ACTIVE_DISPATCH_TASKS: Dict[str, asyncio.Task] = {}


def _load_dispatch_state() -> Dict[str, List[Dict[str, Any]]]:
    if DISPATCH_STATE_FILE.exists():
        try:
            with open(DISPATCH_STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            pass
    return {}


def _save_dispatch_state(state: Dict[str, List[Dict[str, Any]]]) -> None:
    try:
        DISPATCH_STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = DISPATCH_STATE_FILE.with_suffix(".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2, ensure_ascii=False)
        tmp.replace(DISPATCH_STATE_FILE)
    except Exception as e:
        print(f"[WAR_ROOM_DISPATCH] Failed to save dispatch state: {e}")


def get_room_dispatches(parent_room_id: str, limit: int = 5) -> List[Dict[str, Any]]:
    rid = (parent_room_id or "general").strip()
    runs = _load_dispatch_state().get(rid, [])
    return runs[-limit:] if limit > 0 else runs


def _count_deliverables(room_id: str) -> int:
    try:
        d = get_room_sandbox_path(room_id) / "deliverables"
        if not d.exists():
            return 0
        return sum(1 for p in d.rglob("*") if p.is_file() and not p.name.startswith("."))
    except Exception:
        return 0


def _pick_default_lead(participants: List[str], preferred: Optional[str] = None) -> str:
    clean = [str(p).strip() for p in (participants or []) if str(p).strip()]
    if not clean:
        return "Claude"
    if preferred:
        p_low = preferred.strip().lower()
        match = next((p for p in clean if p.lower() == p_low), None)
        if match:
            return match
    for cand in ("claude", "agy", "solaris", "codex", "opencode"):
        match = next((p for p in clean if p.lower() == cand), None)
        if match:
            return match
    return clean[0]


def extract_next_suggestions_from_reply(
    reply: str,
    room_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Parses `<suggest_next>{...}</suggest_next>` JSON tags emitted by an agent
    offering a concise, 1-click next-step recommendation (up to 4 per reply).
    When `room_id` is supplied, validates action feasibility against live room
    topology (e.g. downgrades `dispatch` -> `apply_mode` if there are no open
    unmerged child branches, and synthesizes an actionable `prompt` if omitted).
    """
    if not reply:
        return []

    has_open_branches: Optional[bool] = None
    is_branch_room: Optional[bool] = None
    if room_id:
        try:
            pid = (room_id or "general").strip()
            rooms = get_all_rooms() or []
            rec = next((r for r in rooms if r.get("id") == pid), None)
            is_branch_room = bool(rec and rec.get("parent_room_id"))
            has_open_branches = any(
                r.get("parent_room_id") == pid
                and not r.get("archived")
                and (r.get("branch_status") or "open") != "merged"
                for r in rooms
            )
        except Exception:
            has_open_branches = None
            is_branch_room = None

    cleaned = re.sub(r"`<suggest_next>`", "", reply, flags=re.IGNORECASE)
    matches = re.finditer(
        r"<suggest_next>((?:(?!</?suggest_next>).)*?)</suggest_next>",
        cleaned,
        re.DOTALL | re.IGNORECASE,
    )
    items: List[Dict[str, Any]] = []
    for m in matches:
        raw_json = m.group(1).strip()
        raw_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_json, flags=re.IGNORECASE).strip()
        if not raw_json:
            continue
        try:
            data = json.loads(raw_json)
        except Exception:
            continue
        if not isinstance(data, dict):
            continue
        action = str(data.get("action") or "apply_mode").strip().lower()
        if action not in ("apply_mode", "dispatch", "goal", "branch", "merge"):
            action = "apply_mode"
        mode = str(data.get("mode") or "sequential").strip().lower()
        if mode not in ("sequential", "parallel", "orchestrate_parallel", "goal"):
            mode = "sequential"
        label = str(data.get("label") or data.get("title") or "").strip()[:80]
        reason = str(data.get("reason") or data.get("why") or "").strip()[:260]
        lead = str(data.get("lead") or data.get("lead_agent") or "").strip()[:40]
        prompt = str(data.get("prompt") or "").strip()[:500]
        try:
            turns = max(1, min(int(data.get("turns") or 1), 20))
        except Exception:
            turns = 1
        if not label and not reason and not prompt:
            continue

        # Self-healing guardrails: never emit a dead-end Dispatch or Merge card
        if action == "dispatch" and (has_open_branches is False or is_branch_room is True):
            action = "goal" if mode == "goal" else "apply_mode"
        elif action == "merge" and is_branch_room is False:
            action = "apply_mode"

        # Ensure apply_mode / goal cards always have a ready-to-use prompt
        if action in ("apply_mode", "goal") and not prompt and label:
            prompt = f"@{lead} {label}" if lead else label

        items.append({
            "action": action,
            "mode": mode,
            "lead": lead,
            "turns": turns,
            "label": label or f"{mode.upper()}{(' · @' + lead) if lead else ''}",
            "reason": reason,
            "prompt": prompt,
            "branch_id": str(data.get("branch_id") or "").strip()[:48],
        })
        if len(items) >= 4:
            break
    return items


def build_dispatch_plan(parent_room_id: str, instruction: str = "") -> Dict[str, Any]:
    """
    Constructs an editable dispatch plan covering every open, non-archived child branch
    under `parent_room_id`.
    """
    pid = (parent_room_id or "general").strip()
    rooms = get_all_rooms() or []
    parent_rec = next((r for r in rooms if r.get("id") == pid), None)
    if not parent_rec:
        raise ValueError(f"War Room '{pid}' not found")
    if parent_rec.get("parent_room_id"):
        raise ValueError("Dispatch is only available from a top-level parent War Room.")

    children = [
        r for r in rooms
        if r.get("parent_room_id") == pid
        and not r.get("archived")
        and (r.get("branch_status") or "open") != "merged"
    ]
    clean_instr = (instruction or "").strip()

    plan_items: List[Dict[str, Any]] = []
    for c in children:
        cid = c.get("id", "")
        cname = c.get("name", cid)
        ctopic = (c.get("topic") or cname).strip()
        cparts = [str(p).strip() for p in (c.get("participants") or parent_rec.get("participants") or []) if str(p).strip()]
        lead = _pick_default_lead(cparts)
        msgs = read_war_room_history(cid, limit=4)
        non_sys = [m for m in msgs if m.get("sender_type") not in ("system", "notice")]
        deliv_count = _count_deliverables(cid)

        # Smart per-branch default mode
        if len(cparts) >= 2 and any("solaris" in p.lower() for p in cparts) and lead.lower() != "solaris":
            mode = "sequential"
            turns = 2
            prompt_tail = f"@{lead} Execute the scope for **{cname}**: {ctopic}."
            if any("solaris" in p.lower() for p in cparts):
                prompt_tail += " Then ask @Solaris to proofread/audit only."
        elif len(cparts) >= 2:
            mode = "goal"
            turns = 8
            prompt_tail = f"Execute the milestone scope for **{cname}**: {ctopic}."
        else:
            mode = "goal"
            turns = 8
            prompt_tail = f"Complete the focused scope for **{cname}**: {ctopic}."

        if clean_instr:
            prompt = f"{clean_instr}\n\nBranch scope ({cname}): {ctopic}"
        else:
            prompt = prompt_tail

        plan_items.append({
            "branch_id": cid,
            "name": cname,
            "topic": ctopic,
            "panelists": cparts,
            "mode": mode,  # goal | sequential | parallel | orchestrate_parallel
            "lead_agent": lead,
            "turns": turns,
            "prompt": prompt,
            "selected": len(non_sys) == 0,  # pre-select idle branches by default
            "is_idle": len(non_sys) == 0,
            "deliverables_count": deliv_count,
        })

    # If all branches already have activity, select all by default so the operator can proceed in 1 click
    if plan_items and not any(it["selected"] for it in plan_items):
        for it in plan_items:
            it["selected"] = True

    return {
        "parent_room_id": pid,
        "parent_name": parent_rec.get("name", pid),
        "instruction": clean_instr,
        "branches": plan_items,
    }


def build_room_advice(room_id: str) -> Dict[str, Any]:
    """
    Instant zero-token Next-Step Advisor grounded in live room topology,
    branch activity, deliverables, and panelist roster.
    """
    rid = (room_id or "general").strip()
    rooms = get_all_rooms() or []
    room_rec = next((r for r in rooms if r.get("id") == rid), None)
    if not room_rec:
        raise ValueError(f"War Room '{rid}' not found")

    is_child = bool(room_rec.get("parent_room_id"))
    participants = [str(p).strip() for p in (room_rec.get("participants") or []) if str(p).strip()]
    lead = _pick_default_lead(participants)
    deliv_count = _count_deliverables(rid)

    if is_child:
        parent_id = room_rec.get("parent_room_id")
        parent_rec = next((r for r in rooms if r.get("id") == parent_id), None)
        parent_name = (parent_rec or {}).get("name", parent_id)
        if deliv_count > 0 and (room_rec.get("branch_status") or "open") != "merged":
            return {
                "room_id": rid,
                "headline": f"Ready to review & merge {deliv_count} deliverable(s) back to {parent_name}",
                "reason": "This isolated branch already has outputs in deliverables/. Merge when QA passes so the parent room gets the summary.",
                "primary": {
                    "action": "merge",
                    "label": f"Merge → {parent_name}",
                    "mode": "sequential",
                    "lead": lead,
                    "turns": 1,
                },
                "alternatives": [
                    {
                        "action": "apply_mode",
                        "label": f"Review ({lead})",
                        "mode": "sequential",
                        "lead": lead,
                        "turns": 1,
                        "prompt": f"@{lead} Audit deliverables/ in this branch and confirm readiness to merge into {parent_name}.",
                    }
                ],
                "branch_count": 0,
            }
        return {
            "room_id": rid,
            "headline": f"Run this branch with {'/goal @' + lead if len(participants) <= 2 else 'Lead · 2 Waves'}",
            "reason": f"Isolated sub-room with {len(participants)} panelist(s) ({', '.join(participants) or 'default'}). Work stays contained in this branch's sandbox.",
            "primary": {
                "action": "goal",
                "label": f"/goal @{lead}",
                "mode": "goal",
                "lead": lead,
                "turns": 8,
                "prompt": room_rec.get("topic") or room_rec.get("name") or "",
            },
            "alternatives": [
                {
                    "action": "apply_mode",
                    "label": f"Turns ({min(2, max(1, len(participants)))})",
                    "mode": "sequential",
                    "lead": lead,
                    "turns": min(2, max(1, len(participants))),
                }
            ],
            "branch_count": 0,
        }

    # Top-level War Room
    open_children = [
        r for r in rooms
        if r.get("parent_room_id") == rid
        and not r.get("archived")
        and (r.get("branch_status") or "open") != "merged"
    ]
    if open_children:
        idle_children = []
        ready_children = []
        for c in open_children:
            cmsgs = read_war_room_history(c["id"], limit=4)
            non_sys = [m for m in cmsgs if m.get("sender_type") not in ("system", "notice")]
            cdeliv = _count_deliverables(c["id"])
            if len(non_sys) == 0:
                idle_children.append(c)
            elif cdeliv > 0:
                ready_children.append((c, cdeliv))

        if idle_children:
            names = ", ".join(c.get("name", c["id"]) for c in idle_children[:4])
            return {
                "room_id": rid,
                "headline": f"Dispatch work across {len(idle_children)} idle branch(es) in parallel",
                "reason": f"Branches ({names}) are open and idle. Dispatching runs each in its own sandbox instead of crowding {room_rec.get('name', rid)} or waking backup agents.",
                "primary": {
                    "action": "dispatch",
                    "label": f"Dispatch to {len(open_children)} Branches",
                    "mode": "goal",
                    "lead": lead,
                    "turns": 8,
                },
                "alternatives": [
                    {
                        "action": "apply_mode",
                        "label": "Stay here · Lead (2 Waves)",
                        "mode": "orchestrate_parallel",
                        "lead": lead,
                        "turns": 2,
                    }
                ],
                "branch_count": len(open_children),
                "idle_branch_count": len(idle_children),
            }

        if ready_children:
            total_d = sum(cnt for _, cnt in ready_children)
            names = ", ".join(c.get("name", c["id"]) for c, _ in ready_children[:3])
            return {
                "room_id": rid,
                "headline": f"{len(ready_children)} branch(es) have {total_d} deliverable(s) ready",
                "reason": f"Check and merge outputs from {names} back into {room_rec.get('name', rid)} before starting the next milestone.",
                "primary": {
                    "action": "dispatch",
                    "label": "View / Follow-up Branches",
                    "mode": "sequential",
                    "lead": lead,
                    "turns": 1,
                },
                "alternatives": [
                    {
                        "action": "apply_mode",
                        "label": f"Coordinate · @{lead}",
                        "mode": "sequential",
                        "lead": lead,
                        "turns": 1,
                    }
                ],
                "branch_count": len(open_children),
                "ready_branch_count": len(ready_children),
            }

    # No open child branches
    if len(participants) >= 3:
        return {
            "room_id": rid,
            "headline": f"Use Lead · 2 Waves (with @{lead} orchestrating)",
            "reason": f"{len(participants)} panelists are in this room ({', '.join(participants)}). Lead mode lets one agent plan & delegate in parallel instead of everyone talking over each other.",
            "primary": {
                "action": "apply_mode",
                "label": "Apply Lead · 2 Waves",
                "mode": "orchestrate_parallel",
                "lead": lead,
                "turns": 2,
            },
            "alternatives": [
                {
                    "action": "apply_mode",
                    "label": "Swarm (1 Wave)",
                    "mode": "parallel",
                    "lead": lead,
                    "turns": 1,
                },
                {
                    "action": "branch",
                    "label": "Fork a Branch",
                    "mode": "sequential",
                    "lead": lead,
                    "turns": 1,
                },
            ],
            "branch_count": 0,
        }

    return {
        "room_id": rid,
        "headline": f"Use Turns (2 Turns) or /goal @{lead}",
        "reason": f"Focused room with {len(participants)} panelist(s). Sequential turns keep context tight with low token burn.",
        "primary": {
            "action": "apply_mode",
            "label": "Apply Turns (2)",
            "mode": "sequential",
            "lead": lead,
            "turns": 2,
        },
        "alternatives": [
            {
                "action": "goal",
                "label": f"/goal @{lead}",
                "mode": "goal",
                "lead": lead,
                "turns": 8,
            }
        ],
        "branch_count": 0,
    }


async def _run_single_branch_dispatch(
    parent_room_id: str,
    dispatch_id: str,
    item: Dict[str, Any],
) -> None:
    """Runs one branch task in complete isolation and updates the parent rollup."""
    bid = item["branch_id"]
    bname = item.get("name") or bid
    mode = (item.get("mode") or "sequential").strip().lower()
    lead = (item.get("lead_agent") or "").strip() or None
    prompt = (item.get("prompt") or "").strip()
    turns = max(1, min(int(item.get("turns") or 1), 20))

    async def _update_item(status: str, detail: str = "") -> None:
        state = _load_dispatch_state()
        runs = state.get(parent_room_id, [])
        run = next((r for r in runs if r.get("dispatch_id") == dispatch_id), None)
        if not run:
            return
        for it in run.get("items", []):
            if it.get("branch_id") == bid:
                it["status"] = status
                it["detail"] = detail[:200]
                it["updated_at"] = time.time()
                it["deliverables_count"] = _count_deliverables(bid)
                break
        # Mark whole batch done when no item is queued/running
        if all(it.get("status") in ("completed", "error") for it in run.get("items", [])):
            run["status"] = "completed"
        else:
            run["status"] = "running"
        _save_dispatch_state(state)
        await broadcast_event("war_room_dispatch_updated", {"room_id": parent_room_id, "dispatch": run})

    await _update_item("running", f"{mode} started")
    try:
        if mode == "goal":
            await start_goal_loop(
                room_id=bid,
                objective=prompt,
                milestones=None,
                verify_cmd="",
                max_turns=turns,
                lead_agent=lead,
            )
            await _update_item("completed", f"Goal loop live (cap {turns} turns)")
            notice_txt = f"🚀 **Dispatched `/goal`** → **{bname}** (`{bid}`) — lead: @{lead or 'auto'}, cap {turns} turns."
        else:
            from routers.war_room.chat_turn import _war_room_chat_impl
            from schemas.models import WarRoomChatRequest

            exec_mode = mode if mode in ("sequential", "parallel", "orchestrate_parallel") else "sequential"
            msg = prompt
            if exec_mode == "sequential" and lead and not msg.lstrip().startswith("@"):
                msg = f"@{lead} {msg}"
            req = WarRoomChatRequest(
                message=msg,
                room_id=bid,
                execution_mode=exec_mode,
                lead_agent=lead,
                max_turns=turns,
                preflight_mode="instant",
                skip_user_echo=False,
            )
            await _war_room_chat_impl(req, None)
            dcnt = _count_deliverables(bid)
            await _update_item("completed", f"Finished ({dcnt} deliverable{'s' if dcnt != 1 else ''})")
            notice_txt = f"✅ **Branch Finished**: **{bname}** (`{bid}`) — {dcnt} deliverable(s) in sandbox."

        try:
            notice = append_war_room_message(
                sender="System",
                sender_type="system",
                text=notice_txt,
                room_id=parent_room_id,
            )
            await broadcast_event("war_room_message", notice)
        except Exception:
            pass
    except Exception as e:
        err_msg = str(e)[:180]
        await _update_item("error", err_msg)
        try:
            notice = append_war_room_message(
                sender="System",
                sender_type="system",
                text=f"⚠️ **Branch Dispatch Failed**: **{bname}** (`{bid}`) — {err_msg}",
                room_id=parent_room_id,
            )
            await broadcast_event("war_room_message", notice)
        except Exception:
            pass
    finally:
        ACTIVE_DISPATCH_TASKS.pop(f"{dispatch_id}:{bid}", None)


async def execute_dispatch_batch(
    parent_room_id: str,
    items: List[Dict[str, Any]],
    instruction: str = "",
) -> Dict[str, Any]:
    """
    Persists a new dispatch batch and fires one isolated async task per selected branch.
    """
    pid = (parent_room_id or "general").strip()
    rooms = get_all_rooms() or []
    valid_children = {r["id"]: r for r in rooms if r.get("parent_room_id") == pid}

    selected_items: List[Dict[str, Any]] = []
    for raw in (items or []):
        bid = str(raw.get("branch_id") or "").strip()
        if not bid or bid not in valid_children:
            continue
        if raw.get("selected") is False:
            continue
        prompt = str(raw.get("prompt") or "").strip()
        if not prompt:
            continue
        c = valid_children[bid]
        selected_items.append({
            "branch_id": bid,
            "name": c.get("name", bid),
            "mode": str(raw.get("mode") or "sequential").strip().lower(),
            "lead_agent": str(raw.get("lead_agent") or "").strip() or None,
            "turns": max(1, min(int(raw.get("turns") or 1), 20)),
            "prompt": prompt,
            "status": "queued",
            "detail": "Queued",
            "updated_at": time.time(),
            "deliverables_count": _count_deliverables(bid),
        })

    if not selected_items:
        raise ValueError("No valid child branches selected for dispatch.")

    dispatch_id = f"disp_{uuid.uuid4().hex[:8]}"
    run_record = {
        "dispatch_id": dispatch_id,
        "parent_room_id": pid,
        "instruction": (instruction or "").strip(),
        "created_at": time.time(),
        "status": "running",
        "items": selected_items,
    }

    state = _load_dispatch_state()
    runs = state.get(pid, [])
    runs.append(run_record)
    state[pid] = runs[-15:]
    _save_dispatch_state(state)

    names_str = ", ".join(f"**{it['name']}** ({it['mode']})" for it in selected_items)
    try:
        launch_notice = append_war_room_message(
            sender="System",
            sender_type="system",
            text=f"⚡ **Parent-to-Branch Dispatch Started** (`{dispatch_id}`): {names_str}.",
            room_id=pid,
        )
        await broadcast_event("war_room_message", launch_notice)
    except Exception:
        pass

    await broadcast_event("war_room_dispatch_updated", {"room_id": pid, "dispatch": run_record})

    for it in selected_items:
        task_key = f"{dispatch_id}:{it['branch_id']}"
        ACTIVE_DISPATCH_TASKS[task_key] = asyncio.create_task(
            _run_single_branch_dispatch(pid, dispatch_id, it)
        )

    return run_record
