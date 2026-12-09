import type { Lang } from '../i18n';

/**
 * Copy of /enterprise (TER-1268): termhub for companies — organizations plus a support portal whose
 * tickets an AI triages and fixes. Kept apart from i18n.ts because only this page reads it.
 *
 * Every claim follows the board (epic TER-1234): what shipped is `live`, what shipped behind a
 * feature flag is `early` (organizations TER-1247, portal TER-1248, pipeline TER-1249, dashboard
 * TER-1250, all behind the `organizations` flag), and what is still being built is `building`. Move a
 * step's status only when its card ships; never describe a `building` item as available.
 */

export type Status = 'live' | 'early' | 'building';

export const TEAM_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'] as const;
export type TeamSize = (typeof TEAM_SIZES)[number];

const pt = {
  meta: {
    title: 'termhub para empresas — suporte com correção automática',
    description:
      'Organizações com papéis e contas próprias, e um portal de suporte onde cada chamado é triado pela IA e corrigido por agentes até o PR ou até a produção. Em acesso antecipado.',
  },
  back: 'termhub',
  nav: { flow: 'Como funciona', org: 'Organizações', status: 'O que já existe', contact: 'Contato' },
  status: { live: 'Disponível', early: 'Acesso antecipado', building: 'Em construção' },
  hero: {
    badge: 'para empresas · acesso antecipado',
    title_a: 'Do chamado do colaborador ao deploy, ',
    title_b: 'com agentes de IA e com quem aprova',
    lead:
      'Uma organização no termhub reúne seu time, seus repositórios e suas contas de IA. Colaboradores abrem chamados num portal; a IA classifica a gravidade, agentes corrigem o código e as mudanças vão até a produção ou param no PR esperando quem aprova.',
    cta: 'Falar com a gente',
    security: 'Segurança para o time de TI',
    setup: 'Já tenho acesso: configurar a organização',
    hint: 'Estamos abrindo para as primeiras empresas: o portal, a triagem e o painel de chamados já funcionam em acesso antecipado.',
  },
  flow: {
    title: 'Como funciona',
    lead: 'O caminho de um chamado, do relato à correção em produção. Cada etapa mostra em que ponto está hoje.',
    steps: [
      {
        title: 'O colaborador abre o chamado',
        text: 'Num portal só da sua organização: título, descrição, prints, vídeos, áudios e arquivos, e o aplicativo que tem o problema. Ele acompanha o status dos próprios chamados, e só deles.',
        status: 'early' as Status,
      },
      {
        title: 'A IA classifica a gravidade',
        text: 'Cada chamado vira um card de bug no projeto certo, com uma gravidade (baixa, média ou crítica) e a justificativa. O admin ajusta as regras.',
        status: 'early' as Status,
      },
      {
        title: 'Um agente corrige o código',
        text: 'O agente trabalha no repositório da organização, com as contas de IA e o GitHub dela, numa branch própria, e abre o PR com o CI rodando.',
        status: 'early' as Status,
      },
      {
        title: 'Baixa vai sozinha; média e crítica esperam',
        text: 'Um chamado de gravidade baixa segue até onde o nível de autonomia do projeto deixa, inclusive o deploy. Média e crítica param no PR, esperando aprovação.',
        status: 'early' as Status,
      },
      {
        title: 'Quem aprova decide no painel',
        text: 'Um painel com os chamados da organização: gravidade, projeto, status, PR e CI. Aprovar libera o merge do PR, que segue o nível de autonomia do projeto até o deploy; recusar fecha o PR e o chamado com o motivo, e o colaborador vê o resultado no portal.',
        status: 'early' as Status,
      },
    ],
  },
  org: {
    title: 'Organizações com governança',
    lead: 'A base de tudo já existe e está em acesso antecipado: uma conta da empresa, separada das contas pessoais.',
    items: [
      { title: 'Membros pelo domínio', text: 'Só e-mails dos domínios da organização entram como colaboradores. O convite cria a conta e avisa por e-mail.' },
      { title: 'Três papéis', text: 'Admin gerencia membros, projetos, contas e regras. Aprovador aprova os chamados. Colaborador vê só o portal e os próprios chamados.' },
      { title: 'Contas de IA e GitHub da empresa', text: 'As contas de IA e as integrações do GitHub da organização rodam só nos projetos dela; fora deles, o termhub recusa.' },
      { title: 'Isolamento entre organizações', text: 'A memória dos agentes, as decisões e as notas de uma organização não aparecem em projetos pessoais nem em outras organizações.' },
      { title: 'Projetos que recebem chamados', text: 'O admin traz os projetos para a organização e escolhe quais aceitam chamados do portal.' },
      { title: 'Nas máquinas da sua empresa', text: 'Os agentes rodam nas suas máquinas, que só abrem conexões de saída pela porta 443. O termhub também roda no seu servidor: é open source (MIT).' },
    ],
  },
  status_section: {
    title: 'O que já existe',
    lead: 'Sem promessa vaga: isto é o que você encontra hoje no termhub, e o que ainda está em acesso antecipado.',
    groups: [
      {
        status: 'live' as Status,
        items: [
          'Board com trabalho automático: cada card vira um agente numa branch própria, que abre o PR, corrige o CI vermelho e mescla quando o projeto permite',
          'Níveis de autonomia por projeto: só PR, merge com CI verde, deploy',
          'Trava de segurança nas execuções automáticas: sem push fora da própria branch, sem publicar pacotes, sem ler credenciais',
          'Terminais e agentes das suas máquinas no navegador e no app do celular, com perguntas e aprovações num chat',
        ],
      },
      {
        status: 'early' as Status,
        items: [
          'Organizações: domínios, papéis, contas de IA e GitHub exclusivas, memória isolada, projetos que recebem chamados',
          'Portal de suporte para colaboradores, com anexos',
          'Triagem de gravidade pela IA e correção automática dos chamados',
          'Painel de chamados com aprovação que leva ao deploy',
        ],
      },
    ],
    note: 'As execuções automáticas usam hoje o Claude Code; o suporte ao Codex e às outras CLIs está a caminho.',
  },
  contact: {
    title: 'Fale com a gente',
    lead: 'Conte como é o suporte na sua empresa hoje. Respondemos por e-mail e, se fizer sentido, liberamos o acesso antecipado para o seu time.',
    perks: [
      'Configuração da organização junto com você',
      'Acesso antecipado ao portal, à triagem e ao painel de chamados',
      'Sua opinião entra no que construímos a seguir',
    ],
    form: {
      title: 'Pedir uma conversa',
      name: 'Nome',
      email: 'E-mail de trabalho',
      email_placeholder: 'voce@empresa.com',
      email_invalid: 'Confira o e-mail.',
      company: 'Empresa',
      team_size: 'Tamanho do time',
      team_size_placeholder: 'Escolha',
      team_sizes: { '1-10': '1 a 10 pessoas', '11-50': '11 a 50 pessoas', '51-200': '51 a 200 pessoas', '201-1000': '201 a 1.000 pessoas', '1000+': 'mais de 1.000 pessoas' } as Record<TeamSize, string>,
      message: 'Mensagem',
      message_placeholder: 'Quantos aplicativos, como os chamados chegam hoje, o que você quer automatizar…',
      submit: 'Enviar',
      sending: 'Enviando…',
      done_title: 'Mensagem recebida!',
      done_text: 'Obrigado. Respondemos no e-mail que você informou.',
      error: 'Não foi possível enviar agora. Tente de novo em instantes.',
      rate_limited: 'Muitos envios deste endereço. Tente de novo mais tarde.',
      privacy_a: 'Usamos seus dados só para responder ao seu contato. Veja a ',
      privacy_link: 'política de privacidade',
      privacy_b: '.',
    },
  },
};

