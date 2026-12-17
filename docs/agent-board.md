# Agent Board: what is built

Built in this repo (the ShipWatch server, `server/`):

- **Board tab + PWA**: the Agent Board is a tab inside the dashboard page (same header and tabs, no page load); `/board` opens that page on the board tab. `/board/manifest.webmanifest`, `/board-sw.js`.
  Lanes per repo, four columns (To do, Doing, Review, Done), amber cards for needs-owner, filters by agent and by needs-owner,
  card dialog with handoff, thread and activity, direct messages to a worker (logged on the card).
- **Server rules** (`server/src/board.ts`): lane scoping on every read and write, "From owner" cards, handoff sections,
  prepare/confirm for an agent closing a card, manager swap (newest registration wins, old one retired), crash backstop
  (a worker quiet past `SHIPWATCH_BOARD_STALL_MINUTES`, default 30, turns its card amber and stalled and wakes the manager).
- **Tool API** for the gateway's `board_*` tools: `POST /api/board/agent/<tool>` with `Authorization: Bearer <SHIPWATCH_BOARD_TOKEN>`
  and a body `{ "actor": { "name", "role": "controller|manager|worker", "repo" }, ... }`. Tools: `board_list_cards`, `board_get_card`,
  `board_create_card` (`laneId` or `repo`), `board_claim_card`, `board_move_card`, `board_close_card` (without `confirm: true` it
  prepares and returns a `code`; repeat with `confirm: true` and that `code`), `board_comment`, `board_write_handoff`
  (`done`, `instructions`, `left`, `links`, `needsOwner`), `board_register_session` (a manager sends its `wake` URL).
  With no token set on the server the agent door is shut. The owner is never accepted as an agent caller.
- **Webhooks**: card created, moved, closed, handoff written and worker stalled each POST `{event, cardId, laneId, repo}` to the lane's active manager's wake URL.
- **Worker hooks**: `scripts/board-worker-hook.mjs start` (lane check at session start) and `stop` (writes the handoff, moves the card).
- Data: `agent-board.json` in the server's data folder.

Not in this repo, so not built here: the `board_*` tools inside kvg-mcp-gateway (they call the API above), the controller integration,
and the open questions (how ShipWatch wakes a PC session, the swap threshold, archiving Done). Nothing here has been deployed.

## Launching a worker (for a manager)

A worker is an ordinary Claude Code session started with these environment variables (set them on the launch, never in a file in git):

| Variable | Meaning |
| --- | --- |
| `SHIPWATCH_BOARD_CARD` | the card id. Without it the hooks do nothing: this is what makes a session a worker |
| `SHIPWATCH_BOARD_REPO` | the repo the worker is scoped to (must own the card's lane) |
| `SHIPWATCH_BOARD_AGENT` | the worker's name |
| `SHIPWATCH_BOARD_URL` | the Shipwatch server, e.g. `http://127.0.0.1:8780` |
| `SHIPWATCH_BOARD_TOKEN` | the board token (same value as on the server) |
| `SHIPWATCH_BOARD_HANDOFF` | optional: path to a JSON file `{done, instructions, left, links, needsOwner}` the worker writes before finishing; the Stop hook posts it. Without it the card gets a "no written handoff" note marked needs-owner |

The hooks come from the Shipwatch plugin, so the plugin must be installed in the worker's Claude Code.

## Setup checklist (the owner's own steps)

1. On the server, set `SHIPWATCH_BOARD_TOKEN` by editing the server's env file as root. Never put it in chat or git. Without it the agent door stays shut.
2. Deploy the Shipwatch server to the Holocron.
3. Install the `board_*` tools in kvg-mcp-gateway (built separately there) with the same token.
4. Install or update the Shipwatch plugin where workers run, so the hooks are registered.

Not verified: the hook registration in a live Claude Code session, and everything against a deployed server. The script is tested against a local fake server only.
