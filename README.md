<div align="center">

<a href="https://nexusdeskos.dev">
  <img src="docs/assets/banner-hero.png" alt="Nexus Desk OS v2.0 — Keep the AI agents you love. Give them a Mission Control." width="100%">
</a>

<br />

# Nexus Desk OS

**Keep the AI agents you love. Give them an office, a War Room, and a Mission Control.**  
*Open-source, self-hosted visual operating system for multi-agent AI fleets (`v2.0.0`).*  
*Engineered & maintained by **[Nexus Vantage Labs](https://nexusvantagelabs.com)**.*

[![Website](https://img.shields.io/badge/Website-nexusdeskos.dev-58a6ff?style=flat-square)](https://nexusdeskos.dev)
[![Version](https://img.shields.io/badge/Release-v2.0.0-10b981?style=flat-square)](https://github.com/nexusvantagelabs/nexusdesk-os/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-a78bfa?style=flat-square)](./LICENSE)
[![OS Support](https://img.shields.io/badge/OS-Linux%20%7C%20macOS%20%7C%20Windows%20%7C%20PWA-f59e0b?style=flat-square)](#quickstart--operations)
[![Discussions](https://img.shields.io/badge/Community-GitHub%20Discussions-38bdf8?style=flat-square)](https://github.com/nexusvantagelabs/nexusdesk-os/discussions)

[Website](https://nexusdeskos.dev) · [Quick Install](#30-second-quickstart) · [Architecture](#architecture--continuity) · [Starter Templates](./templates/README.md) · [Changelog](./CHANGELOG.md)

</div>

---

<div align="center">
  <img src="docs/assets/nexusdesk-hero-tour.gif" alt="Nexus Desk OS v2.0 Live Tour — Isometric AgentFloor, War Room, Chat Agents Studio, and 3D Control Plane" width="92%">
  <br />
  <sub><em>Live v2.0.0 tour (sanitized demo workspace): 3D Multi-Level Glass Command Building (L1/L2/L3) · Multi-Agent War Room · AI Teammates Hub</em></sub>
</div>

---

## Who Is Nexus Desk OS For? (Persona → Real Use Cases)

Whether you start with **just 1 CLI or local Ollama** and spawn multiple specialists — or combine your favorite engines freely — Nexus Desk OS turns lonely AI chats into a peer-reviewed operating team:

| Persona | If You Want To... | Real-World Use Cases | Output Delivered |
| :--- | :--- | :--- | :--- |
| **Executives & Strategy Leads** | Produce board-ready presentations with verified facts | Consulting-grade scenario decks, policy & market outlook briefs | `.pptx` + `.pdf` + Presenter Companion |
| **BizDev & Research Analysts** | Decide where to open the next branch or map a supply chain | Bank/retail site selection, industrial value-chain matrices, folklore/cultural mapping | Evidence-Graded Dataset + Interactive HTML Explorer |
| **SME & Online Store Owners** | Sell on WhatsApp 24/7 or manage an active member group | Online store virtual assistant (menus, catalogs, live Excel orders) + community group moderator | Live Orders + 5D Anti-Spam Protection + Daily Digest |
| **Creators & Media Teams** | Trigger YouTube videos or daily social posts from WhatsApp | WhatsApp-to-YouTube production pipelines + automated social carousel crons | Rendered `.mp4` Videos + Branded Carousel Packs |
| **Founders & Software Engineers** | Stop single AI chats from hallucinating bugs across tabs | End-to-end app dev War Rooms with peer review, isolated sandbox tests & Split-Canvas diffs | Tested Commits + 1-Click Snapshot Rollback |

---

## Why Nexus Desk OS? (Complements Your Existing AI Stack)

**Nexus Desk OS** does not ask you to abandon the AI tools you already rely on. Instead, it serves as the **visual operating layer and control plane** that unites **any combination of engines** — start with **1 CLI or local Ollama** and spawn multiple specialists, or combine `claude`, `codex`, `opencode`, `hermes`, and `agy` freely.

> **Hero Differentiator — Self-Waking Agents (War Room Scheduler):** Reactive AI forgets your work the second it replies. Inside Nexus Desk OS, agents can **set their own War Room alarms to wake themselves up later**, check on long-running jobs, verify builds/renders, and follow up with you automatically — just like real teammates.

| Ecosystem Layer | Tools You Already Use | What They Do Best | How **Nexus Desk OS** Complements Them |
| :--- | :--- | :--- | :--- |
| **CLI Coding Agents** | Claude Code, Codex CLI, OpenCode, Hermes, Antigravity | Deep single-agent reasoning & terminal execution | **Unites all 5 engines** in one persistent **War Room** with rotational Roundtables, shared sandboxes, and automatic quota failover. |
| **Agent Frameworks** | CrewAI, LangGraph, AutoGen | Code-first Python agent pipelines | Supplies the **turnkey visual operations center** (`AgentFloor`, Crons, DAGs, Snapshot Vault, Decision Matrix chips) with zero UI boilerplate. |
| **LLM Chat UIs** | Open WebUI, LibreChat | Clean 1-on-1 model chat | Elevates single-chat into **observable multi-agent team ops**, Split-Canvas diff inspection, and scheduled autonomous fleets. |
| **Messaging Bots** | Custom Telegram / WhatsApp scripts | Simple alerts & webhook triggers | Adds **origin-isolated Gateways** (`/global` vs `/room`) plus **AI Teammates** (dedicated WhatsApp SIMs, Virtual Personas, live spreadsheet/catalog sync, 5D anti-spam guardrails). |

---

## Visual Showcase (`v2.0.0` Sanitized Captures)

| **AgentFloor — 3D Multi-Level Glass Command Building (`All / L1 / L2 / L3`)** | **Multi-Agent War Room & Split-Canvas Diffs** |
| :---: | :---: |
| <img src="docs/assets/agentfloor-3d-tower.png" alt="AgentFloor 3D Multi-Level Glass Command Building showing L1 Operations, L2 War Rooms, and L3 AI Teammates Penthouse" width="100%"> | <img src="docs/assets/warroom-console.png" alt="Multi-Agent War Room Roundtable" width="100%"> |
| *Executive 3-level 3D spatial observability: **L1** Operations Fleet, **L2** War Room Boardrooms, and **L3** AI Teammates Penthouse.* | *Agents cross-check each other to catch hallucinations in one shared sandbox with 240s soft-interception and Snapshot Vault rollback.* |

| **AI Teammates Hub (Multi-SIM & Sub-Data)** | **Standalone Mobile PWA Client** |
| :---: | :---: |
| <img src="docs/assets/chat-agents-studio.png" alt="AI Teammates Hub with Multi-SIM and Sub-Data" width="100%"> | <img src="docs/assets/mobile-pwa.png" alt="Mobile PWA War Room Client" width="240"> |
| *Dedicated WhatsApp SIM pairing, Virtual Personas, live spreadsheet/catalog sync, Meeting Arranger, and 5D anti-spam guardrails.* | *Host on VPS/Mac/PC and open via Tailscale or HTTPS on iOS/Android — or command directly from WhatsApp & Telegram.* |

---

## Architecture & Continuity

<p align="center">
  <img src="docs/assets/system-topology.svg" alt="Nexus Desk OS System Topology" width="100%">
</p>

<details>
<summary><strong>View Multi-Engine Failover Continuity &amp; Real-World Workflow Blueprints</strong></summary>
<br />
<p align="center">
  <img src="docs/assets/multi-engine-failover.svg" alt="Multi-Engine Failover Continuity Timeline" width="100%">
</p>
<p align="center">
  <img src="docs/assets/workflow-usecases.svg" alt="Sanitized Production Workflow Blueprints" width="100%">
</p>
</details>

- **Backend (`backend/`)**: FastAPI + Uvicorn on `:9200`, modularized into domain packages (`routers/war_room/`, `services/chat_agents/`, `services/gateways/`, `cli_executor.py`, `snapshot_vault.py`).
- **Frontend (`frontend/`)**: Zero-dependency partial compiler ([`frontend/build.py`](frontend/build.py)) assembling HTML partials (`src/templates/`) and modular JS (`src/js/`) into `frontend/dist/index.html`.
- See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for full topology and WebSocket contracts.

---

## 30-Second Quickstart

### Fastest 1-Line Bootstrap (`nexusdeskos.dev`)

```bash
# Linux VPS & macOS
curl -fsSL https://nexusdeskos.dev/install.sh | bash
```

```powershell
# Windows PowerShell (10 / 11)
irm https://nexusdeskos.dev/install.ps1 | iex
```

### Or Inspect & Clone Directly (Transparent Audit Path)

```bash
git clone https://github.com/nexusvantagelabs/nexusdesk-os.git
cd nexusdesk-os
```

---

## Quickstart & Operations

Nexus Desk OS **automatically adapts at runtime** to **Linux VPS** (multi-user `systemd`), **macOS** (single-user desktop), and **Windows** (single-user desktop), while serving the same **Web UI** to desktop browsers and mobile **PWA** clients.

### Linux VPS (Multi-User or Single-User)
```bash
# 1-Click Installer
./install.sh                    # Single-user mode (systemd --user or foreground)
sudo ./install.sh --multi-user  # Multi-user VPS daemon (/etc/systemd/system/nexusdesk.service)

# Day-to-day daemon management (systemd)
./manage.sh status     # Check service & live health
./manage.sh restart    # Reload systemd units + restart nexusdesk
./manage.sh logs       # Tail live journalctl logs
./manage.sh stop       # Stop daemon
./manage.sh start      # Start daemon
```

### Windows (Web UI — Single-User)
- **Fastest:** Double-click **`start.bat`** (auto-creates `.venv`, installs dependencies, builds the frontend, starts the server, and opens `http://127.0.0.1:9200`).
- **Or via PowerShell:**
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  # Optional flags: -Port 9200  -Update  -NoStart  -NoBrowser
  ```

### macOS (Web UI — Single-User)
- **Fastest:** Double-click **`start.command`** (auto-sets up `.venv`, builds the frontend, launches `backend/server.py`, and opens your default browser).
- **Or with background LaunchAgent auto-start:**
  ```bash
  ./install.sh           # Installs ~/Library/LaunchAgents/com.nexusdesk.os.plist
  ./install.sh --status  # Check status
  ./install.sh --update  # Pull latest & restart
  ```

### Docker Desktop (All OSes)
```bash
docker compose up -d
```
Open `http://127.0.0.1:9200` in Chrome, Edge, or Safari. *(Best for Native Agent API/Ollama setups.)*

### Android & iOS (Thin Remote Client — PWA)
Run the Nexus Desk OS backend on your **Linux VPS, Windows PC, or Mac**, then open its URL (via **Tailscale**, **Cloudflare Tunnel**, or HTTPS reverse proxy) in **Chrome (Android)** or **Safari (iOS)** and tap **Add to Home Screen** — or control your fleet directly through the built-in **WhatsApp / Telegram gateways**.

### Platform Capability Matrix

| Capability | Linux VPS | macOS Host | Windows Host | Android / iOS |
| :--- | :---: | :---: | :---: | :---: |
| **Full Backend + War Rooms** | Yes | Yes | Yes | Remote via Host |
| **Web UI / Standalone PWA** | Yes | Yes | Yes | Yes (Add to Home Screen) |
| **Native Agent (API / Ollama)** | Yes | Yes | Yes | Via Host |
| **CLI Engines (`claude`/`codex`/etc.)** | Yes | Yes (`PATH` / Homebrew) | Yes (`PATH` `.exe`/`.cmd`) | Via Host |
| **Multi-User `sudo -u` Isolation** | Yes | Single-user mode | Single-user mode | N/A |
| **Service Manager** | `systemd` | `launchd` / `start.command` | `start.bat` / PowerShell | N/A |

Every push is automatically verified across **`ubuntu-latest`**, **`macos-latest`**, and **`windows-latest`** via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

### Manual Dev Start
```bash
# Build frontend bundle
python3 frontend/build.py

# Start backend server
python3 backend/server.py
```

---

## Starter Agent Team Templates

Jump straight into real workflows with our 3 sanitized starter presets in [`templates/`](./templates/README.md):

1. **[Solo Dev War Room (`templates/solo-dev-warroom.json`)](./templates/solo-dev-warroom.json)** — `Aria (claude)` + `Dex (codex)` + `Nova (opencode)` configured for rotational Roundtables, shared sandboxes, and 240s automatic failover.
2. **[AI Teammate — Multi-SIM Business Concierge (`templates/whatsapp-xlsx-commerce.json`)](./templates/whatsapp-xlsx-commerce.json)** — Dedicated WhatsApp SIM teammate with Virtual Persona, live spreadsheet catalog/order sync, and 5D anti-spam guardrails.
3. **[Morning Ops & Repo Briefing (`templates/morning-ops-briefing.json`)](./templates/morning-ops-briefing.json)** — Scheduled UTC cron DAG that audits repository health and delivers a concise digest to Telegram `/room`.

---

## Versioning, Docs & Community

- **Current Version**: [`VERSION`](VERSION) (`2.0.0`) — exposed via `GET /api/version`, `GET /api/system`, and the UI footer.
- **Release Notes**: [`CHANGELOG.md`](CHANGELOG.md)
- **Contributing**: See [`CONTRIBUTING.md`](CONTRIBUTING.md) and browse [`good first issue`](https://github.com/nexusvantagelabs/nexusdesk-os/labels/good%20first%20issue) or [GitHub Discussions](https://github.com/nexusvantagelabs/nexusdesk-os/discussions).
- **Architecture & Deep Dives**:
  - [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
  - [`docs/MODULARIZATION_REPORT_202611.md`](docs/MODULARIZATION_REPORT_202611.md)
  - [`docs/OMNICHANNEL_CONTEXT_ROUTING.md`](docs/OMNICHANNEL_CONTEXT_ROUTING.md)
  - [`docs/VERSIONING_AND_RELEASES.md`](docs/VERSIONING_AND_RELEASES.md)

---

## License

Released under the [MIT License](./LICENSE).  
Copyright © 2026 **[Nexus Vantage Labs](https://nexusvantagelabs.com)**. All rights reserved.

> If **Nexus Desk OS** helps unite your AI fleet, consider giving the repo a **Star** — it helps other self-hosters discover the project!
