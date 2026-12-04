/**
 * Called for every `/ws/monitor` frame that can change what Progresso or the dashboard show (TER-1233):
 * the project it concerns, or null when it may be any (the socket reconnected and pushes were missed).
 */
export type LiveChangeListener = (projectId: string | null) => void;

/** The project a monitor frame concerns, when it is one the board-built screens care about; undefined otherwise. */
export function liveProjectOf(msg: { type?: string; project_id?: string; tab?: { project_id?: string }; event?: { project_id?: string } }): string | undefined {
  switch (msg.type) {
    case 'tab': // an agent's state changed
    case 'tab_upsert': // a tab opened or renamed
    case 'tab_removed': // a tab closed
    case 'board': // a card or column written
      return msg.project_id ?? msg.tab?.project_id;
    case 'automation': // a run started, parked or ended; a PR opened
      return msg.event?.project_id;
    default:
      return undefined;
  }
}
