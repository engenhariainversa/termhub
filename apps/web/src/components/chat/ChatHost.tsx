import { i18n, useTranslation } from '../../i18n';
import { Link } from 'react-router-dom';
import type { ChatHostAccount, ChatHostAiAccount, ChatHostMachine, ChatHostState } from '../../lib/types';

/**
 * The one sentence that says which login is running the conversation. `lost` reads as the machine's
 * default login too — because that is what is actually running — and the line below it says the
 * chosen account is not the one doing it.
 */
function accountClause(account: ChatHostAccount): string {
  if (account.kind === 'chosen' && account.via === 'project') {
    // TER-1144: why this account, in the person's words
    if (account.source === 'conversation') return i18n.t('na conta {{label}}, escolhida para esta conversa', { label: account.label });
    if (account.source === 'machine') return i18n.t('na conta {{label}}, pela máquina do concierge definida no projeto', { label: account.label });
    return i18n.t('na conta {{label}}, definida pelo projeto', { label: account.label });
  }
  return account.kind === 'chosen' ? i18n.t('na conta {{label}}', { label: account.label }) : i18n.t('na conta padrão do Claude dela');
}

/**
 * "O agente da máquina X (versão 0.4.9) ainda não sabe…", without the note when the agent never said
 * which version it is — never an empty `(versão )`.
 *
 * The same note lives in `apps/server/src/chat/host.ts`, for the sentence a *send* fails with
 * (`hostFailure`). Copied on purpose — one string across a process boundary, where a shared package
 * would cost more than it saves — so a change to the note's shape has to be made in both places, and
 * nothing will complain if one is missed.
 */
const agentTooOldText = (name: string, version: string): string =>
  version ? i18n.t('O agente da máquina {{name}} (versão {{version}}) ainda não sabe rodar o chat.', { name, version }) : i18n.t('O agente da máquina {{name}} ainda não sabe rodar o chat.', { name });

/** Which model the concierge runs on (TER-1145): the one termhub passes, else the CLI's default, and the
 *  one the CLI last said it answered on when that adds something. */
function modelSentence(host: Extract<ChatHostState, { kind: 'ready' }>): string {
  const model = host.model ?? null;
  const last = host.lastModel ?? null;
  const base =
    model === null
      ? i18n.t('Modelo do concierge: o padrão da CLI.')
      : host.modelSteered
        ? i18n.t('Modelo do concierge: {{model}}, pela sua configuração de modelos do concierge.', { model })
        : i18n.t('Modelo do concierge: {{model}}.', { model });
  return last !== null && last !== model ? `${base} ${i18n.t('Última resposta em {{model}}.', { model: last })}` : base;
}

/** The option key that stands for "no account": the machine's own default Claude login. Never a real
 *  account id — the server takes ids of at least one character — so it cannot collide with one. */
const DEFAULT_ACCOUNT = '';

