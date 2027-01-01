"""
NexusDesk Pro One-Time Upgrade & Private Repo Auth Service.
Handles redeeming a one-time NDK-PRO-... code against the license HTTPS webhook,
backing up user state (.env & backend/data/), syncing the Private Pro repository
via ephemeral GIT_ASKPASS (never storing tokens in .git/config), updating .env,
rebuilding the frontend, and returning sanitized copy-pasteable diagnostics on error.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from core.config import (
    APP_VERSION,
    BASE_DIR,
    DATA_DIR,
    ENV_FILE,
    get_build_id,
    get_edition_capabilities,
    get_env_value,
)

DEFAULT_LICENSE_SERVER_URL = "https://nexusdeskos.dev"
SUPPORT_EMAIL_PRIMARY = "nexusdesk@nexusvantagelabs.com"
SUPPORT_EMAIL_SECONDARY = "nexusvantagelabs@gmail.com"
SUPPORT_GITHUB_URL = "https://github.com/nexusvantagelabs/nexusdesk-os"

CODE_RE = re.compile(r"^NDK-PRO-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$")

PRO_UNLOCKED_FEATURES: List[Dict[str, str]] = [
    {
        "id": "chat-agents",
        "title": "AI Teammates & WhatsApp Studio",
        "desc": "Dedicated Baileys multi-SIM WhatsApp business agents, .xlsx catalog/order sync, and 5D Guardrails.",
        "tab": "chat-agents",
        "label": "Open AI Teammates",
    },
    {
        "id": "war-rooms",
        "title": "Unlimited War Rooms & 10 GB Sandboxes",
        "desc": "Create unlimited custom War Rooms with unlimited agents per room and 10 GB sandbox quota per room.",
        "tab": "console",
        "label": "Open War Rooms",
    },
    {
        "id": "self-evolving",
        "title": "Self-Evolving Hub & Snapshot Vault",
        "desc": "Track runtime issues, manage engineering backlogs, and roll back safely using snapshots.",
        "tab": "self-evolving",
        "label": "Open Self-Evolving",
    },
    {
        "id": "native-agents",
        "title": "Unlimited Native Agents",
        "desc": "Deploy unlimited zero-CLI Native Agents across OpenRouter, NVIDIA, Groq, Gemini, or local Ollama.",
        "tab": "roster",
        "label": "Open Agents",
    },
    {
        "id": "pro-updates",
        "title": "Private Pro Updates",
        "desc": "Receive future Pro updates directly via 1-click Pull & Update in Service & Logs.",
        "tab": "system-daemon",
        "label": "Open Service & Logs",
    },
]


def sanitize_output(text: str, extra_secrets: Optional[List[str]] = None) -> str:
    """Redact GitHub tokens, Pro codes, and credentials from any diagnostic output."""
    out = str(text or "")
    for sec in extra_secrets or []:
        if sec and len(sec) >= 6:
            out = out.replace(sec, "[REDACTED]")
    out = re.sub(r"(gh[pousr]_[A-Za-z0-9_]{12,})", "[REDACTED_TOKEN]", out)
    out = re.sub(r"(github_pat_[A-Za-z0-9_]{16,})", "[REDACTED_TOKEN]", out)
    out = re.sub(r"(NDK-PRO-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4})", "NDK-PRO-****-****-****", out)
    out = re.sub(r"(https?://)[^/@\s]+@", r"\1[REDACTED]@", out)
    return out[:2500]


def get_machine_fingerprint() -> str:
    raw = f"{platform.node()}|{platform.system()}|{platform.machine()}|{BASE_DIR}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


def _license_server_url() -> str:
    return get_env_value("NEXUSDESK_PRO_LICENSE_URL", DEFAULT_LICENSE_SERVER_URL).rstrip("/")


def get_pro_status() -> Dict[str, Any]:
    caps = get_edition_capabilities()
    is_pro = caps.get("edition") == "pro"
    return {
        "edition": "pro" if is_pro else "oss",
        "is_pro": is_pro,
        "version": APP_VERSION,
        "build_id": get_build_id(),
        "license_id": get_env_value("NEXUSDESK_PRO_LICENSE_ID", ""),
        "upgraded_at": get_env_value("NEXUSDESK_PRO_UPGRADED_AT", ""),
        "pro_updates_configured": bool(get_env_value("NEXUSDESK_PRO_PULL_TOKEN", "") and get_env_value("NEXUSDESK_PRO_REPO_URL", "")),
        "license_server_url": _license_server_url(),
        "contact": {
            "email_primary": SUPPORT_EMAIL_PRIMARY,
            "email_secondary": SUPPORT_EMAIL_SECONDARY,
            "github_url": SUPPORT_GITHUB_URL,
        },
        "limits": caps.get("limits", {}),
        "unlocked_features": PRO_UNLOCKED_FEATURES,
    }


def _update_env_vars(updates: Dict[str, str]) -> None:
    lines: List[str] = []
    if ENV_FILE.is_file():
        lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    seen = set()
    new_lines: List[str] = []
    for raw in lines:
        stripped = raw.strip()
        if stripped and not stripped.startswith("#") and "=" in stripped:
            k = stripped.split("=", 1)[0].strip()
            if k in updates:
                new_lines.append(f"{k}={updates[k]}")
                seen.add(k)
                continue
        new_lines.append(raw)
    for k, v in updates.items():
        if k not in seen:
            new_lines.append(f"{k}={v}")
    ENV_FILE.write_text("\n".join(new_lines) + "\n", encoding="utf-8")
    try:
        os.chmod(ENV_FILE, 0o600)
    except Exception:
        pass


def _backup_user_state() -> Path:
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    bdir = DATA_DIR / "backups" / f"pre_pro_{ts}"
    bdir.mkdir(parents=True, exist_ok=True)
    if ENV_FILE.is_file():
        shutil.copy2(ENV_FILE, bdir / ".env.bak")
    if DATA_DIR.is_dir():
        dst_data = bdir / "data"
        dst_data.mkdir(parents=True, exist_ok=True)
        for entry in DATA_DIR.iterdir():
            if entry.name == "backups":
                continue
            target = dst_data / entry.name
            if entry.is_dir():
                shutil.copytree(entry, target, dirs_exist_ok=True)
            elif entry.is_file():
                shutil.copy2(entry, target)
    return bdir


def run_git_with_pro_auth(args: List[str], cwd: Path, timeout: int = 90) -> Tuple[int, str, str]:
    """Run git using ephemeral GIT_ASKPASS when NEXUSDESK_PRO_PULL_TOKEN is set."""
    token = get_env_value("NEXUSDESK_PRO_PULL_TOKEN", "")
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    askpass_path: Optional[Path] = None
    try:
        if token:
            fd, tmp_name = tempfile.mkstemp(prefix="nd_askpass_", suffix=".sh")
            askpass_path = Path(tmp_name)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(
                    "#!/bin/sh\n"
                    'case "$1" in\n'
                    '  *Username*) echo "x-access-token" ;;\n'
                    f'  *Password*) printf "%s" "$NEXUSDESK_GIT_TOKEN" ;;\n'
                    '  *) echo "" ;;\n'
                    "esac\n"
                )
            os.chmod(askpass_path, stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR)
            env["GIT_ASKPASS"] = str(askpass_path)
            env["NEXUSDESK_GIT_TOKEN"] = token

        proc = subprocess.run(
            ["git"] + args,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
        )
        return proc.returncode, sanitize_output(proc.stdout, [token]), sanitize_output(proc.stderr, [token])
    finally:
        if askpass_path and askpass_path.exists():
            try:
                askpass_path.unlink()
            except Exception:
                pass


def build_diagnostic_report(step: str, code: str, message: str, detail: str = "", secrets_to_scrub: Optional[List[str]] = None) -> Dict[str, Any]:
    host_info = f"{platform.system()} {platform.release()} ({platform.machine()}) | Python {sys.version.split()[0]} | v{APP_VERSION} ({get_build_id()})"
    safe_msg = sanitize_output(message, secrets_to_scrub)
    safe_detail = sanitize_output(detail, secrets_to_scrub)
    report_text = (
        f"NexusDesk Pro Upgrade Diagnostic\n"
        f"Timestamp: {datetime.now(timezone.utc).isoformat()}\n"
        f"Step: {step}\n"
        f"Error Code: {code}\n"
        f"Host: {host_info}\n"
        f"Message: {safe_msg}\n"
        + (f"Details:\n{safe_detail}\n" if safe_detail else "")
    )
    return {
        "ok": False,
        "error_code": code,
        "step": step,
        "message": safe_msg,
        "host_info": host_info,
        "detail": safe_detail,
        "copy_report": report_text,
    }


def _redeem_code_remote(plain_code: str) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    url = f"{_license_server_url()}/v1/pro/redeem"
    payload = json.dumps({
        "code": plain_code,
        "machine_fp": get_machine_fingerprint(),
        "version": APP_VERSION,
    }).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        headers={"Content-Type": "application/json", "User-Agent": f"NexusDesk/{APP_VERSION}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            if not data.get("ok") or not data.get("pull_token"):
                return None, build_diagnostic_report(
                    "redeem", "INVALID_RESPONSE", "License server returned an incomplete response.", json.dumps(data), [plain_code]
                )
            return data, None
    except urllib.error.HTTPError as he:
        raw = ""
        try:
            raw = he.read().decode("utf-8", errors="replace")
            parsed = json.loads(raw)
            msg = parsed.get("detail") or f"HTTP {he.code}"
        except Exception:
            msg = f"HTTP {he.code}"
        return None, build_diagnostic_report("redeem", f"HTTP_{he.code}", str(msg), raw[:400], [plain_code])
    except Exception as exc:
        return None, build_diagnostic_report(
            "redeem",
            "NETWORK_ERROR",
            f"Could not reach license server at {url}: {exc}",
            "",
            [plain_code],
        )


def redeem_and_upgrade_to_pro(raw_code: str) -> Dict[str, Any]:
    """Full end-to-end OSS -> Pro upgrade. Preserves .env and backend/data/*."""
    code = (raw_code or "").strip().upper()
    if not CODE_RE.match(code):
        return build_diagnostic_report(
            "validate",
            "INVALID_CODE_FORMAT",
            "Invalid code format. Expected NDK-PRO-XXXX-XXXX-XXXX.",
            "",
            [code],
        )

    # 1. Redeem code against VPS HTTPS listener
    grant, err = _redeem_code_remote(code)
    if err or not grant:
        return err or build_diagnostic_report("redeem", "UNKNOWN", "Redemption failed.", "", [code])

    pull_token = str(grant["pull_token"]).strip()
    repo_url = str(grant.get("repo_url") or "https://github.com/nexusdev-001/nexusdesk-cloud.git").strip()
    branch = str(grant.get("branch") or "master").strip()
    license_id = str(grant.get("license_id") or "").strip()

    # 2. Automatic backup of .env & backend/data/
    try:
        backup_dir = _backup_user_state()
    except Exception as exc:
        return build_diagnostic_report("backup", "BACKUP_FAILED", f"Failed to back up user state: {exc}", "", [code, pull_token])

    # 3. Temporarily expose pull token in process env for GIT_ASKPASS fetch
    prev_tok = os.environ.get("NEXUSDESK_PRO_PULL_TOKEN")
    os.environ["NEXUSDESK_PRO_PULL_TOKEN"] = pull_token
    try:
        rc, out, err_out = run_git_with_pro_auth(["fetch", repo_url, branch], BASE_DIR, timeout=120)
        if rc != 0:
            return build_diagnostic_report(
                "git_fetch",
                "GIT_FETCH_FAILED",
                f"Failed to download NexusDesk Pro repository ({branch}).",
                f"{out}\n{err_out}".strip(),
                [code, pull_token],
            )
        rc2, out2, err_out2 = run_git_with_pro_auth(["reset", "--hard", "FETCH_HEAD"], BASE_DIR, timeout=60)
        if rc2 != 0:
            return build_diagnostic_report(
                "git_sync",
                "GIT_RESET_FAILED",
                "Failed to apply Pro files (your backup is untouched).",
                f"Backup: {backup_dir}\n{out2}\n{err_out2}".strip(),
                [code, pull_token],
            )
    finally:
        if prev_tok is None:
            os.environ.pop("NEXUSDESK_PRO_PULL_TOKEN", None)
        else:
            os.environ["NEXUSDESK_PRO_PULL_TOKEN"] = prev_tok

    # 4. Update .env cleanly (preserves port, host, shared_dir, auth settings)
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        _update_env_vars({
            "NEXUSDESK_EDITION": "pro",
            "NEXUSDESK_MAX_CUSTOM_WAR_ROOMS": "0",
            "NEXUSDESK_MAX_WAR_ROOM_AGENTS": "0",
            "NEXUSDESK_MAX_NATIVE_AGENTS": "0",
            "NEXUSDESK_PRO_LICENSE_ID": license_id,
            "NEXUSDESK_PRO_REPO_URL": repo_url,
            "NEXUSDESK_PRO_BRANCH": branch,
            "NEXUSDESK_PRO_PULL_TOKEN": pull_token,
            "NEXUSDESK_PRO_UPGRADED_AT": now_iso,
        })
    except Exception as exc:
        return build_diagnostic_report("env_update", "ENV_WRITE_FAILED", f"Failed to update .env: {exc}", f"Backup: {backup_dir}", [code, pull_token])

    # 5. Install Python/npm deps & rebuild frontend
    req_file = BASE_DIR / "requirements.txt"
    if req_file.is_file():
        subprocess.run([sys.executable, "-m", "pip", "install", "-q", "-r", str(req_file)], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=180)
    wa_pkg = BASE_DIR / "backend" / "services" / "whatsapp" / "package.json"
    if wa_pkg.is_file() and shutil.which("npm"):
        subprocess.run(["npm", "install", "--omit=dev", "--no-audit", "--no-fund", "--silent"], cwd=str(wa_pkg.parent), capture_output=True, text=True, timeout=180)

    build_script = BASE_DIR / "frontend" / "build.py"
    build_err = ""
    if build_script.is_file():
        bproc = subprocess.run([sys.executable, str(build_script)], cwd=str(BASE_DIR), capture_output=True, text=True, timeout=90)
        if bproc.returncode != 0:
            build_err = sanitize_output((bproc.stderr or bproc.stdout).strip(), [code, pull_token])
            return build_diagnostic_report("build", "FRONTEND_BUILD_FAILED", "Pro code downloaded, but frontend rebuild failed.", build_err, [code, pull_token])

    return {
        "ok": True,
        "status": "upgraded",
        "license_id": license_id,
        "upgraded_at": now_iso,
        "backup_dir": str(backup_dir),
        "restart_required": True,
        "unlocked_features": PRO_UNLOCKED_FEATURES,
    }
