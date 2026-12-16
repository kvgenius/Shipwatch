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