const en: typeof pt = {
  meta: {
    title: 'termhub for companies — support with automatic fixes',
    description:
      'Organizations with roles and their own accounts, and a support portal where AI triages every ticket and agents fix it up to the PR or all the way to production. In early access.',
  },
  back: 'termhub',
  nav: { flow: 'How it works', org: 'Organizations', status: 'What exists today', contact: 'Contact' },
  status: { live: 'Available', early: 'Early access', building: 'In progress' },
  hero: {
    badge: 'for companies · early access',
    title_a: 'From an employee’s ticket to the deploy, ',
    title_b: 'with AI agents and the people who approve',
    lead:
      'An organization on termhub brings together your team, your repositories and your AI accounts. Employees open tickets in a portal; AI rates the severity, agents fix the code, and the changes go all the way to production or stop at the PR, waiting for an approver.',
    cta: 'Talk to us',
    security: 'Security for your IT team',
    setup: 'I have access: set up my organization',
    hint: 'We are opening it to the first companies: the portal, the triage and the ticket dashboard already work in early access.',
  },
  flow: {
    title: 'How it works',
    lead: 'The path of a ticket, from the report to the fix in production. Each step shows where it stands today.',
    steps: [
      {
        title: 'An employee opens a ticket',
        text: 'In a portal of your organization only: title, description, screenshots, videos, audio and files, and the app that has the problem. They follow the status of their own tickets, and only theirs.',
        status: 'early',
      },
      {
        title: 'AI rates the severity',
        text: 'Each ticket becomes a bug card in the right project, with a severity (low, medium or critical) and the reasoning. The admin tunes the rules.',
        status: 'early',
      },
      {
        title: 'An agent fixes the code',
        text: 'The agent works in the organization’s repository, with its AI accounts and GitHub, on a branch of its own, and opens the PR with CI running.',
        status: 'early',
      },
      {
        title: 'Low goes on its own; medium and critical wait',
        text: 'A low-severity ticket goes as far as the project’s autonomy level allows, deploy included. Medium and critical stop at the PR, waiting for approval.',
        status: 'early',
      },
      {
        title: 'Approvers decide on the dashboard',
        text: 'A dashboard with the organization’s tickets: severity, project, status, PR and CI. Approving releases the PR’s merge, which follows the project’s autonomy level up to the deploy; declining closes the PR and the ticket with a reason, and the employee sees the outcome in the portal.',
        status: 'early',
      },
    ],
  },
  org: {
    title: 'Organizations with governance',
    lead: 'The foundation already exists and is in early access: a company account, separate from personal accounts.',
    items: [
      { title: 'Members by domain', text: 'Only e-mails on the organization’s domains join as employees. The invite creates the account and sends an e-mail.' },
      { title: 'Three roles', text: 'Admins manage members, projects, accounts and rules. Approvers approve tickets. Employees see only the portal and their own tickets.' },
      { title: 'Company AI and GitHub accounts', text: 'The organization’s AI accounts and GitHub integrations run only in its projects; anywhere else, termhub refuses them.' },
      { title: 'Isolation between organizations', text: 'An organization’s agent memory, decisions and notes never show up in personal projects or in other organizations.' },
      { title: 'Projects that take tickets', text: 'The admin brings projects into the organization and picks which ones accept tickets from the portal.' },
      { title: 'On your company’s machines', text: 'Agents run on your machines, which only open outbound connections on port 443. termhub also runs on your own server: it is open source (MIT).' },
    ],
  },
  status_section: {
    title: 'What exists today',
    lead: 'No vague promises: this is what you find in termhub today, and what is still in early access.',
    groups: [
      {
        status: 'live',
        items: [
          'A board with automatic work: each card becomes an agent on its own branch that opens the PR, fixes red CI and merges when the project allows it',
          'Autonomy levels per project: PR only, merge on green CI, deploy',
          'A safety lock on automatic runs: no push outside its own branch, no package publishing, no reading credentials',
          'Your machines’ terminals and agents in the browser and in the phone app, with questions and approvals in a chat',
        ],
      },
      {
        status: 'early',
        items: [
          'Organizations: domains, roles, exclusive AI and GitHub accounts, isolated memory, projects that take tickets',
          'A support portal for employees, with attachments',
          'AI severity triage and automatic fixes of tickets',
          'A ticket dashboard with approval that leads to the deploy',
        ],
      },
    ],
    note: 'Automatic runs use Claude Code today; support for Codex and the other CLIs is on the way.',
  },
  contact: {
    title: 'Talk to us',
    lead: 'Tell us how support works at your company today. We answer by e-mail and, if it fits, open early access for your team.',
    perks: [
      'We set up the organization with you',
      'Early access to the portal, the triage and the ticket dashboard',
      'Your feedback shapes what we build next',
    ],
    form: {
      title: 'Ask for a conversation',
      name: 'Name',
      email: 'Work e-mail',
      email_placeholder: 'you@company.com',
      email_invalid: 'Check the e-mail address.',
      company: 'Company',
      team_size: 'Team size',
      team_size_placeholder: 'Choose',
      team_sizes: { '1-10': '1 to 10 people', '11-50': '11 to 50 people', '51-200': '51 to 200 people', '201-1000': '201 to 1,000 people', '1000+': 'more than 1,000 people' },
      message: 'Message',
      message_placeholder: 'How many apps, how tickets reach you today, what you want to automate…',
      submit: 'Send',
      sending: 'Sending…',
      done_title: 'Message received!',
      done_text: 'Thank you. We will answer at the e-mail you gave us.',
      error: 'Could not send it right now. Try again in a moment.',
      rate_limited: 'Too many messages from this address. Try again later.',
      privacy_a: 'We use your data only to answer you. See the ',
      privacy_link: 'privacy policy',
      privacy_b: '.',
    },
  },
};

