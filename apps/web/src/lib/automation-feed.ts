import { i18n } from '../i18n';
import { formatTime } from './format';
import type { AutomationFeedEvent } from './types';

/**
 * The sentence of one feed line, in the language on screen (spec D25, §11), or null for a kind this app has
 * no line for (a kind a newer server adds). Same wording as the app's `features/progress/model/feed.ts`.
 */
/** A tool name for the feed: an MCP tool shown as its bare name (`mcp__termhub__create_task` → `create_task`). */
function toolLabel(tool: string | null): string | null {
  if (!tool) return null;
  const m = /^mcp__[^_]+(?:_[^_]+)*__(.+)$/.exec(tool);
  return m ? m[1]! : tool;
}

export function feedLine(e: AutomationFeedEvent): string | null {
  const t = i18n.t.bind(i18n);
  const ref = e.ref ?? t('um card');
  const package_ = e.workflow ?? t('pacote');
  switch (e.kind) {
    case 'run_started':
      if (!e.machine) return t('{{ref}} iniciado', { ref });
      return e.account ? t('{{ref}} iniciado em {{machine}} ({{account}})', { ref, machine: e.machine, account: e.account }) : t('{{ref}} iniciado em {{machine}}', { ref, machine: e.machine });
    case 'run_resumed':
      return t('{{ref}}: retomado', { ref });
    case 'run_done':
      // a blocked run a PR from its branch took over says so (TER-1049)
      return e.reason_text ? t('{{ref}}: {{reason}}', { ref, reason: e.reason_text }) : t('{{ref}}: agente terminou', { ref });
    case 'run_cancelled':
      // TER-974: why, when the server knows (the card untagged, the tab closed)
      return e.reason_text ? t('{{ref}}: cancelado — {{reason}}', { ref, reason: e.reason_text }) : t('{{ref}}: cancelado', { ref });
    case 'run_blocked':
      // a start that failed says why (TER-987)
      return e.reason_text ? t('{{ref}} não começou: {{reason}}', { ref, reason: e.reason_text }) : t('{{ref}}: parou e espera você', { ref });
    case 'question_answered':
      return t('{{ref}}: pergunta do agente respondida', { ref });
    case 'decided_by_recommendation':
      // TER-1043: the agent's own summary when it reported the decision; the server's nudge has none
      return e.summary ? t('{{ref}} decidiu sozinho: {{summary}}', { ref, summary: e.summary }) : t('{{ref}}: seguiu a própria recomendação (registrada no PR)', { ref });
    case 'escalated':
      return t('{{ref}} precisa de você: {{reason}}', { ref, reason: e.reason_text ?? '' });
    // TER-1150: an automatic epic's birth (its first card started) and death (in the code and delivered)
    case 'epic_started':
      return e.branch ? t('{{ref}}: épico começou na branch {{branch}}', { ref, branch: e.branch }) : t('{{ref}}: épico começou', { ref });
    case 'epic_done':
      return t('{{ref}}: épico concluído, na base e entregue', { ref });
    case 'pr_opened':
      return t('{{ref}}: PR aberto', { ref });
    case 'merged':
      return e.branch ? t('{{ref}}: merge feito na {{branch}}', { ref, branch: e.branch }) : t('{{ref}}: merge feito', { ref });
    case 'merge_needs_approval':
      return t('{{ref}}: merge espera sua aprovação', { ref });
    case 'deploy_ok':
      return e.epic ? t('Deploy concluído ({{epic}})', { epic: e.epic }) : t('Deploy concluído');
    case 'deploy_failed': {
      const what = e.epic ? t('Deploy falhou ({{epic}})', { epic: e.epic }) : t('Deploy falhou');
      return e.paused === false ? what : t('{{what}} — automático pausado no projeto', { what });
    }
    case 'deploy_retried':
      return t('Deploy falhou por problema do GitHub; rodando de novo');
    case 'github_wait':
      return t('{{ref}}: erro do GitHub; o termhub tenta de novo quando ele voltar', { ref });
    case 'trust_auto_accepted':
      // TER-1117: answered in the project's own folder, outside any run (the server's line names the tab)
      if (!e.task_id && e.reason_text) return e.reason_text;
      return t('{{ref}}: confiança da pasta confirmada sozinha', { ref });
    case 'workflow_no_runner':
      // TER-1120: delivered nothing and does not hold the merge queue
      return t('Workflow {{workflow}} cancelado sem runner na branch base; a fila de merge segue', { workflow: e.workflow ?? t('sem nome') });
    case 'memory_queued':
      // TER-1137: the server's line says what and how many; the time is when the queue writes it
      if (!e.reason_text) return null;
      return e.until ? t('{{what}}; grava às {{time}}', { what: e.reason_text, time: formatTime(e.until) }) : e.reason_text;
    case 'memory_dropped':
    // TER-1138: the server's line names the tab, the machine and why
    case 'tab_auto_closed':
    // TER-1171: the tab GC's warning, keep and collection (the server's line says what and why)
    case 'tab_gc_warned':
    case 'tab_gc_kept':
    case 'tab_collected':
    // TER-1071: a repository found in, or gone from, the project's folder (the server's line names it)
    case 'repo_discovered':
    case 'repo_missing':
    // TER-1230: the worktree collector's removal, test line or why it kept a done card's worktree (the server's line)
    case 'worktree_collected':
    case 'worktree_gc_kept':
    // TER-1333: a card back in progress whose worktree the collector removed
    case 'worktree_gc_reopened':
      return e.reason_text;
    case 'release_ok':
      return e.version ? t('Publicado {{package}} {{version}}', { package: package_, version: e.version }) : t('Publicado {{package}}', { package: package_ });
    case 'release_failed':
      return t('Publicação falhou ({{package}})', { package: package_ });
    case 'quota_hit': {
      const account = e.account ?? t('padrão');
      return e.until ? t('Conta {{account}} no limite até {{time}}', { account, time: formatTime(e.until) }) : t('Conta {{account}} no limite', { account });
    }
    case 'quota_reset':
      return t('Conta {{account}} voltou a funcionar', { account: e.account ?? t('padrão') });
    case 'paused':
      return t('Automático pausado');
    case 'resumed':
      return t('Automático retomado');
    case 'budget_hit':
      return t('Limite de gasto do automático atingido');
    case 'budget_warning':
      return t('Gasto do automático em 80% do orçamento diário');
    case 'ci_fix_requested':
      return t('{{ref}}: correção do CI pedida', { ref });
    case 'worktree_cleanup':
      return t('{{ref}}: pasta de trabalho limpa', { ref });
    case 'permission_auto_approved': {
      const tool = toolLabel(e.tool);
      return tool ? t('{{ref}}: {{tool}} liberado sozinho', { ref, tool }) : t('{{ref}}: permissão liberada sozinha', { ref });
    }
    case 'guard_blocked': {
      const tool = toolLabel(e.tool);
      return tool ? t('{{ref}}: {{tool}} bloqueado pela trava', { ref, tool }) : t('{{ref}}: ação bloqueada pela trava', { ref });
    }
    case 'automation_on':
      return t('Automático ligado no projeto');
    case 'automation_off':
      return t('Automático desligado no projeto');
    case 'setup_changed':
      return t('Setup do automático alterado');
    case 'tagged':
      return t('{{ref}}: marcado como automático', { ref });
    case 'untagged':
      // TER-1110: the dispatcher found work already going on for the card's ticket
      return e.reason_text ? t('{{ref}}: tirado do automático — {{reason}}', { ref, reason: e.reason_text }) : t('{{ref}}: tirado do automático', { ref });
    case 'machine_opt_in':
      return e.machine ? t('{{machine}} passou a aceitar trabalho automático', { machine: e.machine }) : t('Uma máquina passou a aceitar trabalho automático');
    case 'machine_opt_out':
      return e.machine ? t('{{machine}} deixou de aceitar trabalho automático', { machine: e.machine }) : t('Uma máquina deixou de aceitar trabalho automático');
    default:
      return null;
  }
}

/**
 * Why an automatic answer, approval or escalation happened (TER-1011), as a secondary line under the sentence,
 * or null when the event carries no reason. Same wording as the app's `features/progress/model/feed.ts`.
 */
export function feedWhy(e: Pick<AutomationFeedEvent, 'why_text' | 'rule_ref' | 'score'>): string | null {
  const t = i18n.t.bind(i18n);
  const parts: string[] = [];
  if (e.why_text) parts.push(t('Motivo: {{why}}', { why: e.why_text }));
  if (e.rule_ref) {
    const ref = e.rule_ref;
    parts.push(ref.startsWith('decision:') || ref.startsWith('note:') ? t('Precedente: {{ref}}', { ref }) : t('Regra: {{ref}}', { ref }));
  }
  if (typeof e.score === 'number') parts.push(t('Similaridade: {{score}}%', { score: Math.round(e.score * 100) }));
  return parts.length > 0 ? parts.join(' · ') : null;
}