export interface ChatHostProps {
  host: ChatHostState;
  /**
   * The machines to change the host to, loaded by the page when the change was asked for (`not_chosen`
   * brings its own list and never needs this). `null` = still being read.
   */
  machines: ChatHostMachine[] | null;
  /**
   * The Claude accounts of the machine that hosts the conversation right now, as the page read them;
   * `null` = still being read. The machine's own default login is not one of these — it is always
   * offered, as an option of its own, because "no account chosen" is a real answer and not an absence.
   */
  accounts: ChatHostAiAccount[] | null;
  /**
   * The accounts could not be read at all. `ai_accounts` is its own resource in the permission matrix,
   * so a role that may change the chat's machine but not read a machine's logins lands here — and it
   * must still get the machine list, with the truth said about the half that is missing rather than
   * "this machine has no other account".
   */
  accountsError: boolean;
  /**
   * An admin is looking at someone else's data ("ver como"). The chat is always the signed-in user's
   * own, while the machines and the accounts on screen are the other person's, so neither list can
   * offer anything here: the picker says that, instead of reporting an empty list as a fact about
   * machines the person really has.
   */
  viewingAs: boolean;
  /**
   * The account id stored on the conversation, so the picker can show which option is the current one.
   * `null` = the machine's default login. An id that no longer names an account of this machine (the
   * `lost` state) matches no option, and then nothing is marked current — which is exactly right:
   * there is nothing to keep, and every option is a change.
   */
  accountId: string | null;
  /** The change picker is open: the warning is on screen and nothing has been changed yet. */
  picking: boolean;
  /** A host change is in flight: every choice is refused until it lands. */
  changing: boolean;
  /** What the last host change failed with, in the server's own words. */
  error: string | null;
  onPick: () => void;
  onCancelPick: () => void;
  onChoose: (machineId: string) => void;
  /** Changes only the account, on the machine that already hosts the conversation. `null` = its default login. */
  onChooseAccount: (aiAccountId: string | null) => void;
  /** TER-1144, a project chat on the project's accounts: the project's Claude accounts, in its order; null = still being read. */
  projectAccounts?: { id: string; label: string; machine_name: string }[] | null;
  projectAccountsError?: boolean;
  /** The project's Setup, where its accounts and concierge machine are set. */
  setupHref?: string | null;
  /**
   * TER-1229: every Claude account the general chat can run on, on any of the person's machines, so the
   * account is one click and not "change the machine first, then its account". null = not read (or a
   * project chat, which has its own list).
   */
  allAccounts?: { id: string; label: string; machine_id: string; machine_name: string }[] | null;
  /** Sets the general chat's machine and account in one go (`POST /chat/host`). */
  onChooseHost?: (machineId: string, accountId: string) => void;
  /** Picks one of the project's accounts for this conversation; `null` = the project decides. */
  onChooseProjectAccount?: (aiAccountId: string | null) => void;
}

/** The option that gives a project chat's account back to the project (TER-1144). Never a real id. */
const PROJECT_CHOICE = '';

/**
 * The line above the thread that says where this conversation runs, and what to do when it cannot run
 * at all. Five states, each one actionable: a machine and an account (`ready`), no machine of one's own
 * (`no_machine` — the product's honest shape, not an error), several to choose between (`not_chosen`),
 * one that is asleep (`offline`) and one whose agent does not know how to run a chat (`agent_too_old`).
 *
 * Presentational, like `ChatTurn` and `ChatActionCard`: every decision arrives as props, nothing is
 * fetched here and no state is kept. The page owns the reads, the `POST /api/chat/host` and the picker's
 * open/closed.
 *
 * The change warning (spec §3) is rendered *by opening the picker*, before anything is set: the button
 * that performs the change names the machine it changes to, so the sentence about the model's memory is
 * always read before the change happens, never after.
 */
