## What you get

- **Per-project bots with persistent memory:** Every standard BB project gets a file-backed bot stored in `~/.bb/project-bots/<hash>.md`. Agents read and update durable facts, lessons, and preferences through `update_memory_state`, with automatic staleness tracking.
- **Coordinator bots:** Create root coordinator bots that organize multiple project bots into a tree and delegate work across projects using `list_bots`, `inspect_bot`, and `message()`.
- **Bot automated threads:** Configure built-in roles (`Dream`, `Reviewer`, `Design Reviewer`, `Lander`, `Deployer`, `Critic`) or custom automated threads per project. Each definition supports independent auto-creation, scheduled heartbeats (nightly local time, interval, or 5-field cron), activity gating (default 3 meaningful human user turns since last success, excluding automation), hidden visibility, and per-definition model selection. Everything defaults off until enabled.
- **Decision Inbox:** Agents ask structured questions (`choice`, `multi`, `confirm`, `text`, `scale`) via `message({ text, query })`. Questions render both inline in the thread and in a keyboard-driven Inbox panel with undoable sends and live unresolved badges.
- **Thread lifecycle controls:** Reorder threads, fold idle threads under a Settled toggle, and opt in to automatic archiving or cleanup in plugin settings.

## How it works

Bot profiles, memories, and automated thread definitions live locally under `~/.bb/project-bots/`. Scheduled sweeps run through BB's plugin scheduler with persisted leases and exponential failure backoff so automated runs never overlap or loop on restart.

## Requirements

- BB `>=0.47.1` with at least one configured agent provider.
- No external accounts or hosted services beyond the agent providers you already use in BB.
