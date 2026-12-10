import { EventEmitter } from 'node:events';
import type { Tab } from '../db/repositories/types.js';

/** A tab's monitor state changed. `owner_id` lets subscribers filter by scope without a lookup. */
export interface TabStateChange {
  tab: Tab;
  project_id: string;
  machine_id: string;
  owner_id: string | null;
}

type Listener = (change: TabStateChange) => void;

/**
 * A tab was opened or renamed (`upsert`, carrying the whole row) or closed (`removed`). Its own
 * channel: the state subscribers (wait_for_state, the public city) only ever see state changes.
 */
export type TabLifecycle =
  | { kind: 'upsert'; tab: Tab; project_id: string; machine_id: string; owner_id: string | null }
  | { kind: 'removed'; tab_id: string; project_id: string; machine_id: string; owner_id: string | null };

/**
 * A card or column of a project was written (created, edited, moved, linked to a tab, deleted): the
 * screens built from the board (Progresso, the dashboard) re-read. Carries no card data, only whose it is.
 */
export interface BoardChange {
  project_id: string;
  owner_id: string | null;
}

/**
 * A user's sidebar groups changed (Favoritos included): a project pinned or unpinned, a group created,
 * renamed, deleted or reordered, its members changed (TER-1317). Groups are personal, so it names the
 * signed-in user, never an owner; the screens re-read the groups.
 */
export interface GroupsChange {
  user_id: string;
}

/** In-process fan-out of monitor state changes (one server process; the WS handler subscribes). */
class MonitorBus {
  private emitter = new EventEmitter();

  constructor() {
    // one listener per WS client plus one per in-flight wait_for_state: no fixed ceiling
    this.emitter.setMaxListeners(0);
  }

  publish(change: TabStateChange): void {
    this.emitter.emit('tab', change);
  }

  subscribe(listener: Listener): () => void {
    this.emitter.on('tab', listener);
    return () => this.emitter.off('tab', listener);
  }

  publishLifecycle(event: TabLifecycle): void {
    this.emitter.emit('lifecycle', event);
  }

  subscribeLifecycle(listener: (event: TabLifecycle) => void): () => void {
    this.emitter.on('lifecycle', listener);
    return () => this.emitter.off('lifecycle', listener);
  }

  publishBoard(change: BoardChange): void {
    this.emitter.emit('board', change);
  }

  subscribeBoard(listener: (change: BoardChange) => void): () => void {
    this.emitter.on('board', listener);
    return () => this.emitter.off('board', listener);
  }

  publishGroups(change: GroupsChange): void {
    this.emitter.emit('groups', change);
  }

  subscribeGroups(listener: (change: GroupsChange) => void): () => void {
    this.emitter.on('groups', listener);
    return () => this.emitter.off('groups', listener);
  }

  /** Whether anyone listens to board changes: the publisher skips its owner lookup otherwise. */
  hasBoardListeners(): boolean {
    return this.emitter.listenerCount('board') > 0;
  }

  /** Number of state subscribers (tests, diagnostics). */
  listenerCount(): number {
    return this.emitter.listenerCount('tab');
  }
}

export const monitorBus = new MonitorBus();
