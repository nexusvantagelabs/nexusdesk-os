"""
NexusDesk War Room Autonomous Goal Runner & Plan Approval Gate (BL-WAR-62 Phase 3)
==================================================================================
Provides:
  1. Per-room persistent Mission State (`goal` + `plan`) stored in
     `backend/data/war_room_goals_{safe_rid}.json` (strictly additive & isolated).
  2. `/plan` Review Gate: drafts a structured 3-6 milestone plan BEFORE any
     shell/write tools execute; operator can edit steps inline and approve.
  3. `/goal` Autonomous Mission Loop: runs bounded sequential War Room turns
     until milestones + optional shell `verify_cmd` pass, enforcing:
       - Hard turn budget cap (`default max_turns = 10`, max `25`)
       - 2-strike consecutive-failure auto-pause + Operator Inquiry escalation
       - Instant live Pause / Resume / Stop via WebSocket (`war_room_goal_updated`)
"""

import asyncio
import json
import re
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from core.config import DATA_DIR, broadcast_event
from services.war_room.execution import append_war_room_message, read_war_room_history
from services.war_room.inquiries import get_room_inquiries, set_room_inquiry
from services.war_room.participants import get_all_conference_participants, get_all_rooms
from services.war_room.tasks import get_room_sandbox_path

ACTIVE_GOAL_TASKS: Dict[str, asyncio.Task] = {}
DEFAULT_GOAL_MAX_TURNS = 10
HARD_MAX_GOAL_TURNS = 25
DEFAULT_MAX_CONSECUTIVE_FAILURES = 2
VALID_AUTONOMY_MODES = ("copilot", "milestone_gates", "full_auto")
DEFAULT_AUTONOMY_MODE = "milestone_gates"
VALID_EXECUTION_STYLES = ("sequential", "parallel_rounds")
DEFAULT_EXECUTION_STYLE = "sequential"


def _normalize_autonomy_mode(mode: Optional[str]) -> str:
    m = str(mode or DEFAULT_AUTONOMY_MODE).strip().lower()
    return m if m in VALID_AUTONOMY_MODES else DEFAULT_AUTONOMY_MODE


def _normalize_execution_style(style: Optional[str]) -> str:
    s = str(style or DEFAULT_EXECUTION_STYLE).strip().lower()
    return s if s in VALID_EXECUTION_STYLES else DEFAULT_EXECUTION_STYLE


def _build_parallel_round_milestones(
    max_rounds: int,
    round_agents: List[str],
    stop_cmd: str = "",
) -> List[Dict[str, Any]]:
    n_agents = max(1, len(round_agents))
    owner_lbl = f"All ({n_agents})"
    dod_txt = f"Stop hook passes (`{stop_cmd[:70]}`) or all {n_agents} agents complete round" if stop_cmd else f"All {n_agents} agents complete round"
    return [
        {
            "id": f"r{i}",
            "title": f"Round {i} — Parallel wave ({', '.join(round_agents[:4])}{(' +' + str(n_agents - 4)) if n_agents > 4 else ''})",
            "owner": owner_lbl,
            "dod": dod_txt,
            "branch_id": "",
            "status": "pending",
        }
        for i in range(1, max_rounds + 1)
    ]


def _safe_room_id(room_id: str = "general") -> str:
    return re.sub(r"[^a-zA-Z0-9_\-]", "_", (room_id or "general").strip()) or "general"


def get_room_mission_file(room_id: str = "general") -> Path:
    return DATA_DIR / f"war_room_goals_{_safe_room_id(room_id)}.json"


def _default_goal_state(room_id: str) -> Dict[str, Any]:
    return {
        "room_id": (room_id or "general").strip(),
        "status": "idle",  # idle | running | paused | completed | stopped | failed
        "objective": "",
        "lead_agent": "",
        "autonomy_mode": DEFAULT_AUTONOMY_MODE,  # copilot | milestone_gates | full_auto
        "execution_style": DEFAULT_EXECUTION_STYLE,  # sequential | parallel_rounds
        "state_cmd": "",
        "stop_cmd": "",
        "round_participants": [],
        "last_state_snapshot": "",
        "milestones": [],
        "verify_cmd": "",
        "max_turns": DEFAULT_GOAL_MAX_TURNS,
        "turns_used": 0,
        "consecutive_failures": 0,
        "max_consecutive_failures": DEFAULT_MAX_CONSECUTIVE_FAILURES,
        "last_verify_ok": None,
        "last_verify_output": "",
        "pause_reason": "",
        "pause_gate_type": "",  # "" | "copilot" | "milestone" | "round" | "budget" | "strikes" | "reconciled" | "manual"
        "started_at": 0.0,
        "updated_at": 0.0,
    }


def _default_plan_state() -> Dict[str, Any]:
    return {
        "status": "none",  # none | drafting | awaiting_approval | approved | rejected
        "title": "",
        "objective": "",
        "lead_agent": "",
        "autonomy_mode": DEFAULT_AUTONOMY_MODE,
        "steps": [],
        "verify_cmd": "",
        "max_turns": DEFAULT_GOAL_MAX_TURNS,
        "draft_mode": "deterministic",
        "created_at": 0.0,
        "updated_at": 0.0,
    }


def load_room_mission_state(room_id: str = "general") -> Dict[str, Any]:
    """Loads persisted goal + plan state for a War Room (safe defaults for legacy rooms)."""
    rid = (room_id or "general").strip()
    mf = get_room_mission_file(rid)
    state = {
        "room_id": rid,
        "goal": _default_goal_state(rid),
        "plan": _default_plan_state(),
    }
    if mf.exists():
        try:
            raw = json.loads(mf.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("goal"), dict):
                    state["goal"].update(raw["goal"])
                if isinstance(raw.get("plan"), dict):
                    state["plan"].update(raw["plan"])
        except Exception as e:
            print(f"[WAR_ROOM_GOAL] Warning loading mission state for {rid}: {e}")

    # Reconcile stale "running" status across daemon restarts
    safe_rid = _safe_room_id(rid)
    running_task = ACTIVE_GOAL_TASKS.get(safe_rid)
    if state["goal"].get("status") == "running" and (not running_task or running_task.done()):
        state["goal"]["status"] = "paused"
        state["goal"]["pause_gate_type"] = "reconciled"
        if not state["goal"].get("pause_reason"):
            state["goal"]["pause_reason"] = "Paused after server restart — click Resume to continue."

    # BL-WAR-68 Truthfulness Guard: never report "completed" while milestones remain unfinished
    ms_list = state["goal"].get("milestones") or []
    if state["goal"].get("status") == "completed" and ms_list:
        done_cnt = sum(1 for m in ms_list if m.get("status") == "done")
        if done_cnt < len(ms_list):
            state["goal"]["status"] = "paused"
            state["goal"]["pause_gate_type"] = "reconciled"
            state["goal"]["pause_reason"] = (
                f"Only {done_cnt}/{len(ms_list)} milestones finished before stopping — click Resume to continue."
            )

    state["goal"]["autonomy_mode"] = _normalize_autonomy_mode(state["goal"].get("autonomy_mode"))
    state["plan"]["autonomy_mode"] = _normalize_autonomy_mode(state["plan"].get("autonomy_mode"))
    return state


def save_room_mission_state(room_id: str, state: Dict[str, Any]) -> Dict[str, Any]:
    rid = (room_id or "general").strip()
    now = time.time()
    state["room_id"] = rid
    if isinstance(state.get("goal"), dict):
        state["goal"]["room_id"] = rid
        state["goal"]["updated_at"] = now
    if isinstance(state.get("plan"), dict):
        state["plan"]["updated_at"] = now
    mf = get_room_mission_file(rid)
    try:
        mf.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception as e:
        print(f"[WAR_ROOM_GOAL] Warning saving mission state for {rid}: {e}")
    return state