const es: typeof pt = {
  meta: {
    title: 'termhub para empresas — soporte con corrección automática',
    description:
      'Organizaciones con roles y cuentas propias, y un portal de soporte donde la IA clasifica cada ticket y los agentes lo corrigen hasta el PR o hasta producción. En acceso anticipado.',
  },
  back: 'termhub',
  nav: { flow: 'Cómo funciona', org: 'Organizaciones', status: 'Qué existe hoy', contact: 'Contacto' },
  status: { live: 'Disponible', early: 'Acceso anticipado', building: 'En construcción' },
  hero: {
    badge: 'para empresas · acceso anticipado',
    title_a: 'Del ticket del colaborador al deploy, ',
    title_b: 'con agentes de IA y con quien aprueba',
    lead:
      'Una organización en termhub reúne a tu equipo, tus repositorios y tus cuentas de IA. Los colaboradores abren tickets en un portal; la IA clasifica la gravedad, los agentes corrigen el código y los cambios llegan a producción o se detienen en el PR esperando a quien aprueba.',
    cta: 'Hablar con nosotros',
    security: 'Seguridad para el equipo de TI',
    setup: 'Ya tengo acceso: configurar la organización',
    hint: 'Estamos abriéndolo a las primeras empresas: el portal, la clasificación y el panel de tickets ya funcionan en acceso anticipado.',
  },
  flow: {
    title: 'Cómo funciona',
    lead: 'El camino de un ticket, del reporte a la corrección en producción. Cada etapa muestra en qué punto está hoy.',
    steps: [
      {
        title: 'El colaborador abre el ticket',
        text: 'En un portal solo de tu organización: título, descripción, capturas, videos, audios y archivos, y la aplicación que tiene el problema. Sigue el estado de sus propios tickets, y solo de ellos.',
        status: 'early',
      },
      {
        title: 'La IA clasifica la gravedad',
        text: 'Cada ticket se convierte en una tarjeta de bug en el proyecto correcto, con una gravedad (baja, media o crítica) y la justificación. El admin ajusta las reglas.',
        status: 'early',
      },
      {
        title: 'Un agente corrige el código',
        text: 'El agente trabaja en el repositorio de la organización, con sus cuentas de IA y su GitHub, en una rama propia, y abre el PR con el CI corriendo.',
        status: 'early',
      },
      {
        title: 'Baja avanza sola; media y crítica esperan',
        text: 'Un ticket de gravedad baja llega hasta donde lo permite el nivel de autonomía del proyecto, incluido el deploy. Media y crítica se detienen en el PR, esperando aprobación.',
        status: 'early',
      },
      {
        title: 'Quien aprueba decide en el panel',
        text: 'Un panel con los tickets de la organización: gravedad, proyecto, estado, PR y CI. Aprobar libera el merge del PR, que sigue el nivel de autonomía del proyecto hasta el deploy; rechazar cierra el PR y el ticket con el motivo, y el colaborador ve el resultado en el portal.',
        status: 'early',
      },
    ],
  },
  org: {
    title: 'Organizaciones con gobernanza',
    lead: 'La base ya existe y está en acceso anticipado: una cuenta de la empresa, separada de las cuentas personales.',
    items: [
      { title: 'Miembros por dominio', text: 'Solo los correos de los dominios de la organización entran como colaboradores. La invitación crea la cuenta y avisa por correo.' },
      { title: 'Tres roles', text: 'El admin gestiona miembros, proyectos, cuentas y reglas. El aprobador aprueba los tickets. El colaborador ve solo el portal y sus propios tickets.' },
      { title: 'Cuentas de IA y GitHub de la empresa', text: 'Las cuentas de IA y las integraciones de GitHub de la organización corren solo en sus proyectos; fuera de ellos, termhub las rechaza.' },
      { title: 'Aislamiento entre organizaciones', text: 'La memoria de los agentes, las decisiones y las notas de una organización no aparecen en proyectos personales ni en otras organizaciones.' },
      { title: 'Proyectos que reciben tickets', text: 'El admin trae los proyectos a la organización y elige cuáles aceptan tickets del portal.' },
      { title: 'En las máquinas de tu empresa', text: 'Los agentes corren en tus máquinas, que solo abren conexiones de salida por el puerto 443. termhub también corre en tu propio servidor: es open source (MIT).' },
    ],
  },
  status_section: {
    title: 'Qué existe hoy',
    lead: 'Sin promesas vagas: esto es lo que encuentras hoy en termhub, y lo que todavía está en acceso anticipado.',
    groups: [
      {
        status: 'live',
        items: [
          'Tablero con trabajo automático: cada tarjeta se convierte en un agente en su propia rama, que abre el PR, corrige el CI en rojo y fusiona cuando el proyecto lo permite',
          'Niveles de autonomía por proyecto: solo PR, merge con CI en verde, deploy',
          'Un bloqueo de seguridad en las ejecuciones automáticas: sin push fuera de su propia rama, sin publicar paquetes, sin leer credenciales',
          'Las terminales y los agentes de tus máquinas en el navegador y en la app del celular, con preguntas y aprobaciones en un chat',
        ],
      },
      {
        status: 'early',
        items: [
          'Organizaciones: dominios, roles, cuentas de IA y GitHub exclusivas, memoria aislada, proyectos que reciben tickets',
          'Portal de soporte para colaboradores, con adjuntos',
          'Clasificación de gravedad por IA y corrección automática de los tickets',
          'Panel de tickets con aprobación que lleva al deploy',
        ],
      },
    ],
    note: 'Las ejecuciones automáticas usan hoy Claude Code; el soporte para Codex y las demás CLIs está en camino.',
  },
  contact: {
    title: 'Habla con nosotros',
    lead: 'Cuéntanos cómo es el soporte en tu empresa hoy. Respondemos por correo y, si tiene sentido, abrimos el acceso anticipado para tu equipo.',
    perks: [
      'Configuramos la organización contigo',
      'Acceso anticipado al portal, la clasificación y el panel de tickets',
      'Tu opinión entra en lo que construimos después',
    ],
    form: {
      title: 'Pedir una conversación',
      name: 'Nombre',
      email: 'Correo de trabajo',
      email_placeholder: 'tu@empresa.com',
      email_invalid: 'Revisa el correo.',
      company: 'Empresa',
      team_size: 'Tamaño del equipo',
      team_size_placeholder: 'Elige',
      team_sizes: { '1-10': '1 a 10 personas', '11-50': '11 a 50 personas', '51-200': '51 a 200 personas', '201-1000': '201 a 1.000 personas', '1000+': 'más de 1.000 personas' },
      message: 'Mensaje',
      message_placeholder: 'Cuántas aplicaciones, cómo llegan hoy los tickets, qué quieres automatizar…',
      submit: 'Enviar',
      sending: 'Enviando…',
      done_title: '¡Mensaje recibido!',
      done_text: 'Gracias. Respondemos al correo que nos diste.',
      error: 'No se pudo enviar ahora. Inténtalo de nuevo en un momento.',
      rate_limited: 'Demasiados envíos desde esta dirección. Inténtalo más tarde.',
      privacy_a: 'Usamos tus datos solo para responderte. Consulta la ',
      privacy_link: 'política de privacidad',
      privacy_b: '.',
    },
  },
};

export const ENTERPRISE_COPY: Record<Lang, typeof pt> = { pt, en, es };
export type EnterpriseCopy = typeof pt;
