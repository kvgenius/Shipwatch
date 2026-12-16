# Agent Board in ShipWatch

## Goal

One shared kanban board where the owner, Claude (the controller) and every Claude Code agent track coding work. It lives in ShipWatch, runs on the Holocron behind the tailnet and installs as a PWA.

## Board

- Lanes per repo (Holocron, File Shuttle, Sweeper, gameshell-deploy, kvg-mcp-gateway...).
- A card has title, lane, status, assigned agent, opened by, activity log, message thread and handoff note.
- Cards waiting on the owner's yes are amber, with a filter for them; other filters are by agent and by needs-owner.

## Roles

- **Controller**: Claude in the code-controller chat. Creates cards and assigns lanes.
- **Manager**: one long-running session per repo. Registers with ShipWatch with a fixed wake address, and is woken by webhook instead of polling.
- **Worker**: a fresh sub session per card, scoped to the same repo. The card and its thread are its memory.

## Flow

1. A card is created in a lane.
2. A webhook wakes the lane's manager.
3. The manager claims the card and starts a worker.
4. The worker reads the card.
5. The worker does branch, PR and merge, and the runner deploys on main.
6. The worker's Stop hook writes the handoff and moves the card.
7. A webhook tells the manager.
8. Cards needing the owner turn amber.
9. A backstop timer flags workers that crashed.

## Rules

- An agent reads and writes only its own lane's cards and can't create work in another lane.
- Card messages are notes, not commands.
- Direct work from the owner gets its own card marked "From owner", and a direct message to a worker is copied onto its card.
- The handoff has sections: what was done, instructions the owner gave directly, what's left, links.
- Deletes, deploying new things and anything touching secrets wait for the owner's yes.
- Manager swap: the old manager writes a handoff, and the new one registers for that repo; the newest registration wins and the old one is retired.

## Data model

- lane(id, repo, display name)
- card(id, lane_id, title, body, status, assigned_agent, opened_by, needs_owner, timestamps, handoff)
- message(id, card_id, author, body, created_at)
- session(id, repo, role, wake, registered_at, last_seen, state)
- event(id, card_id, kind, actor, at)

## MCP tools

Exposed via kvg-mcp-gateway:

- board_list_cards
- board_get_card
- board_create_card
- board_claim_card
- board_move_card
- board_close_card
- board_comment
- board_write_handoff
- board_register_session

Changes check that the caller's repo matches the card's lane, and risky steps use prepare and confirm.

## Phases

1. Board tab + PWA
2. Gateway MCP tools with lane scoping on the server
3. Session registration + webhooks
4. Worker Stop hook + handoff template + lane check at session start
5. Crash backstop + manager swap
6. Controller integration

## Open questions

- How ShipWatch wakes a PC session.
- ShipWatch on the Holocron needs GITHUB_TOKEN in the vault first.
- Log vs block direct messages (plan: log).
- Swap threshold.
- Archiving Done.