def _normalize_milestones(raw_items: Optional[List[Any]], default_owner: str = "Lead") -> List[Dict[str, Any]]:
    cleaned: List[Dict[str, Any]] = []
    if not isinstance(raw_items, list):
        return cleaned
    for idx, item in enumerate(raw_items[:12], start=1):
        if isinstance(item, str):
            title = item.strip()[:160]
            if not title:
                continue
            cleaned.append({
                "id": f"m{idx}",
                "title": title,
                "owner": default_owner,
                "dod": "",
                "branch_id": "",
                "status": "pending",
            })
        elif isinstance(item, dict):
            title = str(item.get("title") or item.get("text") or "").strip()[:160]
            if not title:
                continue
            st = str(item.get("status") or "pending").strip().lower()
            if st not in ("pending", "in_progress", "done", "failed"):
                st = "pending"
            cleaned.append({
                "id": str(item.get("id") or f"m{idx}").strip()[:24],
                "title": title,
                "owner": str(item.get("owner") or default_owner).strip().lstrip("@")[:32] or default_owner,
                "dod": str(item.get("dod") or item.get("definition_of_done") or "").strip()[:140],
                "branch_id": str(item.get("branch_id") or "").strip()[:48],
                "status": st,
            })
    return cleaned


def _order_room_lead_first(parts: List[str], orch: str = "") -> List[str]:
    if not parts:
        return []
    if orch:
        ordered = [p for p in parts if p.lower() == orch.lower()] + [p for p in parts if p.lower() != orch.lower()]
        if ordered:
            return ordered
    # Prefer common primary delivery leads when present in THIS room (never injects absent agents)
    priority = {"claude": 0, "agy": 1, "codex": 2, "solaris": 3, "opencode": 4}
    return sorted(parts, key=lambda name: priority.get(name.lower(), 10))


def _get_room_participant_names(room_id: str) -> List[str]:
    try:
        rooms = get_all_rooms() or []
        matched = next((r for r in rooms if r.get("id") == room_id), None)
        orch = str((matched or {}).get("orchestrator") or "").strip()
        if matched and isinstance(matched.get("participants"), list) and matched["participants"]:
            parts = [str(p).strip() for p in matched["participants"] if str(p).strip()]
            if parts:
                return _order_room_lead_first(parts, orch)
        # BL-WAR-77: Fall back to actual live agents registered on THIS host (never hardcoded VPS names)
        host_parts = [
            str(p.get("name") or "").strip()
            for p in (get_all_conference_participants() or [])
            if isinstance(p, dict) and str(p.get("name") or "").strip()
        ]
        if host_parts:
            return _order_room_lead_first(host_parts, orch)
    except Exception:
        pass
    return ["Lead"]


def _get_open_child_branches(room_id: str) -> List[Dict[str, str]]:
    try:
        rooms = get_all_rooms() or []
        return [
            {"id": str(r.get("id") or ""), "name": str(r.get("name") or ""), "topic": str(r.get("topic") or "")[:120]}
            for r in rooms
            if r.get("parent_room_id") == room_id
            and not r.get("archived")
            and (r.get("branch_status") or "open") != "merged"
        ]
    except Exception:
        return []


def _resolve_ordered_participants(room_id: str, lead_agent: Optional[str] = None) -> Tuple[List[str], Optional[str]]:
    """Returns participants ordered with requested `lead_agent` (or room orchestrator) first."""
    parts = _get_room_participant_names(room_id)
    clean_lead = str(lead_agent or "").strip().lstrip("@")
    if not clean_lead or clean_lead.lower() in ("auto", "everyone", "everyagents", "team"):
        return parts, None
    matched = next((p for p in parts if p.lower() == clean_lead.lower()), None)
    chosen = matched or clean_lead
    ordered = [chosen] + [p for p in parts if p.lower() != chosen.lower()]
    return ordered, chosen


def _build_room_role_hints(room_id: str) -> str:
    """Extracts pinned room directives and recent user role-assignment rules so /plan respects them."""
    hints: List[str] = []
    try:
        from services.war_room.context_engine import load_room_context_state
        ctx_state = load_room_context_state(room_id) or {}
        pinned = str(ctx_state.get("pinned_notes") or "").strip()
        if pinned:
            hints.append(f"Pinned Room Directives:\n{pinned[:450]}")
    except Exception:
        pass
    try:
        role_re = re.compile(r"\b(proof\s*read|backup|heavy\s*lifting|easy\s*task|only\s+for|leave\s+\w+\s+for|avoid|skip|don'?t\s+use|lead)\b", re.IGNORECASE)
        recent = read_war_room_history(room_id, limit=25) or []
        matched_lines: List[str] = []
        for m in reversed(recent):
            if m.get("sender_type") != "user":
                continue
            txt = str(m.get("text") or "").strip()
            if (
                txt
                and role_re.search(txt)
                and not txt.startswith("/plan")
                and not txt.startswith("/goal")
                and "[AUTONOMOUS GOAL" not in txt
                and "[DEEP PLAN" not in txt
            ):
                compact = re.sub(r"\s+", " ", txt)[:220]
                matched_lines.append(compact)
                if len(matched_lines) >= 2:
                    break
        if matched_lines:
            hints.append("Recent Operator Role Rules:\n" + "\n".join(f"- {ln}" for ln in reversed(matched_lines)))
    except Exception:
        pass
    return "\n\n".join(hints)


def _draft_plan_llm_sync(
    objective: str,
    participants: List[str],
    lead_agent: Optional[str] = None,
    branches: Optional[List[Dict[str, str]]] = None,
    role_hints: str = "",
) -> Optional[List[Dict[str, Any]]]:
    """Uses the fast dispatcher LLM to draft 3-6 crisp, concrete milestones with Definition of Done."""
    try:
        from services.war_room.orchestration import (
            get_llm_provider_creds,
            load_dispatcher_config,
            resolve_agent_model_creds,
        )

        cfg = load_dispatcher_config()
        creds = None
        model = cfg.get("llm_model", "gemini-2.5-flash")

        if cfg.get("llm_source") == "agent":
            agent_creds = resolve_agent_model_creds(
                cfg.get("llm_agent_name") or (participants[0] if participants else ""),
                model_override=cfg.get("llm_model"),
            )
            if agent_creds:
                creds = {"api_key": agent_creds["api_key"], "base_url": agent_creds["base_url"]}
                model = agent_creds["model"]

        if not creds:
            creds = get_llm_provider_creds(cfg.get("llm_provider", "abacus"))

        if not creds or not creds.get("api_key") or not creds.get("base_url"):
            return None

        agents_csv = ", ".join(participants) if participants else "Lead"
        lead_hint = (
            f"\nDelivery Lead Agent: {lead_agent} (assign {lead_agent} to lead/core milestones unless another specialist is clearly better)."
            if lead_agent else ""
        )
        branch_hint = ""
        if branches:
            b_lines = ", ".join(f"{b['id']} ({b['name']})" for b in branches[:6])
            branch_hint = f"\nExisting open child branches you may link via optional branch_id: {b_lines}"
        role_block = f"\n\nSTRICT OPERATOR ROLE RULES (MUST FOLLOW — do NOT assign build/coding tasks to agents marked proofreading-only or backup-only):\n{role_hints}" if role_hints else ""
        system_prompt = (
            "You are a concise Agile Delivery Planner for a Multi-Agent War Room.\n"
            "Given an objective and available agents, output ONLY a JSON array of 3 to 5 concrete, project-specific milestones (NO generic boilerplate like 'Inspect context' or 'Implement core solution').\n"
            "Each item must be: {\"id\": \"m1\", \"title\": \"Concrete deliverable or feature\", \"owner\": \"AgentName\", \"dod\": \"Short verifiable Definition of Done\", \"branch_id\": \"optional existing branch_id or empty\"}.\n"
            "Use only agent names from the provided list and strictly respect operator role rules. Keep title under 80 chars and dod under 90 chars. No markdown prose outside the JSON array."
        )
        user_prompt = f"Objective: {objective}\nAvailable Agents: {agents_csv}{lead_hint}{branch_hint}{role_block}\nOutput JSON array:"

        url = creds["base_url"].rstrip("/") + "/chat/completions"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "temperature": 0.15,
            "max_tokens": 650,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {creds['api_key']}",
                "User-Agent": "NexusDesk-GoalPlanner/1.0",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10.0) as resp:
            resp_data = json.loads(resp.read().decode("utf-8"))
            content = resp_data.get("choices", [{}])[0].get("message", {}).get("content", "").strip()
            m = re.search(r"\[[\s\S]*\]", content)
            if m:
                arr = json.loads(m.group(0))
                if isinstance(arr, list) and arr:
                    return _normalize_milestones(arr, default_owner=lead_agent or (participants[0] if participants else "Lead"))
    except Exception as e:
        print(f"[WAR_ROOM_GOAL] Plan LLM fallback: {e}")
    return None


