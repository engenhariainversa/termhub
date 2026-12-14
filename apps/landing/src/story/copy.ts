import type { Lang } from '../i18n';
import type { Agent, ChapterId, StoryPath } from './path';

/**
 * Copy of the home page story (TER-1334), apart from i18n.ts like /enterprise's copy.
 *
 * Claims follow the board, docs/feature-flags.md and docs/agent-cli-parity.md: WhatsApp and
 * organizations are behind flags (tag `early`); automatic runs are Claude Code only; the runs API,
 * CarPlay and the worktree/tab collectors (flags off) are left out. Move a claim only when its card ships.
 *
 * `fluxo` and `orgs` take their steps from ENTERPRISE_COPY and `comece` from i18n `how`, so the same
 * text is never kept twice.
 */

export interface StepCopy {
  title: string;
  text: string;
}

export interface ChapterCopy {
  title: string;
  lead: string;
  steps: StepCopy[];
  /** Shown next to the title: the feature is in early access (behind a flag). */
  early?: boolean;
}

const pt = {
  opening: {
    question: 'Como você vai usar o termhub?',
    individual: 'Sozinho, nas minhas máquinas',
    individual_hint: 'Seus terminais e agentes, de qualquer lugar',
    empresa: 'Com o meu time ou empresa',
    empresa_hint: 'Chamados, aprovação e governança',
    all: 'ver tudo',
    agent_q: 'Qual agente você usa?',
    team_q: 'Quantas pessoas no time?',
    start: 'Começar a história',
    agents: { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini', outro: 'Outro' } as Record<Agent, string>,
  },
  nav: {
    path_label: 'Caminho',
    change: 'trocar',
    menu_label: 'Escolha o caminho da história',
    rail_label: 'Capítulos',
    paths: { individual: 'Sozinho', empresa: 'Time ou empresa', tudo: 'Tudo' } as Record<StoryPath, string>,
  },
  early: 'Acesso antecipado',
  chapter_label: 'Capítulo',
  chapters: {
    terminais: {
      title: 'Terminais que não morrem',
      lead: 'Cada tab é uma sessão tmux na sua máquina. Feche o navegador, troque de computador, volte amanhã: o shell está onde você deixou.',
      steps: [
        { title: 'Uma sessão que sobrevive a tudo', text: 'O agente do termhub conecta a máquina por uma conexão de saída, sem abrir porta nem configurar SSH. Cada tab continua rodando quando você fecha a aba.' },
        { title: 'Máquinas › Projetos › Tabs', text: 'Organize por projeto, com a pasta certa em cada máquina, e abra quantas tabs precisar. ⌘T abre outra, ⌘1..9 alterna.' },
        { title: 'Hardware e simulador na mesma tela', text: 'CPU, memória, discos e processos de cada máquina, atualizados a cada 5 segundos. No Mac, o Simulador iOS aparece na tela, com toque e teclado.' },
      ],
    },
    agentes: {
      title: 'Qualquer agente, e você sabe quando ele precisa de você',
      lead: 'É um terminal de verdade: se roda no shell, roda aqui. Com os hooks do monitor, o termhub acompanha cada agente por você.',
      steps: [
        { title: 'Claude Code, Codex, Cursor, Gemini…', text: 'Sem plugin para instalar nem integração para esperar. Cole imagens e arraste arquivos direto no terminal.' },
        { title: 'Um ponto quando é a sua vez', text: 'A tab ganha um ponto quando o agente termina ou para esperando você, e a home lista tudo o que aguarda resposta, agrupado por máquina.' },
        { title: 'Perguntas e permissões viram cards', text: 'No Claude Code e no Codex, a pergunta do agente chega como um card com as opções, e o pedido de permissão mostra o que você está aprovando. Responda sem abrir o terminal.' },
      ],
    },
    chat: {
      title: 'Um chat que opera suas máquinas',
      lead: 'Pergunte o que está rodando, peça para abrir uma tab, responder a um agente ou criar um card. O chat roda numa máquina sua, com a sua conta de IA.',
      steps: [
        { title: 'Nada acontece sem o seu ok', text: 'Digitar num terminal, rodar um comando ou aprovar uma permissão vira um card de confirmação. Cada aprovação vale uma vez.' },
        { title: 'Fale em vez de digitar', text: 'Mande mensagens de voz e áudios: a transcrição roda no seu servidor e o chat age a partir do que você disse.' },
        { title: 'A resposta pronta, a um toque', text: 'Quando um agente pergunta algo, o chat propõe a resposta e você envia com um toque, ou escreve a sua.' },
        { title: 'Ele volta quando o agente termina', text: 'Peça para acompanhar uma tab: o chat vigia o agente e chama você quando ele termina, trava ou precisa de uma resposta.' },
      ],
    },
    bolso: {
      title: 'Seus agentes no bolso',
      lead: 'O app para iPhone, iPad e Android leva o chat, as perguntas e as aprovações para onde você estiver. Em beta.',
      steps: [
        { title: 'Responda e aprove de qualquer lugar', text: 'As perguntas dos agentes e os cards de confirmação chegam no app. Aprovar pede o seu PIN, e o aparelho só entra depois que você o libera na web.' },
        { title: 'Um aviso quando é a sua vez', text: 'Push no celular quando um agente para esperando você ou quando um acompanhamento termina.' },
        { title: 'Avisos no WhatsApp', text: 'Em acesso antecipado: ligue o seu servidor Evolution API e os avisos de "precisa de você" e "concluído" chegam também no WhatsApp.' },
      ],
    },
    board: {
      title: 'Cards que viram pull requests',
      lead: 'Marque um card como automático e o termhub põe um agente para trabalhar nele, numa branch própria, até onde o projeto deixar.',
      steps: [
        { title: 'Um agente por card', text: 'Cada card automático vira uma execução numa worktree própria, com a conta de IA do projeto. Hoje com o Claude Code.' },
        { title: 'PR, CI e merge', text: 'O agente abre o PR, corrige o CI vermelho e mescla quando o nível de autonomia do projeto permite: só PR, merge com CI verde ou deploy.' },
        { title: 'Com trava', text: 'As execuções automáticas não fazem push fora da própria branch, não publicam pacotes e não leem credenciais.' },
        { title: 'Ele avisa quando algo empaca', text: 'O vigia do projeto percebe um PR verde parado, a fila travada ou uma máquina offline e avisa você no chat.' },
      ],
    },
    memoria: {
      title: 'Ele lembra o que você já decidiu',
      lead: 'Cada resposta que você dá a um agente vira memória. Da próxima vez, ele consulta antes de perguntar de novo.',
      steps: [
        { title: 'Suas decisões, guardadas', text: 'Respostas a perguntas, mensagens do chat e notas viram uma memória pesquisável por projeto.' },
        { title: 'Um perfil que vale para todos os projetos', text: 'Marque uma resposta como "vale para todos os projetos" e ela vira regra sua: projetos novos já nascem sabendo.' },
        { title: 'Terminal global por MCP', text: 'Conecte o seu Claude Code ao termhub com um token de API: uma sessão lê telas, abre tabs e move cards em todas as suas máquinas.' },
      ],
    },
    comece: {
      title: 'Comece em três passos',
      lead: 'Rode na sua rede com um docker compose, ou entre no beta do termhub Cloud e pule o servidor.',
      steps: [],
    },
    times: {
      title: 'E para o seu time',
      lead: 'Numa organização, colaboradores abrem chamados num portal, a IA classifica a gravidade e agentes corrigem o código até o PR ou até a produção, com quem aprova no controle.',
      steps: [],
      early: true,
    },
    'fim-individual': {
      title: 'Pronto para começar?',
      lead: 'Entre no beta gratuito do termhub Cloud ou rode na sua rede. É open source (MIT).',
      steps: [],
    },
    fluxo: {
      title: 'Do chamado ao deploy',
      lead: 'O caminho de um chamado, do relato do colaborador à correção em produção. Cada etapa mostra em que ponto está hoje.',
      steps: [],
      early: true,
    },
    aprovacao: {
      title: 'Quem aprova decide, até do celular',
      lead: 'Chamados de gravidade média e crítica param no PR. A decisão fica com quem aprova, na web ou no app.',
      steps: [
        { title: 'Um painel com todos os chamados', text: 'Gravidade, projeto, status, PR e CI de cada chamado da organização, atualizados ao vivo.' },
        { title: 'Aprovar com PIN, no celular', text: 'O aprovador abre o chamado no app e aprova com o PIN. O merge segue o nível de autonomia do projeto até o deploy.' },
        { title: 'Um aviso quando um chamado espera', text: 'Admins e aprovadores recebem um push quando um chamado chega ao PR e aguarda decisão.' },
        { title: 'Recusa com motivo', text: 'Recusar fecha o PR e o chamado, e o colaborador vê o motivo no portal.' },
      ],
      early: true,
    },
    autonomia: {
      title: 'Autonomia por projeto, com trava',
      lead: 'Você decide até onde os agentes vão em cada projeto, e o termhub segura o resto.',
      steps: [
        { title: 'Três níveis', text: 'Só PR, merge com CI verde ou deploy, escolhidos por projeto. Caminhos protegidos sempre esperam uma pessoa.' },
        { title: 'Trava dura nas execuções', text: 'Sem push fora da própria branch, sem publicar pacotes, sem ler credenciais. Hoje as execuções automáticas usam o Claude Code.' },
        { title: 'Um vigia que não dorme', text: 'PR verde parado, CI da main vermelho, fila sem andar ou máquina offline viram um alerta para a pessoa certa.' },
      ],
    },
    orgs: {
      title: 'Organizações com governança',
      lead: 'Uma conta da empresa, separada das contas pessoais, com papéis, domínios e contas próprias.',
      steps: [],
      early: true,
    },
    ti: {
      title: 'Nas suas máquinas, aprovado pelo TI',
      lead: 'Os agentes rodam nas máquinas da sua empresa, e o termhub não abre porta nenhuma nelas.',
      steps: [
        { title: 'Só saída pela 443', text: 'O agente disca para o servidor por WebSocket com TLS. Sem SSH, sem VPN, sem regra de entrada no firewall.' },
        { title: 'Lista fechada de operações', text: 'O servidor não manda comandos soltos: só operações de uma lista fixa, validadas nas duas pontas.' },
        { title: 'Revogação na hora', text: 'Trocar o token de uma máquina, de uma API ou de um celular derruba o acesso imediatamente.' },
        { title: 'Open source, no seu servidor', text: 'O termhub é MIT: rode no servidor da empresa e audite o código no GitHub.' },
      ],
    },
    'dia-a-dia': {
      title: 'E o dia a dia de quem desenvolve',
      lead: 'Tudo o que um dev usa sozinho também vale para o time.',
      steps: [
        { title: 'Terminais que não morrem', text: 'Cada tab é uma sessão tmux nas máquinas do time, acessível do navegador e do celular.' },
        { title: 'Qualquer agente', text: 'Claude Code, Codex, Cursor, Gemini ou outra CLI, com o estado de cada um à vista.' },
        { title: 'Um chat que opera as máquinas', text: 'Perguntas, permissões e acompanhamentos num só lugar, com confirmação a cada ação.' },
      ],
    },
    'fim-empresa': {
      title: 'Vamos conversar sobre o suporte da sua empresa',
      lead: 'Estamos abrindo para as primeiras empresas: o portal, a triagem e o painel de chamados já funcionam em acesso antecipado.',
      steps: [],
    },
  } as Record<ChapterId, ChapterCopy>,
  endings: {
    install: 'Instalar na minha rede',
    to_empresa: 'Vai usar com o time? Veja o caminho para empresas',
    to_individual: 'Vai usar sozinho? Veja o caminho individual',
    contact: 'Falar com a gente',
    security: 'Segurança para o time de TI',
    enterprise: 'Ver a página para empresas',
    times_cta: 'Ver o caminho para empresas',
  },
  vis: {
    tree: { machines: 'Máquinas', projects: 'Projetos', tabs: 'Tabs', online: 'online' },
    states: { working: 'trabalhando', waiting: 'esperando você', done: 'pronto' },
    question: { title: 'Qual banco usar nos testes?', options: ['Postgres em container', 'SQLite em memória'], permission: 'Permitir', permission_cmd: 'npm test', deny: 'Negar' },
    chat: {
      ask: 'o que está rodando no jarvis?',
      answer: 'Três tabs: o agente do meu-app está esperando você, o server está no ar e o build terminou.',
      voice: '"responde que pode usar o Postgres"',
      confirm: 'Enviar para meu-app › tab 1: "pode usar o Postgres"',
      confirm_ok: 'Confirmar',
      confirm_no: 'Recusar',
      suggested: 'Resposta sugerida',
      send: 'Enviar',
      watch: 'Acompanhando meu-app › tab 1. Aviso quando terminar.',
      watch_done: 'meu-app › tab 1 terminou: PR #42 aberto, CI verde.',
    },
    phone: { push: 'meu-app está esperando você', approve: 'Aprovar com PIN', whatsapp: 'termhub: PR #42 do meu-app pronto para revisão' },
    board: { auto: 'automático', merged: 'mesclado', levels: ['Só PR', 'Merge com CI verde', 'Deploy'], alert: 'PR #42 verde e parado há 2 h', guard_push: 'push fora da branch da execução', guard_publish: 'publicar pacotes' },
    memory: {
      search: 'buscando na memória: "gerenciador de pacotes"',
      items: [
        { q: 'Qual gerenciador de pacotes?', a: 'pnpm', scope: 'todos os projetos' },
        { q: 'Mesclar PRs sem perguntar?', a: 'Sim, com CI verde', scope: 'meu-app' },
        { q: 'Idioma dos commits?', a: 'inglês', scope: 'todos os projetos' },
      ],
    },
    ticket: {
      title: 'Erro ao exportar relatório',
      app: 'portal-financeiro',
      severity: 'gravidade',
      levels: ['baixa', 'média', 'crítica'],
      approve: 'Aprovar',
      refuse: 'Recusar',
      production: 'em produção',
      dashboard: 'Chamados',
      others: ['Login lento no app', 'Falha no pagamento'],
    },
    network: { client: 'Navegador e celular', server: 'termhub', machine: 'Máquina com o agente', out: 'saída 443', closed: 'nenhuma porta aberta' },
  },
};

export type StoryCopy = typeof pt;

const en: StoryCopy = {
  opening: {
    question: 'How will you use termhub?',
    individual: 'On my own, on my machines',
    individual_hint: 'Your terminals and agents, from anywhere',
    empresa: 'With my team or company',
    empresa_hint: 'Tickets, approvals and governance',
    all: 'see everything',
    agent_q: 'Which agent do you use?',
    team_q: 'How many people on the team?',
    start: 'Start the story',
    agents: { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini', outro: 'Other' },
  },
  nav: {
    path_label: 'Path',
    change: 'change',
    menu_label: 'Choose the path of the story',
    rail_label: 'Chapters',
    paths: { individual: 'On my own', empresa: 'Team or company', tudo: 'Everything' },
  },
  early: 'Early access',
  chapter_label: 'Chapter',
  chapters: {
    terminais: {
      title: 'Terminals that never die',
      lead: 'Every tab is a tmux session on your machine. Close the browser, switch computers, come back tomorrow: the shell is where you left it.',
      steps: [
        { title: 'A session that survives everything', text: 'The termhub agent connects the machine over an outbound connection, with no open port and no SSH to set up. Every tab keeps running when you close the browser tab.' },
        { title: 'Machines › Projects › Tabs', text: 'Organize by project, with the right folder on each machine, and open as many tabs as you need. ⌘T opens another, ⌘1..9 switches.' },
        { title: 'Hardware and simulator on the same screen', text: 'CPU, memory, disks and processes of every machine, refreshed every 5 seconds. On a Mac, the iOS Simulator shows up on screen, with touch and keyboard.' },
      ],
    },
    agentes: {
      title: 'Any agent, and you know when it needs you',
      lead: 'It is a real terminal: if it runs in a shell, it runs here. With the monitor hooks, termhub keeps an eye on every agent for you.',
      steps: [
        { title: 'Claude Code, Codex, Cursor, Gemini…', text: 'No plugin to install, no integration to wait for. Paste images and drop files straight into the terminal.' },
        { title: 'A dot when it is your turn', text: 'The tab gets a dot when the agent finishes or stops waiting for you, and the home page lists everything waiting for an answer, grouped by machine.' },
        { title: 'Questions and permissions become cards', text: 'In Claude Code and Codex, the agent’s question arrives as a card with its options, and a permission request shows what you are approving. Answer without opening the terminal.' },
      ],
    },
    chat: {
      title: 'A chat that runs your machines',
      lead: 'Ask what is running, have it open a tab, answer an agent or create a card. The chat runs on a machine of yours, with your own AI account.',
      steps: [
        { title: 'Nothing happens without your ok', text: 'Typing into a terminal, running a command or approving a permission becomes a confirmation card. Each approval is good once.' },
        { title: 'Talk instead of typing', text: 'Send voice messages and audio: transcription runs on your server and the chat acts on what you said.' },
        { title: 'The answer ready, one tap away', text: 'When an agent asks something, the chat proposes the answer and you send it with one tap, or write your own.' },
        { title: 'It comes back when the agent is done', text: 'Ask it to follow a tab: the chat watches the agent and calls you when it finishes, gets stuck or needs an answer.' },
      ],
    },
    bolso: {
      title: 'Your agents in your pocket',
      lead: 'The iPhone, iPad and Android app takes the chat, the questions and the approvals wherever you are. In beta.',
      steps: [
        { title: 'Answer and approve from anywhere', text: 'Agents’ questions and confirmation cards reach the app. Approving asks for your PIN, and a phone only gets in after you allow it on the web.' },
        { title: 'A notice when it is your turn', text: 'A push on your phone when an agent stops waiting for you or a follow-up finishes.' },
        { title: 'Notices on WhatsApp', text: 'In early access: connect your Evolution API server and the "needs you" and "done" notices reach WhatsApp too.' },
      ],
    },
    board: {
      title: 'Cards that become pull requests',
      lead: 'Mark a card as automatic and termhub puts an agent to work on it, in its own branch, as far as the project allows.',
      steps: [
        { title: 'One agent per card', text: 'Every automatic card becomes a run in its own worktree, with the project’s AI account. Claude Code today.' },
        { title: 'PR, CI and merge', text: 'The agent opens the PR, fixes red CI and merges when the project’s autonomy level allows: PR only, merge on green CI, or deploy.' },
        { title: 'With a hard lock', text: 'Automatic runs never push outside their own branch, never publish packages and never read credentials.' },
        { title: 'It tells you when something stalls', text: 'The project watcher notices a green PR left unmerged, a stuck queue or a machine offline and tells you in the chat.' },
      ],
    },
    memoria: {
      title: 'It remembers what you already decided',
      lead: 'Every answer you give an agent becomes memory. Next time, it looks it up before asking again.',
      steps: [
        { title: 'Your decisions, kept', text: 'Answers to questions, chat messages and notes become a searchable memory per project.' },
        { title: 'A profile that holds for every project', text: 'Mark an answer as "holds for every project" and it becomes your rule: new projects already know it.' },
        { title: 'A global terminal over MCP', text: 'Connect your own Claude Code to termhub with an API token: one session reads screens, opens tabs and moves cards across all your machines.' },
      ],
    },
    comece: {
      title: 'Start in three steps',
      lead: 'Run it on your network with one docker compose, or join the termhub Cloud beta and skip the server.',
      steps: [],
    },
    times: {
      title: 'And for your team',
      lead: 'In an organization, employees open tickets in a portal, AI rates the severity and agents fix the code up to the PR or all the way to production, with approvers in control.',
      steps: [],
      early: true,
    },
    'fim-individual': {
      title: 'Ready to start?',
      lead: 'Join the free termhub Cloud beta or run it on your network. It is open source (MIT).',
      steps: [],
    },
    fluxo: {
      title: 'From ticket to deploy',
      lead: 'The path of a ticket, from the employee’s report to the fix in production. Each step shows where it stands today.',
      steps: [],
      early: true,
    },
    aprovacao: {
      title: 'Approvers decide, even from their phone',
      lead: 'Medium and critical tickets stop at the PR. The decision belongs to the approver, on the web or in the app.',
      steps: [
        { title: 'One dashboard with every ticket', text: 'Severity, project, status, PR and CI of every ticket of the organization, updated live.' },
        { title: 'Approve with a PIN, on the phone', text: 'The approver opens the ticket in the app and approves with the PIN. The merge follows the project’s autonomy level up to the deploy.' },
        { title: 'A notice when a ticket waits', text: 'Admins and approvers get a push when a ticket reaches the PR and awaits a decision.' },
        { title: 'Refusal with a reason', text: 'Refusing closes the PR and the ticket, and the employee sees the reason in the portal.' },
      ],
      early: true,
    },
    autonomia: {
      title: 'Autonomy per project, with a lock',
      lead: 'You decide how far agents go in each project, and termhub holds back the rest.',
      steps: [
        { title: 'Three levels', text: 'PR only, merge on green CI, or deploy, chosen per project. Protected paths always wait for a person.' },
        { title: 'A hard lock on runs', text: 'No push outside their own branch, no publishing packages, no reading credentials. Automatic runs use Claude Code today.' },
        { title: 'A watcher that never sleeps', text: 'A green PR left unmerged, a red main branch, a queue that does not move or a machine offline become an alert for the right person.' },
      ],
    },
    orgs: {
      title: 'Organizations with governance',
      lead: 'A company account, apart from personal accounts, with its own roles, domains and accounts.',
      steps: [],
      early: true,
    },
    ti: {
      title: 'On your machines, approved by IT',
      lead: 'Agents run on your company’s machines, and termhub opens no port on them.',
      steps: [
        { title: 'Outbound 443 only', text: 'The agent dials the server over a TLS WebSocket. No SSH, no VPN, no inbound firewall rule.' },
        { title: 'A closed list of operations', text: 'The server never sends free-form commands: only operations from a fixed list, validated on both ends.' },
        { title: 'Instant revocation', text: 'Rotating the token of a machine, an API or a phone cuts its access right away.' },
        { title: 'Open source, on your server', text: 'termhub is MIT: run it on the company’s server and audit the code on GitHub.' },
      ],
    },
    'dia-a-dia': {
      title: 'And the developers’ day to day',
      lead: 'Everything a developer uses alone works for the team too.',
      steps: [
        { title: 'Terminals that never die', text: 'Every tab is a tmux session on the team’s machines, reachable from the browser and the phone.' },
        { title: 'Any agent', text: 'Claude Code, Codex, Cursor, Gemini or any other CLI, with the state of each one in sight.' },
        { title: 'A chat that runs the machines', text: 'Questions, permissions and follow-ups in one place, with a confirmation for every action.' },
      ],
    },
    'fim-empresa': {
      title: 'Let’s talk about your company’s support',
      lead: 'We are opening to the first companies: the portal, the triage and the ticket dashboard already work in early access.',
      steps: [],
    },
  },
  endings: {
    install: 'Install on my network',
    to_empresa: 'Using it with a team? See the company path',
    to_individual: 'Using it on your own? See the individual path',
    contact: 'Talk to us',
    security: 'Security for your IT team',
    enterprise: 'See the company page',
    times_cta: 'See the company path',
  },
  vis: {
    tree: { machines: 'Machines', projects: 'Projects', tabs: 'Tabs', online: 'online' },
    states: { working: 'working', waiting: 'waiting for you', done: 'done' },
    question: { title: 'Which database for the tests?', options: ['Postgres in a container', 'In-memory SQLite'], permission: 'Allow', permission_cmd: 'npm test', deny: 'Deny' },
    chat: {
      ask: 'what is running on jarvis?',
      answer: 'Three tabs: the my-app agent is waiting for you, the server is up and the build finished.',
      voice: '"tell it Postgres is fine"',
      confirm: 'Send to my-app › tab 1: "Postgres is fine"',
      confirm_ok: 'Confirm',
      confirm_no: 'Refuse',
      suggested: 'Suggested reply',
      send: 'Send',
      watch: 'Following my-app › tab 1. I will tell you when it is done.',
      watch_done: 'my-app › tab 1 is done: PR #42 open, CI green.',
    },
    phone: { push: 'my-app is waiting for you', approve: 'Approve with PIN', whatsapp: 'termhub: my-app PR #42 ready for review' },
    board: { auto: 'automatic', merged: 'merged', levels: ['PR only', 'Merge on green CI', 'Deploy'], alert: 'PR #42 green and idle for 2 h', guard_push: 'push outside the run’s branch', guard_publish: 'publishing packages' },
    memory: {
      search: 'searching memory: "package manager"',
      items: [
        { q: 'Which package manager?', a: 'pnpm', scope: 'every project' },
        { q: 'Merge PRs without asking?', a: 'Yes, on green CI', scope: 'my-app' },
        { q: 'Commit message language?', a: 'English', scope: 'every project' },
      ],
    },
    ticket: {
      title: 'Error exporting the report',
      app: 'finance-portal',
      severity: 'severity',
      levels: ['low', 'medium', 'critical'],
      approve: 'Approve',
      refuse: 'Refuse',
      production: 'in production',
      dashboard: 'Tickets',
      others: ['Slow login in the app', 'Payment failure'],
    },
    network: { client: 'Browser and phone', server: 'termhub', machine: 'Machine with the agent', out: 'outbound 443', closed: 'no open port' },
  },
};

const es: StoryCopy = {
  opening: {
    question: '¿Cómo vas a usar termhub?',
    individual: 'Solo, en mis máquinas',
    individual_hint: 'Tus terminales y agentes, desde cualquier lugar',
    empresa: 'Con mi equipo o empresa',
    empresa_hint: 'Tickets, aprobación y gobernanza',
    all: 'ver todo',
    agent_q: '¿Qué agente usas?',
    team_q: '¿Cuántas personas en el equipo?',
    start: 'Empezar la historia',
    agents: { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', gemini: 'Gemini', outro: 'Otro' },
  },
  nav: {
    path_label: 'Camino',
    change: 'cambiar',
    menu_label: 'Elige el camino de la historia',
    rail_label: 'Capítulos',
    paths: { individual: 'Solo', empresa: 'Equipo o empresa', tudo: 'Todo' },
  },
  early: 'Acceso anticipado',
  chapter_label: 'Capítulo',
  chapters: {
    terminais: {
      title: 'Terminales que no mueren',
      lead: 'Cada pestaña es una sesión tmux en tu máquina. Cierra el navegador, cambia de computadora, vuelve mañana: el shell está donde lo dejaste.',
      steps: [
        { title: 'Una sesión que sobrevive a todo', text: 'El agente de termhub conecta la máquina con una conexión de salida, sin abrir puertos ni configurar SSH. Cada pestaña sigue corriendo cuando cierras el navegador.' },
        { title: 'Máquinas › Proyectos › Pestañas', text: 'Organiza por proyecto, con la carpeta correcta en cada máquina, y abre todas las pestañas que necesites. ⌘T abre otra, ⌘1..9 alterna.' },
        { title: 'Hardware y simulador en la misma pantalla', text: 'CPU, memoria, discos y procesos de cada máquina, actualizados cada 5 segundos. En el Mac, el Simulador de iOS aparece en pantalla, con toque y teclado.' },
      ],
    },
    agentes: {
      title: 'Cualquier agente, y sabes cuándo te necesita',
      lead: 'Es una terminal de verdad: si corre en el shell, corre aquí. Con los hooks del monitor, termhub sigue a cada agente por ti.',
      steps: [
        { title: 'Claude Code, Codex, Cursor, Gemini…', text: 'Sin plugin que instalar ni integración que esperar. Pega imágenes y arrastra archivos directo a la terminal.' },
        { title: 'Un punto cuando es tu turno', text: 'La pestaña recibe un punto cuando el agente termina o se detiene esperándote, y la página de inicio lista todo lo que espera respuesta, agrupado por máquina.' },
        { title: 'Preguntas y permisos se vuelven tarjetas', text: 'En Claude Code y Codex, la pregunta del agente llega como una tarjeta con sus opciones, y el pedido de permiso muestra lo que estás aprobando. Responde sin abrir la terminal.' },
      ],
    },
    chat: {
      title: 'Un chat que opera tus máquinas',
      lead: 'Pregunta qué está corriendo, pide abrir una pestaña, responder a un agente o crear una tarjeta. El chat corre en una máquina tuya, con tu propia cuenta de IA.',
      steps: [
        { title: 'Nada pasa sin tu ok', text: 'Escribir en una terminal, ejecutar un comando o aprobar un permiso se vuelve una tarjeta de confirmación. Cada aprobación vale una vez.' },
        { title: 'Habla en vez de escribir', text: 'Envía mensajes de voz y audios: la transcripción corre en tu servidor y el chat actúa a partir de lo que dijiste.' },
        { title: 'La respuesta lista, a un toque', text: 'Cuando un agente pregunta algo, el chat propone la respuesta y la envías con un toque, o escribes la tuya.' },
        { title: 'Vuelve cuando el agente termina', text: 'Pide que siga una pestaña: el chat vigila al agente y te llama cuando termina, se traba o necesita una respuesta.' },
      ],
    },
    bolso: {
      title: 'Tus agentes en el bolsillo',
      lead: 'La app para iPhone, iPad y Android lleva el chat, las preguntas y las aprobaciones a donde estés. En beta.',
      steps: [
        { title: 'Responde y aprueba desde cualquier lugar', text: 'Las preguntas de los agentes y las tarjetas de confirmación llegan a la app. Aprobar pide tu PIN, y el teléfono solo entra después de que lo autorizas en la web.' },
        { title: 'Un aviso cuando es tu turno', text: 'Push en el teléfono cuando un agente se detiene esperándote o cuando un seguimiento termina.' },
        { title: 'Avisos en WhatsApp', text: 'En acceso anticipado: conecta tu servidor Evolution API y los avisos de "te necesita" y "terminado" llegan también a WhatsApp.' },
      ],
    },
    board: {
      title: 'Tarjetas que se vuelven pull requests',
      lead: 'Marca una tarjeta como automática y termhub pone un agente a trabajar en ella, en su propia rama, hasta donde el proyecto lo permita.',
      steps: [
        { title: 'Un agente por tarjeta', text: 'Cada tarjeta automática se vuelve una ejecución en su propio worktree, con la cuenta de IA del proyecto. Hoy con Claude Code.' },
        { title: 'PR, CI y merge', text: 'El agente abre el PR, corrige el CI en rojo y hace merge cuando el nivel de autonomía del proyecto lo permite: solo PR, merge con CI verde o deploy.' },
        { title: 'Con traba', text: 'Las ejecuciones automáticas no hacen push fuera de su propia rama, no publican paquetes y no leen credenciales.' },
        { title: 'Avisa cuando algo se atasca', text: 'El vigía del proyecto nota un PR verde parado, la cola trabada o una máquina offline y te avisa en el chat.' },
      ],
    },
    memoria: {
      title: 'Recuerda lo que ya decidiste',
      lead: 'Cada respuesta que das a un agente se vuelve memoria. La próxima vez, la consulta antes de volver a preguntar.',
      steps: [
        { title: 'Tus decisiones, guardadas', text: 'Respuestas a preguntas, mensajes del chat y notas se vuelven una memoria consultable por proyecto.' },
        { title: 'Un perfil que vale para todos los proyectos', text: 'Marca una respuesta como "vale para todos los proyectos" y se vuelve tu regla: los proyectos nuevos ya nacen sabiéndola.' },
        { title: 'Terminal global por MCP', text: 'Conecta tu propio Claude Code a termhub con un token de API: una sesión lee pantallas, abre pestañas y mueve tarjetas en todas tus máquinas.' },
      ],
    },
    comece: {
      title: 'Empieza en tres pasos',
      lead: 'Córrelo en tu red con un docker compose, o entra en la beta de termhub Cloud y sáltate el servidor.',
      steps: [],
    },
    times: {
      title: 'Y para tu equipo',
      lead: 'En una organización, los colaboradores abren tickets en un portal, la IA clasifica la gravedad y los agentes corrigen el código hasta el PR o hasta producción, con quien aprueba al mando.',
      steps: [],
      early: true,
    },
    'fim-individual': {
      title: '¿Listo para empezar?',
      lead: 'Entra en la beta gratuita de termhub Cloud o córrelo en tu red. Es open source (MIT).',
      steps: [],
    },
    fluxo: {
      title: 'Del ticket al deploy',
      lead: 'El camino de un ticket, del reporte del colaborador a la corrección en producción. Cada etapa muestra en qué punto está hoy.',
      steps: [],
      early: true,
    },
    aprovacao: {
      title: 'Quien aprueba decide, incluso desde el teléfono',
      lead: 'Los tickets de gravedad media y crítica se detienen en el PR. La decisión es de quien aprueba, en la web o en la app.',
      steps: [
        { title: 'Un panel con todos los tickets', text: 'Gravedad, proyecto, estado, PR y CI de cada ticket de la organización, actualizados en vivo.' },
        { title: 'Aprobar con PIN, en el teléfono', text: 'Quien aprueba abre el ticket en la app y aprueba con el PIN. El merge sigue el nivel de autonomía del proyecto hasta el deploy.' },
        { title: 'Un aviso cuando un ticket espera', text: 'Admins y aprobadores reciben un push cuando un ticket llega al PR y espera una decisión.' },
        { title: 'Rechazo con motivo', text: 'Rechazar cierra el PR y el ticket, y el colaborador ve el motivo en el portal.' },
      ],
      early: true,
    },
    autonomia: {
      title: 'Autonomía por proyecto, con traba',
      lead: 'Tú decides hasta dónde llegan los agentes en cada proyecto, y termhub frena el resto.',
      steps: [
        { title: 'Tres niveles', text: 'Solo PR, merge con CI verde o deploy, elegidos por proyecto. Las rutas protegidas siempre esperan a una persona.' },
        { title: 'Traba dura en las ejecuciones', text: 'Sin push fuera de su propia rama, sin publicar paquetes, sin leer credenciales. Hoy las ejecuciones automáticas usan Claude Code.' },
        { title: 'Un vigía que no duerme', text: 'Un PR verde parado, el CI de main en rojo, una cola que no avanza o una máquina offline se vuelven una alerta para la persona correcta.' },
      ],
    },
    orgs: {
      title: 'Organizaciones con gobernanza',
      lead: 'Una cuenta de la empresa, separada de las cuentas personales, con sus propios roles, dominios y cuentas.',
      steps: [],
      early: true,
    },
    ti: {
      title: 'En tus máquinas, aprobado por TI',
      lead: 'Los agentes corren en las máquinas de tu empresa, y termhub no abre ningún puerto en ellas.',
      steps: [
        { title: 'Solo salida por el 443', text: 'El agente se conecta al servidor por WebSocket con TLS. Sin SSH, sin VPN, sin reglas de entrada en el firewall.' },
        { title: 'Lista cerrada de operaciones', text: 'El servidor no envía comandos sueltos: solo operaciones de una lista fija, validadas en ambos extremos.' },
        { title: 'Revocación al instante', text: 'Cambiar el token de una máquina, una API o un teléfono corta el acceso de inmediato.' },
        { title: 'Open source, en tu servidor', text: 'termhub es MIT: córrelo en el servidor de la empresa y audita el código en GitHub.' },
      ],
    },
    'dia-a-dia': {
      title: 'Y el día a día de quien desarrolla',
      lead: 'Todo lo que un dev usa solo también sirve para el equipo.',
      steps: [
        { title: 'Terminales que no mueren', text: 'Cada pestaña es una sesión tmux en las máquinas del equipo, accesible desde el navegador y el teléfono.' },
        { title: 'Cualquier agente', text: 'Claude Code, Codex, Cursor, Gemini u otra CLI, con el estado de cada uno a la vista.' },
        { title: 'Un chat que opera las máquinas', text: 'Preguntas, permisos y seguimientos en un solo lugar, con confirmación en cada acción.' },
      ],
    },
    'fim-empresa': {
      title: 'Hablemos del soporte de tu empresa',
      lead: 'Estamos abriendo para las primeras empresas: el portal, la clasificación y el panel de tickets ya funcionan en acceso anticipado.',
      steps: [],
    },
  },
  endings: {
    install: 'Instalar en mi red',
    to_empresa: '¿Lo usarás con tu equipo? Ve el camino para empresas',
    to_individual: '¿Lo usarás solo? Ve el camino individual',
    contact: 'Hablar con nosotros',
    security: 'Seguridad para tu equipo de TI',
    enterprise: 'Ver la página para empresas',
    times_cta: 'Ver el camino para empresas',
  },
  vis: {
    tree: { machines: 'Máquinas', projects: 'Proyectos', tabs: 'Pestañas', online: 'online' },
    states: { working: 'trabajando', waiting: 'esperándote', done: 'listo' },
    question: { title: '¿Qué base usar en los tests?', options: ['Postgres en contenedor', 'SQLite en memoria'], permission: 'Permitir', permission_cmd: 'npm test', deny: 'Denegar' },
    chat: {
      ask: '¿qué está corriendo en jarvis?',
      answer: 'Tres pestañas: el agente de mi-app te está esperando, el server está arriba y el build terminó.',
      voice: '"respóndele que puede usar Postgres"',
      confirm: 'Enviar a mi-app › pestaña 1: "puedes usar Postgres"',
      confirm_ok: 'Confirmar',
      confirm_no: 'Rechazar',
      suggested: 'Respuesta sugerida',
      send: 'Enviar',
      watch: 'Siguiendo mi-app › pestaña 1. Te aviso cuando termine.',
      watch_done: 'mi-app › pestaña 1 terminó: PR #42 abierto, CI verde.',
    },
    phone: { push: 'mi-app te está esperando', approve: 'Aprobar con PIN', whatsapp: 'termhub: PR #42 de mi-app listo para revisión' },
    board: { auto: 'automático', merged: 'mergeado', levels: ['Solo PR', 'Merge con CI verde', 'Deploy'], alert: 'PR #42 verde y parado hace 2 h', guard_push: 'push fuera de la rama de la ejecución', guard_publish: 'publicar paquetes' },
    memory: {
      search: 'buscando en la memoria: "gestor de paquetes"',
      items: [
        { q: '¿Qué gestor de paquetes?', a: 'pnpm', scope: 'todos los proyectos' },
        { q: '¿Hacer merge sin preguntar?', a: 'Sí, con CI verde', scope: 'mi-app' },
        { q: '¿Idioma de los commits?', a: 'inglés', scope: 'todos los proyectos' },
      ],
    },
    ticket: {
      title: 'Error al exportar el informe',
      app: 'portal-financiero',
      severity: 'gravedad',
      levels: ['baja', 'media', 'crítica'],
      approve: 'Aprobar',
      refuse: 'Rechazar',
      production: 'en producción',
      dashboard: 'Tickets',
      others: ['Login lento en la app', 'Falla en el pago'],
    },
    network: { client: 'Navegador y teléfono', server: 'termhub', machine: 'Máquina con el agente', out: 'salida 443', closed: 'ningún puerto abierto' },
  },
};

export const STORY_COPY: Record<Lang, StoryCopy> = { pt, en, es };
