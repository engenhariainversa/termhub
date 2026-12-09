import { tk } from '../i18n/index.js';
import type { TaskStatus, TaskType } from '../db/repositories/types.js';
import type { ProjectAutomation } from '../setup/schema.js';
import type { RepoReason } from './repo-readiness.js';

export type IneligibleReason =
  | 'automation_off'
  | 'paused'
  | 'type_not_allowed'
  | 'not_in_todo'
  | 'no_description'
  | 'has_agent'
  | 'no_capable_machine'
  | 'repo_missing'
  // TER-1068, multi-repo projects only (spec 2026-10-07 §9): a repository of the card is not ready
  | Exclude<RepoReason, 'repo_missing'>
  // TER-1110: the project requires an external ticket and the card has none (nor an explicit branch)
  | 'no_ticket'
  // TER-1110: a card created a moment ago waits, so a tab already working on its ticket can be linked first
  | 'just_created'
  // TER-1170: a card of an epic that is still getting new cards waits for the batch, so a batch created
  // bottom-up does not start in creation order
  | 'epic_settling'
  // TER-1170: the card's epic runs in order and an earlier card of it is not done yet
  | 'epic_sequence'
  // set by the dispatcher when it found no place for an eligible card (spec §8 step 3, D14)
  | 'no_account'
  | 'machine_offline'
  | 'no_room'
  | 'automation_not_allowed'
  // a start failed and the next attempt waits (TER-987)
  | 'start_backoff'
  // set by the merge executor on a card whose green PR is not merged yet (spec §10.1, spike R1)
  | 'merge_needs_approval'
  | 'merge_store'
  | 'merge_checks_pending'
  | 'merge_base_red'
  | 'merge_base_pending'
  | 'merge_updating'
  | 'merge_no_write'
  | 'merge_conflict_cap'
  | 'merge_ci_cap'
  | 'merge_person_card'
  // TER-1114: the PR's head has no CI run at all; termhub does not merge without a green CI
  | 'merge_no_ci'
  // TER-1025: a fix ended without a push while GitHub reports trouble: it is asked again once GitHub works
  | 'merge_github_down'
  // TER-1051: a fixer waits for the card's open tab, busy or in use by a person (it shares the card's worktree)
  | 'merge_fix_waits_for_tab'
  // TER-1249: the card came from a support ticket sent to `pr` (medium/critical): its PR waits for the ticket's approval
  | 'merge_ticket_approval';

/** What the card shows when it is tagged but does not run (spec §5). `not_in_todo` is not shown: backlog, doing and done are not "waiting". */
export const REASON_TEXT: Record<IneligibleReason, string> = {
  automation_off: tk('Trabalho automático desligado no projeto'),
  paused: tk('Automático pausado'),
  type_not_allowed: tk('Tipo não permitido no automático'),
  not_in_todo: tk('Fora da coluna A fazer'),
  no_description: tk('Sem descrição'),
  has_agent: tk('Já tem um agente'),
  no_capable_machine: tk('Nenhuma máquina com agente 0.36 ligada ao projeto; atualize o agente'),
  repo_missing: tk('Repositório não configurado no Setup'),
  repo_unknown: tk('Sem repositório: o chat vai escolher'),
  repo_disabled: tk('Repositório desligado ou removido no Setup'),
  repo_no_access: tk('A integração do GitHub não vê o repositório'),
  agent_no_repo_scan: tk('Nenhuma máquina do projeto procura repositórios; atualize o agente para 0.29 ou mais novo'),
  repo_not_on_machine: tk('O repositório não está em nenhuma máquina do projeto'),
  no_ticket: tk('O projeto exige um ticket externo (Jira, Linear ou GitHub) e o card não tem nenhum'),
  just_created: tk('Card recém-criado; o automático começa em até 2 min'),
  epic_sequence: tk('O épico executa em ordem; este card espera o anterior ficar pronto'),
  epic_settling: tk('O épico ainda está recebendo cards novos; o automático começa 2 min depois do último (até 10 min)'),
  no_account: tk('Sem conta com folga'),
  machine_offline: tk('Máquina do agente desligada'),
  no_room: tk('Máquina sem folga (memória/disco/carga)'),
  automation_not_allowed: tk('Nenhuma máquina aceita trabalho automático'),
  start_backoff: tk('O início falhou; nova tentativa em breve'),
  merge_needs_approval: tk('Merge esperando sua aprovação no chat'),
  merge_store: tk('precisa de build nas lojas'),
  merge_checks_pending: tk('Esperando os checks obrigatórios do PR'),
  merge_base_red: tk('Branch base vermelha'),
  merge_base_pending: tk('Esperando a CI e a entrega da branch base'),
  merge_updating: tk('Atualizando o PR com a branch base'),
  merge_no_write: tk('Integração do GitHub sem permissão de escrita'),
  merge_conflict_cap: tk('PR com conflito depois das tentativas de correção'),
  merge_ci_cap: tk('CI vermelho depois das tentativas de correção'),
  merge_person_card: tk('O PR depende de um card manual que não está em Feito; uma pessoa mescla'),
  merge_no_ci: tk('PR sem CI; o termhub não mescla sem CI verde'),
  merge_github_down: tk('GitHub instável; a correção do CI é pedida de novo quando ele voltar'),
  merge_fix_waits_for_tab: tk('A correção do PR espera a aba do card ficar livre; feche a aba para abrir outra'),
  merge_ticket_approval: tk('Chamado de gravidade média ou crítica: o merge espera a aprovação do chamado'),
};