async def _draft_plan_deep_cli(
    room_id: str,
    objective: str,
    participants: List[str],
    lead_agent: str,
    branches: Optional[List[Dict[str, str]]] = None,
    role_hints: str = "",
) -> Optional[List[Dict[str, Any]]]:
    """Runs the REAL @Lead CLI agent (read-only) to inspect deliverables and draft a grounded JSON roadmap."""
    try:
        from routers.war_room.chat_turn import _war_room_chat_impl
        from schemas.models import WarRoomChatRequest

        pre_msgs = read_war_room_history(room_id, limit=3)
        pre_last_id = pre_msgs[-1].get("id") if pre_msgs else None
        branch_hint = ""
        if branches:
            branch_hint = "\nExisting open child branches (link via branch_id when appropriate): " + ", ".join(
                f"{b['id']} ({b['name']})" for b in branches[:6]
            )
        role_block = f"\nRole rules to respect:\n{role_hints}" if role_hints else ""
        prompt = (
            f"@{lead_agent} [DEEP PLAN — READ-ONLY, DO NOT EDIT FILES]\n"
            f"Inspect the room's current deliverables/ & context, then propose a concrete 3–6 milestone roadmap for:\n"
            f"Objective: {objective}\n"
            f"Available Agents: {', '.join(participants)}{branch_hint}{role_block}\n"
            f"Include a single ```json code block containing ONLY a JSON array of objects:\n"
            f"[{{\"id\": \"m1\", \"title\": \"Concrete step\", \"owner\": \"AgentName\", \"dod\": \"Verifiable Definition of Done\", \"branch_id\": \"\"}}]\n"
            f"Keep it brief. Do NOT modify any files or hand off to other agents."
        )
        req = WarRoomChatRequest(
            room_id=room_id,
            message=prompt,
            target_agents=[lead_agent],
            handoff_enabled=False,
            max_turns=1,
            max_hops=1,
            preflight_mode="instant",
            async_dispatch=False,
        )
        await _war_room_chat_impl(req)

        post_msgs = read_war_room_history(room_id, limit=10)
        new_agent_msgs = []
        seen = pre_last_id is None
        for pm in post_msgs:
            if not seen:
                if pm.get("id") == pre_last_id:
                    seen = True
                continue
            if pm.get("sender_type") == "agent":
                new_agent_msgs.append(pm)
        if not new_agent_msgs:
            return None
        reply = str(new_agent_msgs[-1].get("text") or "")
        m = re.search(r"```(?:json)?\s*(\[[\s\S]*?\])\s*```", reply, re.IGNORECASE) or re.search(r"(\[[\s\S]*\])", reply)
        if m:
            arr = json.loads(m.group(1))
            if isinstance(arr, list) and arr:
                return _normalize_milestones(arr, default_owner=lead_agent)
    except Exception as e:
        print(f"[WAR_ROOM_GOAL] Deep plan CLI fallback: {e}")
    return None


def _build_deterministic_milestones(objective: str, participants: List[str], explicit_lead: Optional[str] = None) -> List[Dict[str, Any]]:
    lead = explicit_lead or (participants[0] if participants else "Lead")
    reviewer = next((p for p in participants if p.lower() != lead.lower()), lead)
    short_obj = objective.strip()[:68]
    return [
        {
            "id": "m1",
            "title": f"Scope & architecture for: {short_obj}",
            "owner": lead,
            "dod": "Confirmed approach & file targets in sandbox",
            "branch_id": "",
            "status": "pending",
        },
        {
            "id": "m2",
            "title": f"Build core deliverables for: {short_obj}",
            "owner": lead,
            "dod": "Working deliverable files written to deliverables/",
            "branch_id": "",
            "status": "pending",
        },
        {
            "id": "m3",
            "title": "Verify outputs, edge cases & QA review",
            "owner": reviewer,
            "dod": "Zero critical bugs; checks pass cleanly",
            "branch_id": "",
            "status": "pending",
        },
        {
            "id": "m4",
            "title": "Package final deliverables & summary",
            "owner": lead,
            "dod": "Final verified paths & concise executive summary",
            "branch_id": "",
            "status": "pending",
        },
    ]