export function ChatHost({ host, machines, accounts, accountsError, accountId, viewingAs, picking, changing, error, onPick, onCancelPick, onChoose, onChooseAccount, projectAccounts = null, projectAccountsError = false, setupHref = null, onChooseProjectAccount, allAccounts = null, onChooseHost }: ChatHostProps) {
  const { t } = useTranslation();
  // Which machine is the host right now, so the picker never offers to change to it.
  const current = host.kind === 'ready' || host.kind === 'offline' || host.kind === 'agent_too_old' ? host.machine : null;
  // The machine's own default login first, then its registered Claude accounts: the default is an
  // option and not the absence of one, which is what makes "go back to the default login" something a
  // person can actually choose instead of a state they can only leave.
  const accountOptions: Choice[] = [{ key: DEFAULT_ACCOUNT, name: t('conta padrão da máquina') }, ...(accounts ?? []).map((a) => ({ key: a.id, name: a.label }))];
  const currentAccountKey = accountId ?? DEFAULT_ACCOUNT;
  // What the picker can actually change to. Counted, because a picker that warns about a change and
  // then offers nothing but the current pair and Cancelar is a dead end dressed as a choice.
  const otherMachines = (machines ?? []).filter((m) => m.id !== current?.id);
  const otherAccounts = accountOptions.filter((o) => o.key !== currentAccountKey);
  const projectRun = host.kind === 'ready' && host.account.kind === 'chosen' && host.account.via === 'project';
  const changeable = !viewingAs && (projectRun ? (projectAccounts?.length ?? 0) > 0 : otherMachines.length > 0 || (current !== null && otherAccounts.length > 0));
  // TER-1144: the project's concierge machine, when it is set and is not the one running the chat
  const chatMachine = host.kind === 'ready' && host.account.kind === 'chosen' ? host.account.chat_machine ?? null : null;
  const chatMachineAside = chatMachine !== null && host.kind === 'ready' && chatMachine.id !== host.machine.id ? chatMachine : null;

  return (
    // `section`, named, so a screen reader can reach "where is this running" without walking the
    // thread, and so the tests read this region rather than the whole page.
    <section aria-label={t('Máquina do chat')} className="pt-2 text-xs">
      {host.kind === 'ready' ? (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-fg-dim">
          <p>{t('Esta conversa roda na máquina {{name}}, {{account}}.', { name: host.machine.name, account: accountClause(host.account) })}</p>
          <ChangeButton onPick={onPick} picking={picking} />
          <p className="basis-full">{modelSentence(host)}</p>
        </div>
      ) : (
        // Every problem gets the same shape: what happened, what to do about it, and the way to do it.
        // `attention`, never `danger` — none of these is a failure of the chat, and one of them
        // (`no_machine`) is not a failure at all.
        <div className="rounded-xl border border-attention/40 bg-bg-2 px-4 py-3 text-sm text-fg">
          {host.kind === 'no_machine' && (
            <>
              <p>{t('O chat roda em uma máquina sua, e você ainda não cadastrou nenhuma.')}</p>
              <p className="mt-1 text-fg-dim">{t('Cadastre uma máquina com o agente do termhub e o concierge passa a rodar nela.')}</p>
              {/* The enrolment itself lives in the app's sidebar (the "Nova máquina" form), so this is
                  the honest path to it: back to the app, where that button is. */}
              <Link to="/" className="mt-2 inline-block text-accent hover:underline">
                {t('Cadastrar máquina')}
              </Link>
            </>
          )}
          {host.kind === 'not_chosen' && (
            <>
              <p>{t('Você tem mais de uma máquina: escolha em qual o chat vai rodar.')}</p>
              {/* Only when there really is a session to lose (`sessionAtStake`): this conversation ran
                  on a machine it no longer names, so any other machine starts the model's memory over.
                  A first pick has nothing to lose and is not warned about — a warning that is usually
                  false is one nobody reads, and then the one that matters is invisible too. */}
              {host.sessionAtStake && <p className="mt-1 text-fg">{t('Esta conversa já tem uma sessão numa máquina que não está mais escolhida. Se você escolher outra, o histórico fica, mas a memória do modelo começa de novo.')}</p>}
              <ChoiceList options={host.machines.map((m) => ({ key: m.id, name: m.name }))} currentKey={null} changing={changing} onChoose={onChoose} />
            </>
          )}
          {host.kind === 'offline' && (
            <>
              <p>{t('A máquina {{name}} está offline agora.', { name: host.machine.name })}</p>
              <p className="mt-1 text-fg-dim">{t('Ligue-a para continuar esta conversa, ou troque a máquina do chat.')}</p>
            </>
          )}
          {host.kind === 'agent_too_old' && (
            <>
              <p>{agentTooOldText(host.machine.name, host.version)}</p>
              <p className="mt-1 text-fg-dim">{t('Atualize o agente dessa máquina para conversar por aqui.')}</p>
              {/* The update button lives on the machine itself (the app's machine form), not here — and
                  the agent updates itself while it is idle, so this points at it instead of asking
                  anyone to run a command on their own computer. */}
              <Link to="/" className="mt-2 inline-block text-accent hover:underline">
                {t('Atualizar o agente')}
              </Link>
            </>
          )}
          {host.kind !== 'no_machine' && host.kind !== 'not_chosen' && (
            <div className="mt-2">
              <ChangeButton onPick={onPick} picking={picking} />
            </div>
          )}
        </div>
      )}

      {host.kind === 'ready' && host.sessionAtStake && (
        // The host moved without anyone asking: the machine this conversation named cannot run it, the
        // only one left was picked for them, and the next message starts the model over. Said here
        // because nothing else ever will — the failed resume and the restart are both invisible.
        //
        // Deliberately says where the conversation is going and what that costs, and claims nothing
        // about where it was: every conversation from before this feature has a session and no machine
        // (it ran in the operator's container), and naming a machine that "went away" would be a
        // sentence about something that was never recorded.
        <p className="mt-1 text-warn">{t('Esta conversa continua em {{name}}, que não é onde a sessão anterior rodou: o histórico fica, mas a memória do modelo começa de novo.', { name: host.machine.name })}</p>
      )}

      {chatMachineAside && (
        <p className="mt-1 text-fg-muted">{t('A máquina do concierge ({{name}}) está offline ou sem conta com limite livre: o chat usa a próxima conta do projeto.', { name: chatMachineAside.name })}</p>
      )}

      {host.kind === 'ready' && host.account.kind === 'lost' && (
        // The silent degradation the payload knows about: the chosen account is not the one running —
        // and it sends the person to the picker below, the one place that can set this conversation's
        // account. "Contas de IA" registers a machine's logins and cannot choose the chat's.
        <p className="mt-1 text-fg-muted">{t('A conta de IA que você escolheu não serve mais para essa máquina. Use “Trocar máquina ou conta” para escolher outra.')}</p>
      )}

      {picking && host.kind !== 'not_chosen' && (
        <div className="mt-2 rounded-xl border border-line bg-bg-2 px-4 py-3 text-sm">
          {/* Read before anything is changed, which is the whole point of the picker being a step — and
              only when there is a change to make: the account moves the CLI session just as the machine
              does (the session lives in one config dir), so this one sentence covers both. A warning
              over a dead end is the kind nobody reads, and then the one that matters is invisible too. */}
          {changeable && <p className="text-fg">{t('Trocar de máquina ou de conta começa uma sessão nova: o histórico desta conversa fica, mas a memória do modelo começa de novo.')}</p>}
          {viewingAs ? (
            // The lists here would be the other person's machines and logins, and the host they would
            // set is this admin's own conversation: nothing on screen can be offered, and an empty list
            // would read as a fact about their own machines. One true sentence, and the way out.
            <p className="text-fg">{t('Você está vendo os dados de outra pessoa. Esta conversa é sempre sua: saia de “ver como” para trocar a máquina ou a conta dela.')}</p>
          ) : (
            <>
            {projectRun ? (
              // TER-1144: the project's accounts, any machine; the account-wide host is not this chat's
              <>
                <p className="mt-2 text-fg-dim">{t('Conta deste chat, entre as contas do projeto')}</p>
                {projectAccountsError ? (
                  <p className="mt-1 text-fg-dim">{t('Não foi possível ler as contas do projeto.')}</p>
                ) : projectAccounts === null ? (
                  <p className="mt-1 text-fg-dim">{t('Carregando as contas do projeto…')}</p>
                ) : (
                  <ChoiceList
                    options={[
                      { key: PROJECT_CHOICE, name: t('Automática: máquina do concierge, depois a ordem do projeto') },
                      ...projectAccounts.map((a) => ({ key: a.id, name: `${a.label} · ${a.machine_name}` })),
                    ]}
                    currentKey={accountId ?? PROJECT_CHOICE}
                    changing={changing}
                    onChoose={(key) => onChooseProjectAccount?.(key === PROJECT_CHOICE ? null : key)}
                    change
                  />
                )}
                {setupHref && (
                  <Link to={setupHref} className="mt-2 inline-block text-accent hover:underline">
                    {t('Contas e máquina do concierge no Setup do projeto')}
                  </Link>
                )}
              </>
            ) : (
              <>
            {allAccounts !== null && allAccounts.length > 0 && onChooseHost && (
              // TER-1229: the account first, with its machine — the one click a person whose login went away needs
              <>
                <p className="mt-2 text-fg-dim">{t('Conta do Claude do chat (em qualquer máquina sua)')}</p>
                <ChoiceList
                  options={allAccounts.map((a) => ({ key: a.id, name: `${a.label} · ${a.machine_name}` }))}
                  currentKey={allAccounts.some((a) => a.id === accountId && a.machine_id === current?.id) ? accountId : null}
                  changing={changing}
                  onChoose={(key) => {
                    const a = allAccounts.find((x) => x.id === key);
                    if (a) onChooseHost(a.machine_id, a.id);
                  }}
                  change
                />
                <p className="mt-3 text-fg-dim">{t('Ou só a máquina, com o login padrão dela')}</p>
              </>
            )}
            {machines === null ? (
              <p className="mt-2 text-fg-dim">{t('Carregando suas máquinas…')}</p>
            ) : otherMachines.length === 0 ? (
              // No *other* machine is the same dead end as no machine at all: there is nothing to switch
              // to, and saying so beats a list whose only row is the machine already running this.
              <p className="mt-2 text-fg-dim">{t('Nenhuma outra máquina com o agente do termhub.')}</p>
            ) : (
              <ChoiceList options={machines.map((m) => ({ key: m.id, name: m.name }))} currentKey={current?.id ?? null} changing={changing} onChoose={onChoose} change />
            )}
            {current !== null && (
              <>
                <p className="mt-3 text-fg-dim">{t('Conta do Claude em {{name}}', { name: current.name })}</p>
                {accountsError ? (
                  // Not "this machine has no other account": nobody read them. The machine list above
                  // still works, which is the point — one missing permission must not take the only way
                  // off an offline host with it.
                  <p className="mt-1 text-fg-dim">{t('Não foi possível ler as contas de IA dessa máquina.')}</p>
                ) : accounts === null ? (
                  <p className="mt-1 text-fg-dim">{t('Carregando as contas dessa máquina…')}</p>
                ) : otherAccounts.length === 0 ? (
                  <p className="mt-1 text-fg-dim">{t('Essa máquina não tem outra conta do Claude cadastrada em Contas de IA.')}</p>
                ) : (
                  <ChoiceList
                    options={accountOptions}
                    currentKey={currentAccountKey}
                    changing={changing}
                    onChoose={(key) => onChooseAccount(key === DEFAULT_ACCOUNT ? null : key)}
                    change
                  />
                )}
              </>
            )}
              </>
            )}
            </>
          )}
          <button type="button" className="btn-ghost mt-2 px-2 py-1" onClick={onCancelPick}>
            {t('Cancelar')}
          </button>
        </div>
      )}

      {error && <p className="mt-1 text-danger">{error}</p>}
    </section>
  );
}

