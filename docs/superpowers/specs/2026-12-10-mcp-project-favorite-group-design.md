# MCP: favorite a project and change its sidebar group from the chat (TER-1317)

Status: proposed. The person asked the chat to "put Follow the Job in the favorites" and the chat had no tool for
it: Favoritos and the sidebar groups could only be changed by hand, in the web sidebar or the app's star.

## Tools

**`set_project_favorite`** (`project_id`, `favorite: boolean`). Pins or unpins one project in the person's
Favoritos through `ProjectGroupsRepository.setFavorite`, the same write the app's star uses (TER-541): it states
the end result, so a repeat is a no-op, and a new pin goes last. Answers the project (id, key, name), `favorite`
and `changed` (false when it already was in that state).

**`set_project_group`** (`project_id`, `group: string | null`, `action?: 'move' | 'add' | 'remove'`). `group` is
the id or name of one of the person's own custom groups (matched like `create_project`'s `group`: id, then name
accent- and case-insensitive). Favoritos is not a group here (that is `set_project_favorite`).

| action | effect |
| --- | --- |
| `move` (default) | the project ends in that group only: removed from its other custom groups, appended at the end of the target (its place kept when it is already there). `group: null` takes it out of every group ("Outros"). |
| `add` | also in that group, the other groups kept (the sidebar's ⋯ menu lets a project sit in several). |
| `remove` | out of that group only. |

All changed groups are written in one `setMemberships` transaction, with the same "members the scope cannot see are
kept" rule the sidebar uses. Answers the project and its custom groups after the change. A group name that does not
match is `GROUP_NOT_FOUND` (pointing at `list_project_groups`); a full group is `GROUP_LIMIT`. Creating a group is
out of scope (the person creates it in the sidebar; the error says so).

Both need `projects:read`, like the REST routes of the sidebar groups (a group is a personal view), on a token of
scope `terminals` (a read-only token never writes). The project is loaded with `ctx.scoped.project` (404 outside the
scope); the groups are always the signed-in user's own, never the view-as owner's.

## Permissions

A sidebar group is the person's own view: nothing runs on a machine, nothing is visible to anyone else, and the
change is undone with one more call or a click. Both tools are `self_mediated` in the gate (`chat/gate.ts`), like
`set_chat_account`: they run without a card in every permission mode, "liberado por padrão" included (where a tool
outside the block kinds would otherwise be core and always ask). Agent tab tokens never list them, and automatic
tabs are denied them (`AUTOMATION_MCP_DENIED_TOOLS`): a run's card has no business with the person's sidebar.

## Live update

Every write of `ProjectGroupsRepository` (favorite, create, rename, delete, reorder, memberships — the web's own
writes included) publishes `monitorBus.publishGroups({ user_id })`. No group data travels:

- **Web**: `/ws/monitor` sends `{ type: 'groups' }` to the sockets of that signed-in user (any view-as scope, since
  groups are keyed by the real user). `ProjectGroupsProvider` re-reads `GET /api/project-groups`, debounced; while one
  of its own optimistic writes is in flight it waits for it to settle, so a frame never clobbers a drag in progress.
  A reconnect re-reads too (frames may have been missed).
- **App**: the device socket sends `{ type: 'projects_changed' }` (new event in `@termhub/mobile-api`; an older app
  drops it). The chat store re-reads the project list quietly (`loadProjects({ quiet: true })`), debounced; the
  pending-star rule already in `loadProjects` keeps a tap in flight from being overwritten.

## Impact on other users

Two new chat tools anyone can ask for; nothing changes unless the person asks the chat to favorite or regroup a
project. The live refresh of groups applies to everyone (one small frame per group write, only to that user's own
screens), with no setting: it only makes the sidebar and the app match what the person already changed elsewhere.

**CLIs covered**: not an agent-tab feature — the tools belong to termhub's chat MCP, which every chat model
(Claude Code and Codex) and any MCP client with a `terminals` token calls the same way.