async def broadcast_mission_update(room_id: str, state: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    st = state if state is not None else load_room_mission_state(room_id)
    await broadcast_event("war_room_goal_updated", {
        "room_id": (room_id or "general").strip(),
        "goal": st["goal"],
        "plan": st["plan"],
    })
    return st


async def draft_room_plan(
    room_id: str,
    objective: str,
    verify_cmd: str = "",
    max_turns: int = DEFAULT_GOAL_MAX_TURNS,
    lead_agent: Optional[str] = None,
    autonomy_mode: Optional[str] = None,
    draft_depth: Optional[str] = "fast",
) -> Dict[str, Any]:
    """Drafts a reviewable step-by-step milestone plan BEFORE any tool execution."""
    rid = (room_id or "general").strip()
    clean_obj = (objective or "").strip()
    if not clean_obj:
        raise ValueError("Plan objective cannot be empty")
    capped_turns = max(1, min(int(max_turns or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
    participants, resolved_lead = _resolve_ordered_participants(rid, lead_agent)
    effective_lead = resolved_lead or (participants[0] if participants else "Lead")
    norm_autonomy = _normalize_autonomy_mode(autonomy_mode)
    open_branches = _get_open_child_branches(rid)
    role_hints = _build_room_role_hints(rid)
    depth = str(draft_depth or "fast").strip().lower()

    steps = None
    draft_mode = "fast_llm"
    if depth == "deep":
        steps = await _draft_plan_deep_cli(rid, clean_obj, participants, effective_lead, open_branches, role_hints)
        if steps:
            draft_mode = "deep_cli"

    if not steps:
        steps = await asyncio.to_thread(_draft_plan_llm_sync, clean_obj, participants, effective_lead, open_branches, role_hints)
        if steps:
            draft_mode = "fast_llm"

    # BL-WAR-77: If Fast Draft LLM is unconfigured/unavailable (e.g. fresh OSS host),
    # automatically ask the real active @Lead agent CLI read-only before using template fallback!
    if not steps and depth != "deep" and effective_lead and effective_lead != "Lead":
        steps = await _draft_plan_deep_cli(rid, clean_obj, participants, effective_lead, open_branches, role_hints)
        if steps:
            draft_mode = "deep_cli"

    if not steps:
        steps = _build_deterministic_milestones(clean_obj, participants, explicit_lead=effective_lead)
        draft_mode = "deterministic"

    draft_label = (
        f"Deep Plan by @{effective_lead} CLI"
        if draft_mode == "deep_cli"
        else (
            "Fast Draft (Dispatcher LLM)"
            if draft_mode == "fast_llm"
            else "Template Draft (No LLM / CLI reply)"
        )
    )

    state = load_room_mission_state(rid)
    state["plan"] = {
        "status": "awaiting_approval",
        "title": clean_obj[:96],
        "objective": clean_obj,
        "lead_agent": effective_lead,
        "autonomy_mode": norm_autonomy,
        "steps": steps,
        "verify_cmd": (verify_cmd or "").strip()[:300],
        "max_turns": capped_turns,
        "draft_mode": draft_mode,
        "draft_label": draft_label,
        "created_at": time.time(),
        "updated_at": time.time(),
    }
    save_room_mission_state(rid, state)

    plan_lines = [
        f"📋 **Roadmap Drafted (Awaiting Approval)** — *{clean_obj}* (Lead: **@{effective_lead}** · Source: `{draft_label}` · Mode: `{norm_autonomy}`)",
        "",
    ]
    for idx, st_item in enumerate(steps, start=1):
        dod_suffix = f" — *DoD: {st_item['dod']}*" if st_item.get("dod") else ""
        plan_lines.append(f"{idx}. **{st_item['title']}** *(@{st_item['owner']})*{dod_suffix}")
    if state["plan"]["verify_cmd"]:
        plan_lines.append(f"\n**Verify Gate:** `{state['plan']['verify_cmd']}`")
    plan_lines.append("\n*No files or commands have been executed yet. Review or edit milestones in the Roadmap panel and click **Approve & Start**.*")

    plan_msg = {
        "id": str(uuid.uuid4()),
        "room_id": rid,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": "\n".join(plan_lines),
        "timestamp": time.time(),
        "mission_meta": {"event": "plan_drafted", "step_count": len(steps)},
    }
    append_war_room_message(plan_msg, room_id=rid)
    await broadcast_event("war_room_message", plan_msg)
    await broadcast_mission_update(rid, state)
    return state


async def _run_verify_gate(room_id: str, verify_cmd: str) -> Tuple[bool, str]:
    """Runs optional verification command inside the room's sandbox with a 60s hard timeout."""
    cmd = (verify_cmd or "").strip()
    if not cmd:
        return True, ""
    sandbox_dir = str(get_room_sandbox_path(room_id))
    try:
        proc = await asyncio.create_subprocess_shell(
            cmd,
            cwd=sandbox_dir,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.STDOUT,
        )
        try:
            stdout_b, _ = await asyncio.wait_for(proc.communicate(), timeout=60.0)
        except asyncio.TimeoutError:
            try:
                proc.kill()
            except Exception:
                pass
            return False, "Verify gate timed out after 60s."
        out_txt = (stdout_b or b"").decode("utf-8", errors="replace").strip()
        if len(out_txt) > 900:
            out_txt = out_txt[-900:]
        return proc.returncode == 0, out_txt or f"(exit code {proc.returncode})"
    except Exception as e:
        return False, f"Verify command execution error: {e}"


def _parse_goal_markers(reply_text: str, milestones: List[Dict[str, Any]]) -> Tuple[List[str], bool]:
    """Extracts `<milestone_done id="mX"/>` and `<goal_complete/>` markers from an agent reply."""
    if not reply_text:
        return [], False
    done_ids = [
        m.strip().lower()
        for m in re.findall(r'<milestone_done\s+id=["\']?([a-zA-Z0-9_\-]+)["\']?\s*/?>', reply_text, re.IGNORECASE)
    ]
    done_ids.extend(
        m.strip().lower()
        for m in re.findall(r'\[MILESTONE_DONE\s*:\s*([a-zA-Z0-9_\-]+)\]', reply_text, re.IGNORECASE)
    )
    goal_done = bool(
        re.search(r'<goal_complete\s*/?>|\[GOAL_COMPLETE\]', reply_text, re.IGNORECASE)
    )
    valid_ids = {str(ms.get("id") or "").lower() for ms in milestones}
    matched = [mid for mid in dict.fromkeys(done_ids) if mid in valid_ids]
    return matched, goal_done


async def _escalate_goal_pause_inquiry(room_id: str, reason: str) -> None:
    """Posts an Operator Inquiry card when the goal loop auto-pauses (e.g. 2-strike guard)."""
    goal_lead = ""
    try:
        goal_lead = str(load_room_mission_state(room_id)["goal"].get("lead_agent") or "").strip()
    except Exception:
        goal_lead = ""
    if not goal_lead:
        parts = _get_room_participant_names(room_id)
        goal_lead = parts[0] if parts else "Lead"
    mention = f"@{goal_lead}" if goal_lead and goal_lead != "Lead" else "@everyone"
    inquiry_entry = {
        "id": str(uuid.uuid4()),
        "room_id": room_id,
        "agent": "Goal Runner",
        "engine": "system",
        "color": "#f59e0b",
        "timestamp": time.time(),
        "status": "input_needed",
        "question": f"Autonomous /goal paused: {reason}",
        "next_step": "Review recent output or verification error, then click Resume Goal or Stop Goal.",
        "chips": [
            {"label": "Adjust Approach & Retry", "prompt": f"{mention} Inspect the recent blocker and propose a corrected approach."},
            {"label": "Summarize Current State", "prompt": f"{mention} Summarize what milestones are done vs blocked."},
        ],
    }
    set_room_inquiry(room_id, inquiry_entry)
    await broadcast_event("war_room_inquiries_updated", {"room_id": room_id, "inquiries": get_room_inquiries(room_id)})


async def _goal_loop_worker(room_id: str) -> None:
    """Bounded autonomous War Room mission loop with turn budget & 2-strike auto-pause."""
    from routers.war_room.chat_turn import _war_room_chat_impl
    from routers.war_room.routing_helpers import is_room_busy
    from schemas.models import WarRoomChatRequest

    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)

    try:
        while True:
            state = load_room_mission_state(rid)
            goal = state["goal"]
            if goal.get("status") != "running":
                break

            max_turns = max(1, min(int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
            turns_used = int(goal.get("turns_used") or 0)
            if turns_used >= max_turns:
                goal["status"] = "paused"
                goal["pause_gate_type"] = "budget"
                goal["pause_reason"] = f"Turn budget reached ({turns_used}/{max_turns}). Click Resume or raise budget to continue."
                save_room_mission_state(rid, state)
                await _escalate_goal_pause_inquiry(rid, goal["pause_reason"])
                await broadcast_mission_update(rid, state)
                break

            # Wait briefly if a manual turn is currently in flight
            waited = 0
            while is_room_busy(rid) and waited < 60:
                await asyncio.sleep(2.0)
                waited += 2
                if load_room_mission_state(rid)["goal"].get("status") != "running":
                    return

            # =====================================================================
            # BL-WAR-76: Native Multi-Agent Parallel Rounds Execution Engine
            # =====================================================================
            if _normalize_execution_style(goal.get("execution_style")) == "parallel_rounds":
                round_agents = [
                    str(a).strip() for a in (goal.get("round_participants") or []) if str(a).strip()
                ] or _get_room_participant_names(rid)
                if not round_agents:
                    round_agents = [goal.get("lead_agent") or "Lead"]

                milestones = goal.get("milestones") or []
                active_ms = next((m for m in milestones if m.get("status") == "in_progress"), None)
                if not active_ms:
                    active_ms = next((m for m in milestones if m.get("status") in ("pending", "failed")), None)

                effective_stop_cmd = (goal.get("stop_cmd") or goal.get("verify_cmd") or "").strip()
                # Check if stop condition already satisfied before burning another round
                if effective_stop_cmd and turns_used > 0:
                    pre_stop_ok, pre_stop_out = await _run_verify_gate(rid, effective_stop_cmd)
                    goal["last_verify_ok"] = pre_stop_ok
                    goal["last_verify_output"] = pre_stop_out
                    if pre_stop_ok:
                        goal["milestones"] = [m for m in milestones if m.get("status") == "done"] or milestones[:turns_used]
                        for m in goal["milestones"]:
                            m["status"] = "done"
                        goal["status"] = "completed"
                        goal["pause_reason"] = ""
                        goal["pause_gate_type"] = ""
                        save_room_mission_state(rid, state)
                        done_msg = {
                            "id": str(uuid.uuid4()),
                            "room_id": rid,
                            "sender": "NexusDesk Moderator",
                            "sender_type": "system",
                            "text": f"⚡ **Parallel Rounds Completed** ({turns_used}/{max_turns} rounds · stop hook passed: `{effective_stop_cmd}`): *{goal['objective']}*",
                            "timestamp": time.time(),
                            "mission_meta": {"event": "goal_completed"},
                        }
                        append_war_room_message(done_msg, room_id=rid)
                        await broadcast_event("war_room_message", done_msg)
                        await broadcast_mission_update(rid, state)
                        break

                if active_ms:
                    active_ms["status"] = "in_progress"
                    save_room_mission_state(rid, state)
                    await broadcast_mission_update(rid, state)

                next_round_num = turns_used + 1
                state_cmd = (goal.get("state_cmd") or "").strip()
                state_block = ""
                if state_cmd:
                    s_ok, s_out = await _run_verify_gate(rid, state_cmd)
                    goal["last_state_snapshot"] = (s_out or "")[:1200]
                    state_block = f"\n[LIVE STATE SNAPSHOT — ROUND {next_round_num}/{max_turns} (`{state_cmd}`)]:\n```\n{goal['last_state_snapshot']}\n```\n"
                    save_room_mission_state(rid, state)

                rev_note = str(active_ms.get("revision_note") or "").strip() if active_ms else ""
                rev_block = f"\nOPERATOR REVISION FOR ROUND {next_round_num}: {rev_note}\n" if rev_note else ""
                agents_list_txt = ", ".join(f"@{a}" for a in round_agents)
                round_directive = (
                    f"[PARALLEL ROUND {next_round_num}/{max_turns}] All selected agents ({agents_list_txt}) execute your own role/seat in parallel for this round.\n"
                    f"Objective: {goal['objective']}\n"
                    f"{state_block}{rev_block}"
                    f"RULES:\n"
                    f"1. Act strictly for YOUR OWN seat/role in Round {next_round_num} — do NOT attempt to impersonate peers or run sudo.\n"
                    f"2. Report your concrete verified Round {next_round_num} action/result concisely.\n"
                    f"3. Only emit `<goal_complete/>` if the ENTIRE multi-round objective is already finished."
                )

                pre_msgs = read_war_room_history(rid, limit=5)
                pre_last_id = pre_msgs[-1].get("id") if pre_msgs else None
                round_failed = False
                fail_reason = ""
                try:
                    req = WarRoomChatRequest(
                        room_id=rid,
                        message=round_directive,
                        target_agents=round_agents,
                        execution_mode="parallel",
                        handoff_enabled=False,
                        max_turns=1,
                        max_hops=1,
                        preflight_mode="instant",
                        async_dispatch=False,
                    )
                    await _war_room_chat_impl(req)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    round_failed = True
                    fail_reason = str(exc)

                state = load_room_mission_state(rid)
                goal = state["goal"]
                goal["turns_used"] = int(goal.get("turns_used") or 0) + 1
                if goal.get("status") != "running":
                    save_room_mission_state(rid, state)
                    await broadcast_mission_update(rid, state)
                    break

                post_msgs = read_war_room_history(rid, limit=max(16, len(round_agents) * 3))
                new_agent_msgs = []
                seen_anchor = pre_last_id is None
                for pm in post_msgs:
                    if not seen_anchor:
                        if pm.get("id") == pre_last_id:
                            seen_anchor = True
                        continue
                    if pm.get("sender_type") == "agent":
                        new_agent_msgs.append(pm)

                ok_msgs = [m for m in new_agent_msgs if not m.get("is_error")]
                if not ok_msgs and not round_failed:
                    round_failed = True
                    fail_reason = (
                        (new_agent_msgs[-1].get("text", "")[:180] if new_agent_msgs else "")
                        or "All agents in parallel round failed or produced no reply."
                    )

                ms_list = goal.get("milestones") or []
                for ms in ms_list:
                    if active_ms and str(ms.get("id")) == str(active_ms.get("id")):
                        ms["status"] = "failed" if round_failed else "done"
                        ms.pop("revision_note", None)
                        break

                if round_failed:
                    goal["consecutive_failures"] = int(goal.get("consecutive_failures") or 0) + 1
                    max_strikes = int(goal.get("max_consecutive_failures") or DEFAULT_MAX_CONSECUTIVE_FAILURES)
                    if goal["consecutive_failures"] >= max_strikes:
                        goal["status"] = "paused"
                        goal["pause_gate_type"] = "strikes"
                        goal["pause_reason"] = f"Auto-paused after {goal['consecutive_failures']} failed rounds: {fail_reason}"
                        save_room_mission_state(rid, state)
                        pause_msg = {
                            "id": str(uuid.uuid4()),
                            "room_id": rid,
                            "sender": "NexusDesk Moderator",
                            "sender_type": "system",
                            "text": f"⏸️ **Parallel Rounds Auto-Paused (2-Strike Guard)**: {goal['pause_reason']}",
                            "timestamp": time.time(),
                            "mission_meta": {"event": "goal_auto_paused"},
                        }
                        append_war_room_message(pause_msg, room_id=rid)
                        await broadcast_event("war_room_message", pause_msg)
                        await _escalate_goal_pause_inquiry(rid, goal["pause_reason"])
                        await broadcast_mission_update(rid, state)
                        break
                else:
                    goal["consecutive_failures"] = 0

                # Check completion via stop_cmd OR majority/lead <goal_complete/> OR all rounds done
                stop_reached = False
                stop_note = ""
                if not round_failed and effective_stop_cmd:
                    v_ok, v_out = await _run_verify_gate(rid, effective_stop_cmd)
                    goal["last_verify_ok"] = v_ok
                    goal["last_verify_output"] = v_out
                    if v_ok:
                        stop_reached = True
                        stop_note = f"stop hook passed (`{effective_stop_cmd}`)"

                if not round_failed and not stop_reached and not effective_stop_cmd:
                    votes = sum(
                        1 for m in ok_msgs
                        if re.search(r"<(?:goal_complete|round_stop)\s*/?>|\[GOAL_COMPLETE\]", m.get("text") or "", re.IGNORECASE)
                    )
                    if ok_msgs and votes >= max(1, (len(ok_msgs) + 1) // 2):
                        stop_reached = True
                        stop_note = f"agent consensus ({votes}/{len(ok_msgs)} signalled complete)"

                all_rounds_done = bool(ms_list) and all(m.get("status") == "done" for m in ms_list)
                if not round_failed and (stop_reached or all_rounds_done):
                    if stop_reached and ms_list:
                        done_only = [m for m in ms_list if m.get("status") == "done"]
                        if done_only:
                            goal["milestones"] = done_only
                    goal["status"] = "completed"
                    goal["pause_reason"] = ""
                    goal["pause_gate_type"] = ""
                    save_room_mission_state(rid, state)
                    done_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"⚡ **Parallel Rounds Completed** ({goal['turns_used']}/{max_turns} rounds{(' · ' + stop_note) if stop_note else ''}): *{goal['objective']}*",
                        "timestamp": time.time(),
                        "mission_meta": {"event": "goal_completed"},
                    }
                    append_war_room_message(done_msg, room_id=rid)
                    await broadcast_event("war_room_message", done_msg)
                    await broadcast_mission_update(rid, state)
                    break

                # Autonomy Dial Gate for Parallel Rounds (Full Auto loops seamlessly; Gates/Co-Pilot pauses after each round)
                autonomy_mode = _normalize_autonomy_mode(goal.get("autonomy_mode"))
                if not round_failed and autonomy_mode in ("copilot", "milestone_gates"):
                    goal["status"] = "paused"
                    goal["pause_gate_type"] = "round"
                    goal["pause_reason"] = (
                        f"Round {goal['turns_used']}/{max_turns} complete ({len(ok_msgs)}/{len(round_agents)} agents replied) "
                        f"— review results, then click ▶ Next Round (or switch Autonomy to Full Auto)."
                    )
                    save_room_mission_state(rid, state)
                    gate_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"🏁 **Round {goal['turns_used']}/{max_turns} Gate**: {len(ok_msgs)}/{len(round_agents)} agents finished. Click **▶ Next Round** (or flip to **Full Auto** in Roadmap).",
                        "timestamp": time.time(),
                        "mission_meta": {"event": "round_gate"},
                    }
                    append_war_room_message(gate_msg, room_id=rid)
                    await broadcast_event("war_room_message", gate_msg)
                    await broadcast_mission_update(rid, state)
                    break

                save_room_mission_state(rid, state)
                await broadcast_mission_update(rid, state)
                await asyncio.sleep(1.5)
                continue

            # Pick the active or next pending milestone
            milestones = goal.get("milestones") or []
            active_ms = next((m for m in milestones if m.get("status") == "in_progress"), None)
            if not active_ms:
                active_ms = next((m for m in milestones if m.get("status") in ("pending", "failed")), None)
                if active_ms:
                    active_ms["status"] = "in_progress"
                    save_room_mission_state(rid, state)
                    await broadcast_mission_update(rid, state)

            # Check if all milestones are already done
            if milestones and all(m.get("status") == "done" for m in milestones):
                verify_ok, verify_out = await _run_verify_gate(rid, goal.get("verify_cmd") or "")
                goal["last_verify_ok"] = verify_ok
                goal["last_verify_output"] = verify_out
                if verify_ok:
                    goal["status"] = "completed"
                    goal["pause_reason"] = ""
                    save_room_mission_state(rid, state)
                    done_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"🎯 **Autonomous `/goal` Completed** ({turns_used}/{max_turns} turns): *{goal['objective']}*" + (f"\n✅ Verify gate passed: `{goal['verify_cmd']}`" if goal.get("verify_cmd") else ""),
                        "timestamp": time.time(),
                        "mission_meta": {"event": "goal_completed"},
                    }
                    append_war_room_message(done_msg, room_id=rid)
                    await broadcast_event("war_room_message", done_msg)
                    await broadcast_mission_update(rid, state)
                    break

            target_owner = (
                (active_ms.get("owner") if active_ms else None)
                or goal.get("lead_agent")
                or _get_room_participant_names(rid)[0]
            )
            ms_lines = []
            for m in milestones:
                icon = "✅" if m["status"] == "done" else ("▶" if m["status"] == "in_progress" else "○")
                dod_part = f" | DoD: {m['dod']}" if m.get("dod") else ""
                ms_lines.append(f"  {icon} [{m['id']}] {m['title']} (owner: {m['owner']}){dod_part}")
            checklist_txt = "\n".join(ms_lines) if ms_lines else "  (Single-goal objective)"
            verify_feedback = ""
            if goal.get("last_verify_ok") is False and goal.get("last_verify_output"):
                verify_feedback = f"\nPrevious verification gate FAILED (`{goal.get('verify_cmd')}`):\n```\n{goal['last_verify_output'][:400]}\n```\nFix this failure first."

            next_turn_num = turns_used + 1
            active_dod = f" Definition of Done: {active_ms['dod']}." if (active_ms and active_ms.get("dod")) else ""
            rev_note = str(active_ms.get("revision_note") or "").strip() if active_ms else ""
            rev_block = f"\nPRODUCT OWNER REVISION REQUEST FOR [{active_ms['id']}]: {rev_note}\nApply this revision specifically and re-verify before marking done." if rev_note else ""
            focus_line = f"Current milestone to execute: `[{active_ms['id']}] {active_ms['title']}`.{active_dod}{rev_block}" if active_ms else "Advance the objective cleanly."
            directive = (
                f"@{target_owner} [AUTONOMOUS GOAL — Turn {next_turn_num}/{max_turns}]\n"
                f"Objective: {goal['objective']}\n"
                f"Roadmap:\n{checklist_txt}\n"
                f"{focus_line}{verify_feedback}\n"
                f"When you have VERIFIED this milestone's Definition of Done, include `<milestone_done id=\"{active_ms['id'] if active_ms else 'm1'}\"/>` in your reply. "
                f"Do NOT emit `<goal_complete/>` unless EVERY milestone above is complete and verified. Keep your reply concise and avoid unnecessary handoffs."
            )

            pre_msgs = read_war_room_history(rid, limit=5)
            pre_last_id = pre_msgs[-1].get("id") if pre_msgs else None

            turn_failed = False
            fail_reason = ""
            try:
                req = WarRoomChatRequest(
                    room_id=rid,
                    message=directive,
                    target_agents=[target_owner],
                    handoff_enabled=False,
                    max_turns=1,
                    max_hops=1,
                    preflight_mode="instant",
                    async_dispatch=False,
                )
                await _war_room_chat_impl(req)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                turn_failed = True
                fail_reason = str(exc)

            # Re-read latest state (operator might have paused or stopped mid-turn)
            state = load_room_mission_state(rid)
            goal = state["goal"]
            goal["turns_used"] = int(goal.get("turns_used") or 0) + 1
            if goal.get("status") != "running":
                save_room_mission_state(rid, state)
                await broadcast_mission_update(rid, state)
                break

            post_msgs = read_war_room_history(rid, limit=12)
            new_agent_msgs = []
            seen_anchor = pre_last_id is None
            for pm in post_msgs:
                if not seen_anchor:
                    if pm.get("id") == pre_last_id:
                        seen_anchor = True
                    continue
                if pm.get("sender_type") == "agent":
                    new_agent_msgs.append(pm)

            latest_reply = new_agent_msgs[-1].get("text", "") if new_agent_msgs else ""
            if new_agent_msgs and new_agent_msgs[-1].get("is_error"):
                turn_failed = True
                fail_reason = latest_reply[:180] or "Agent turn returned an error."
            elif not new_agent_msgs and not turn_failed:
                turn_failed = True
                fail_reason = "Agent turn produced no reply."

            marked_ids, goal_complete_flag = _parse_goal_markers(latest_reply, goal.get("milestones") or [])
            # BL-WAR-68 Truthfulness Guard:
            # If the agent emitted <goal_complete/> on the active milestone without explicitly emitting
            # <milestone_done>, mark ONLY the active milestone done — never blindly check off untouched future milestones!
            if goal_complete_flag and active_ms and str(active_ms.get("id") or "").lower() not in marked_ids:
                marked_ids.append(str(active_ms.get("id") or "").lower())

            active_ms_completed_this_turn = False
            for ms in (goal.get("milestones") or []):
                if str(ms.get("id") or "").lower() in marked_ids:
                    if active_ms and str(ms.get("id") or "").lower() == str(active_ms.get("id") or "").lower():
                        active_ms_completed_this_turn = True
                    ms["status"] = "done"
                    ms.pop("revision_note", None)

            # Run optional verify gate when milestone completed or goal claimed complete
            verify_cmd = (goal.get("verify_cmd") or "").strip()
            should_verify = bool(verify_cmd and (marked_ids or goal_complete_flag))
            if should_verify and not turn_failed:
                v_ok, v_out = await _run_verify_gate(rid, verify_cmd)
                goal["last_verify_ok"] = v_ok
                goal["last_verify_output"] = v_out
                if not v_ok:
                    turn_failed = True
                    fail_reason = f"Verify gate `{verify_cmd}` failed: {v_out[:160]}"
                    if active_ms:
                        for ms in (goal.get("milestones") or []):
                            if ms.get("id") == active_ms.get("id"):
                                ms["status"] = "failed"
                    active_ms_completed_this_turn = False
                    goal_complete_flag = False

            if turn_failed:
                goal["consecutive_failures"] = int(goal.get("consecutive_failures") or 0) + 1
                max_strikes = int(goal.get("max_consecutive_failures") or DEFAULT_MAX_CONSECUTIVE_FAILURES)
                if goal["consecutive_failures"] >= max_strikes:
                    goal["status"] = "paused"
                    goal["pause_gate_type"] = "strikes"
                    goal["pause_reason"] = f"Auto-paused after {goal['consecutive_failures']} consecutive failures: {fail_reason}"
                    save_room_mission_state(rid, state)
                    pause_msg = {
                        "id": str(uuid.uuid4()),
                        "room_id": rid,
                        "sender": "NexusDesk Moderator",
                        "sender_type": "system",
                        "text": f"⏸️ **Goal Auto-Paused (2-Strike Safety Guard)**: {goal['pause_reason']}",
                        "timestamp": time.time(),
                        "mission_meta": {"event": "goal_auto_paused"},
                    }
                    append_war_room_message(pause_msg, room_id=rid)
                    await broadcast_event("war_room_message", pause_msg)
                    await _escalate_goal_pause_inquiry(rid, goal["pause_reason"])
                    await broadcast_mission_update(rid, state)
                    break
            else:
                goal["consecutive_failures"] = 0

            ms_list = goal.get("milestones") or []
            all_ms_done = (bool(ms_list) and all(m.get("status") == "done" for m in ms_list)) or (not ms_list and goal_complete_flag)
            if all_ms_done and not turn_failed:
                if verify_cmd and not should_verify:
                    v_ok, v_out = await _run_verify_gate(rid, verify_cmd)
                    goal["last_verify_ok"] = v_ok
                    goal["last_verify_output"] = v_out
                    if not v_ok:
                        goal["consecutive_failures"] = int(goal.get("consecutive_failures") or 0) + 1
                        save_room_mission_state(rid, state)
                        await broadcast_mission_update(rid, state)
                        await asyncio.sleep(1.5)
                        continue
                goal["status"] = "completed"
                goal["pause_reason"] = ""
                goal["pause_gate_type"] = ""
                save_room_mission_state(rid, state)
                done_msg = {
                    "id": str(uuid.uuid4()),
                    "room_id": rid,
                    "sender": "NexusDesk Moderator",
                    "sender_type": "system",
                    "text": f"🎯 **Autonomous `/goal` Completed** ({len(ms_list)}/{len(ms_list)} milestones · {goal['turns_used']}/{max_turns} turns): *{goal['objective']}*",
                    "timestamp": time.time(),
                    "mission_meta": {"event": "goal_completed"},
                }
                append_war_room_message(done_msg, room_id=rid)
                await broadcast_event("war_room_message", done_msg)
                await broadcast_mission_update(rid, state)
                break

            # BL-WAR-68 Autonomy Dial Gates (Co-Pilot vs Milestone Gates vs Full Auto)
            autonomy_mode = _normalize_autonomy_mode(goal.get("autonomy_mode"))
            if not turn_failed and autonomy_mode == "copilot":
                goal["status"] = "paused"
                goal["pause_gate_type"] = "copilot"
                goal["pause_reason"] = f"Co-Pilot gate (Turn {goal['turns_used']}/{max_turns}): review output and click ▶ Next Step to continue."
                save_room_mission_state(rid, state)
                await broadcast_mission_update(rid, state)
                break
            if not turn_failed and autonomy_mode == "milestone_gates" and (active_ms_completed_this_turn or bool(marked_ids)):
                next_pending = next((m for m in ms_list if m.get("status") in ("pending", "failed")), None)
                done_title = active_ms.get("title") if active_ms else "Milestone"
                next_label = f" Next up: {next_pending['title']}" if next_pending else ""
                goal["status"] = "paused"
                goal["pause_gate_type"] = "milestone"
                goal["pause_reason"] = f"Milestone Gate: \"{done_title}\" complete — review deliverables, then click ▶ Next Milestone.{next_label}"
                save_room_mission_state(rid, state)
                gate_msg = {
                    "id": str(uuid.uuid4()),
                    "room_id": rid,
                    "sender": "NexusDesk Moderator",
                    "sender_type": "system",
                    "text": f"🏁 **Milestone Gate Reached**: **{done_title}** is complete. Review outputs in `Canvas` / `Files`, then click **▶ Next Milestone** when ready.",
                    "timestamp": time.time(),
                    "mission_meta": {"event": "milestone_gate"},
                }
                append_war_room_message(gate_msg, room_id=rid)
                await broadcast_event("war_room_message", gate_msg)
                await broadcast_mission_update(rid, state)
                break

            save_room_mission_state(rid, state)
            await broadcast_mission_update(rid, state)
            await asyncio.sleep(1.5)
    except asyncio.CancelledError:
        pass
    finally:
        if ACTIVE_GOAL_TASKS.get(safe_rid) is asyncio.current_task():
            ACTIVE_GOAL_TASKS.pop(safe_rid, None)


async def start_goal_loop(
    room_id: str,
    objective: str,
    milestones: Optional[List[Any]] = None,
    verify_cmd: str = "",
    max_turns: int = DEFAULT_GOAL_MAX_TURNS,
    lead_agent: Optional[str] = None,
    autonomy_mode: Optional[str] = None,
    execution_style: str = DEFAULT_EXECUTION_STYLE,
    state_cmd: str = "",
    stop_cmd: str = "",
    round_participants: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """Starts a new bounded autonomous `/goal` mission loop (Sequential Milestones or Parallel Rounds)."""
    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)
    clean_obj = (objective or "").strip()
    if not clean_obj:
        raise ValueError("Goal objective cannot be empty")

    # Cancel any previous runner task cleanly
    prev = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
    if prev and not prev.done():
        prev.cancel()

    participants, resolved_lead = _resolve_ordered_participants(rid, lead_agent)
    effective_lead = resolved_lead or (participants[0] if participants else "Lead")
    norm_style = _normalize_execution_style(execution_style)
    norm_autonomy = _normalize_autonomy_mode(
        autonomy_mode if autonomy_mode is not None else ("full_auto" if norm_style == "parallel_rounds" else DEFAULT_AUTONOMY_MODE)
    )
    capped_turns = max(1, min(int(max_turns or DEFAULT_GOAL_MAX_TURNS), HARD_MAX_GOAL_TURNS))
    clean_state_cmd = (state_cmd or "").strip()[:300]
    clean_stop_cmd = (stop_cmd or "").strip()[:300]
    clean_verify_cmd = (verify_cmd or "").strip()[:300]

    clean_round_agents: List[str] = []
    if norm_style == "parallel_rounds":
        if round_participants:
            valid_map = {p.lower(): p for p in participants}
            for rp in round_participants:
                key = str(rp or "").strip().lstrip("@").lower()
                if key in valid_map and valid_map[key] not in clean_round_agents:
                    clean_round_agents.append(valid_map[key])
        if not clean_round_agents:
            clean_round_agents = list(participants) or [effective_lead]
        norm_ms = _build_parallel_round_milestones(
            capped_turns,
            clean_round_agents,
            stop_cmd=clean_stop_cmd or clean_verify_cmd,
        )
    else:
        norm_ms = _normalize_milestones(milestones, default_owner=effective_lead)
        if not norm_ms:
            # BL-WAR-68: Draft concrete, project-specific milestones via LLM before falling back
            open_branches = _get_open_child_branches(rid)
            norm_ms = await asyncio.to_thread(_draft_plan_llm_sync, clean_obj, participants, effective_lead, open_branches)
        if not norm_ms:
            norm_ms = _build_deterministic_milestones(clean_obj, participants, explicit_lead=effective_lead)

    state = load_room_mission_state(rid)
    state["goal"] = {
        "room_id": rid,
        "status": "running",
        "objective": clean_obj,
        "lead_agent": effective_lead,
        "autonomy_mode": norm_autonomy,
        "execution_style": norm_style,
        "state_cmd": clean_state_cmd,
        "stop_cmd": clean_stop_cmd,
        "round_participants": clean_round_agents,
        "last_state_snapshot": "",
        "milestones": norm_ms,
        "verify_cmd": clean_verify_cmd,
        "max_turns": capped_turns,
        "turns_used": 0,
        "consecutive_failures": 0,
        "max_consecutive_failures": DEFAULT_MAX_CONSECUTIVE_FAILURES,
        "last_verify_ok": None,
        "last_verify_output": "",
        "pause_reason": "",
        "pause_gate_type": "",
        "started_at": time.time(),
        "updated_at": time.time(),
    }
    save_room_mission_state(rid, state)

    autonomy_labels = {"copilot": "Co-Pilot", "milestone_gates": "Milestone Gates", "full_auto": "Full Auto"}
    if norm_style == "parallel_rounds":
        agents_lbl = ", ".join(f"@{a}" for a in clean_round_agents)
        hook_notes = []
        if clean_state_cmd:
            hook_notes.append(f"- State Hook: `{clean_state_cmd}`")
        if clean_stop_cmd or clean_verify_cmd:
            hook_notes.append(f"- Stop Hook: `{clean_stop_cmd or clean_verify_cmd}`")
        start_text = (
            f"⚡ **Parallel Rounds `/goal` Started** ({len(clean_round_agents)} agents: {agents_lbl} · Mode: `{autonomy_labels.get(norm_autonomy, norm_autonomy)}` · cap: `{capped_turns}` rounds)\n"
            f"> {clean_obj}"
            + (("\n" + "\n".join(hook_notes)) if hook_notes else "")
        )
    else:
        start_text = (
            f"🎯 **Autonomous `/goal` Started** (Lead: **@{effective_lead}** · Mode: `{autonomy_labels.get(norm_autonomy, norm_autonomy)}` · budget: `{capped_turns}` turns)\n"
            f"> {clean_obj}"
            + (f"\n- Verify Gate: `{clean_verify_cmd}`" if clean_verify_cmd else "")
        )
    start_msg = {
        "id": str(uuid.uuid4()),
        "room_id": rid,
        "sender": "NexusDesk Moderator",
        "sender_type": "system",
        "text": start_text,
        "timestamp": time.time(),
        "mission_meta": {"event": "goal_started", "execution_style": norm_style},
    }
    append_war_room_message(start_msg, room_id=rid)
    await broadcast_event("war_room_message", start_msg)
    await broadcast_mission_update(rid, state)

    task = asyncio.create_task(_goal_loop_worker(rid))
    ACTIVE_GOAL_TASKS[safe_rid] = task
    return state


async def control_goal_loop(
    room_id: str,
    action: str,
    milestone_id: Optional[str] = None,
    max_turns: Optional[int] = None,
    autonomy_mode: Optional[str] = None,
    feedback: Optional[str] = None,
) -> Dict[str, Any]:
    """Controls an active/paused goal: pause | resume | stop | reset | toggle_milestone | set_autonomy | revise_milestone."""
    rid = (room_id or "general").strip()
    safe_rid = _safe_room_id(rid)
    act = (action or "").strip().lower()
    state = load_room_mission_state(rid)
    goal = state["goal"]

    if act == "pause":
        goal["status"] = "paused"
        goal["pause_gate_type"] = "manual"
        goal["pause_reason"] = "Paused by operator."
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "resume":
        if not goal.get("objective"):
            raise ValueError("No goal configured to resume")
        if max_turns is not None:
            goal["max_turns"] = max(1, min(int(max_turns), HARD_MAX_GOAL_TURNS))
        elif int(goal.get("turns_used") or 0) >= int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS):
            goal["max_turns"] = min(int(goal.get("turns_used") or 0) + 5, HARD_MAX_GOAL_TURNS)
        # Keep Parallel Rounds milestones aligned if max_turns was expanded
        if _normalize_execution_style(goal.get("execution_style")) == "parallel_rounds":
            existing_ms = goal.get("milestones") or []
            target_n = int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS)
            if len(existing_ms) < target_n:
                r_agents = goal.get("round_participants") or _get_room_participant_names(rid) or [goal.get("lead_agent") or "Lead"]
                extra = _build_parallel_round_milestones(target_n, r_agents, stop_cmd=(goal.get("stop_cmd") or goal.get("verify_cmd") or ""))
                goal["milestones"] = existing_ms + extra[len(existing_ms):]
        if autonomy_mode is not None:
            goal["autonomy_mode"] = _normalize_autonomy_mode(autonomy_mode)
        goal["status"] = "running"
        goal["consecutive_failures"] = 0
        goal["pause_reason"] = ""
        goal["pause_gate_type"] = ""
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
        prev = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if prev and not prev.done():
            prev.cancel()
        ACTIVE_GOAL_TASKS[safe_rid] = asyncio.create_task(_goal_loop_worker(rid))
    elif act == "set_autonomy":
        goal["autonomy_mode"] = _normalize_autonomy_mode(autonomy_mode)
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "stop":
        goal["status"] = "stopped"
        goal["pause_gate_type"] = "manual"
        goal["pause_reason"] = "Stopped by operator."
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "reset":
        t = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if t and not t.done():
            t.cancel()
        state["goal"] = _default_goal_state(rid)
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    elif act == "revise_milestone" and milestone_id:
        clean_fb = str(feedback or "").strip()[:500]
        if not clean_fb:
            raise ValueError("Revision feedback cannot be empty")
        ms_list = goal.get("milestones") or []
        target_ms = next((m for m in ms_list if str(m.get("id")) == str(milestone_id)), None)
        if not target_ms:
            raise ValueError(f"Milestone '{milestone_id}' not found")
        # Clear any other in_progress marker so ONLY the revised milestone runs next
        for m in ms_list:
            if m.get("status") == "in_progress" and str(m.get("id")) != str(milestone_id):
                m["status"] = "pending"
        target_ms["status"] = "in_progress"
        target_ms["revision_note"] = clean_fb
        if int(goal.get("turns_used") or 0) >= int(goal.get("max_turns") or DEFAULT_GOAL_MAX_TURNS):
            goal["max_turns"] = min(int(goal.get("turns_used") or 0) + 3, HARD_MAX_GOAL_TURNS)
        goal["status"] = "running"
        goal["consecutive_failures"] = 0
        goal["pause_reason"] = ""
        goal["pause_gate_type"] = ""
        save_room_mission_state(rid, state)
        rev_msg = {
            "id": str(uuid.uuid4()),
            "room_id": rid,
            "sender": "NexusDesk Moderator",
            "sender_type": "system",
            "text": f"✏️ **Revising `[{target_ms['id']}]` ({target_ms.get('title', '')})** · Owner: @{target_ms.get('owner') or goal.get('lead_agent') or 'Lead'}\n> {clean_fb}",
            "timestamp": time.time(),
            "mission_meta": {"event": "milestone_revised", "milestone_id": target_ms["id"]},
        }
        append_war_room_message(rev_msg, room_id=rid)
        await broadcast_event("war_room_message", rev_msg)
        await broadcast_mission_update(rid, state)
        prev = ACTIVE_GOAL_TASKS.pop(safe_rid, None)
        if prev and not prev.done():
            prev.cancel()
        ACTIVE_GOAL_TASKS[safe_rid] = asyncio.create_task(_goal_loop_worker(rid))
    elif act == "toggle_milestone" and milestone_id:
        for ms in (goal.get("milestones") or []):
            if str(ms.get("id")) == str(milestone_id):
                ms["status"] = "pending" if ms.get("status") == "done" else "done"
                break
        # Keep status truthful if operator manually checks/unchecks a milestone
        ms_list = goal.get("milestones") or []
        if goal.get("status") == "completed" and any(m.get("status") != "done" for m in ms_list):
            goal["status"] = "paused"
            goal["pause_gate_type"] = "manual"
            goal["pause_reason"] = "Milestone unchecked by operator — click Resume to execute."
        save_room_mission_state(rid, state)
        await broadcast_mission_update(rid, state)
    else:
        raise ValueError(f"Unsupported goal control action: {action}")

    return state