/**
 * TER-1110: how long a card created already tagged waits before the dispatcher takes it, so the chat can link a
 * tab that already works on the same ticket (`link_tab_task`) instead of a second agent starting on it.
 */
export const NEW_CARD_GRACE_MS = 2 * 60_000;

/**
 * TER-1170: the grace of a card in an epic (not the project's default one) lasts while any card of that epic
 * was created less than `NEW_CARD_GRACE_MS` ago, up to this long after the card's own creation. A batch
 * created bottom-up (each `create_task` lands on top) then starts in board order, not in creation order;
 * the ceiling keeps an epic that keeps growing from holding its cards forever.
 */
export const EPIC_SETTLE_CAP_MS = 10 * 60_000;

export interface EligibilityInput {
  card: {
    type: TaskType;
    parent_id: string | null;
    auto: boolean;
    /** category of the card's board column; null in the backlog */
    column_category: TaskStatus | null;
    /** the column is marked "aguardando" (TER-1134): the card waits on a person or a third party */
    column_waiting?: boolean;
    description: string | null;
    subtask_count: number;
    /** a linked tab that still exists */
    tab_alive: boolean;
    active_run: boolean;
    /** came from an external ticket, or its description names its branch (`hasTicketOrBranch`) */
    has_ticket: boolean;
    /** created less than `NEW_CARD_GRACE_MS` ago */
    just_created: boolean;
    /** TER-1170: its epic got a card less than `NEW_CARD_GRACE_MS` ago, and it is younger than `EPIC_SETTLE_CAP_MS` */
    epic_settling?: boolean;
    /** TER-1170: its epic runs in order and this earlier card is not done yet (its ref); null/absent = its turn */
    sequence_waits_on?: string | null;
    /** TER-1068: in a multi-repo project, why the card's repositories are not ready (`cardRepoBlock`); null/absent = ready */
    repo_block?: RepoReason | null;
  };
  /** `repo_ready`: the project's repository block is set (single-repo); a multi-repo project passes true and
   *  says per card through `card.repo_block`, so "ready" reads "every repository of the card is ready". */
  project: { automation: ProjectAutomation; paused: boolean; repo_ready: boolean; capable_machines: number; require_ticket: boolean };
}

export type Eligibility = { eligible: true } | { eligible: false; reason: IneligibleReason };

/**
 * Whether a card gets automatic work, and otherwise the first check it fails (spec §5 order).
 * `null` = the card is not in the queue at all: a subtask, a card that is not tagged, or an epic — its tag
 * marks its cards (and its integration), the epic itself never runs (TER-1143).
 */
export function eligibilityOf({ card, project }: EligibilityInput): Eligibility | null {
  if (card.parent_id !== null || !card.auto || card.type === 'epic') return null;
  const no = (reason: IneligibleReason): Eligibility => ({ eligible: false, reason });
  if (!project.automation.enabled) return no('automation_off');
  if (project.paused) return no('paused');
  if (!(project.automation.types as readonly TaskType[]).includes(card.type)) return no('type_not_allowed');
  // a waiting column is never the to-do, whatever its category: its cards are not "waiting" in the queue either
  if (card.column_category !== 'todo' || card.column_waiting) return no('not_in_todo');
  if (!card.description?.trim() && card.subtask_count === 0) return no('no_description');
  if (card.active_run || card.tab_alive) return no('has_agent');
  if (card.sequence_waits_on) return no('epic_sequence');
  if (project.capable_machines === 0) return no('no_capable_machine');
  if (card.repo_block) return no(card.repo_block);
  if (!project.repo_ready) return no('repo_missing');
  if (project.require_ticket && !card.has_ticket) return no('no_ticket');
  if (card.just_created) return no('just_created');
  if (card.epic_settling) return no('epic_settling');
  return { eligible: true };
}