function ChangeButton({ onPick, picking }: { onPick: () => void; picking: boolean }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={picking} onClick={onPick}>
      {t('Trocar máquina ou conta')}
    </button>
  );
}

/** One row of a picker: what it is called, and the key the choice is made with. */
interface Choice {
  key: string;
  name: string;
}

/**
 * The options as buttons, one per row so a thumb can hit them — used for both halves of the pair, the
 * machines and the host machine's Claude accounts, so neither can end up looking or behaving like a
 * different kind of choice. The current one is shown but not offered: re-picking it would set the same
 * pair again and say nothing new. `currentKey` is `null` when none of them is current, which is the
 * `lost` account — the stored id names nothing here, so every option really is a change. `change` is
 * what makes the change button name its own consequence ("Trocar para jarvis") while a first choice is
 * just the name.
 */
function ChoiceList({ options, currentKey, changing, onChoose, change = false }: { options: Choice[]; currentKey: string | null; changing: boolean; onChoose: (key: string) => void; change?: boolean }) {
  const { t } = useTranslation();
  return (
    <ul className="mt-2 flex flex-col gap-1">
      {options.map((o) => (
        <li key={o.key}>
          {o.key === currentKey ? (
            <span className="text-fg-dim">{t('{{name}} (atual)', { name: o.name })}</span>
          ) : (
            <button type="button" className="btn-ghost px-2 py-1" disabled={changing} onClick={() => onChoose(o.key)}>
              {change ? t('Trocar para {{name}}', { name: o.name }) : o.name}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
