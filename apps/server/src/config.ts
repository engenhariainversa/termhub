import dotenv from 'dotenv';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { resolvePublicCityUrl } from './public/base-url.js';
import { parseTrustProxy } from './lib/security-headers.js';

// Raiz do monorepo (funciona tanto em src/ quanto em dist/).
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// .env: raiz do monorepo tem prioridade sobre o diretório atual.
dotenv.config({ path: [path.join(ROOT_DIR, '.env'), path.resolve(process.cwd(), '.env')] });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL é obrigatória (postgresql://...)'),
  PUBLIC_URL: z.string().url().default('http://localhost:3000'),
  /**
   * Which peers may set X-Forwarded-For/-Proto/-Host (lib/security-headers.ts): a comma list of IPs,
   * CIDRs and the presets loopback, linklocal, uniquelocal; or true / false. Default:
   * loopback,uniquelocal (a local proxy and the compose networks).
   */
  TRUST_PROXY: z.string().optional(),

  // "app" | "cloudflare" | "disabled" — pode combinar: "app,cloudflare"
  AUTH_MODE: z.string().default('app'),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  /** web sessions unused for this long end (idle timeout); 0 = off, only SESSION_TTL_DAYS applies */
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(0).default(0),
  COOKIE_SECURE: z
    .enum(['true', 'false', 'auto'])
    .default('auto'),

  /** create users on first Google sign-in (default role); sensible behind Cloudflare Access */
  AUTH_GOOGLE_SIGNUP: z.enum(['true', 'false']).default('false'),
  /** role name given to users created by Google sign-up */
  AUTH_DEFAULT_ROLE: z.string().default('AUTHENTICATED'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  CF_TEAM_DOMAIN: z.string().optional(),
  CF_AUD: z.string().optional(),

  // Cloudflare Access allowlist sync (invites add/remove e-mails on the app's allow policy).
  // Token scope: Account · Access: Apps and Policies · Edit.
  CF_ACCOUNT_ID: z.string().optional(),
  CF_API_TOKEN: z.string().optional(),
  /** Access application domain; defaults to PUBLIC_URL's host */
  CF_ACCESS_APP_DOMAIN: z.string().optional(),
  /** name of the allow policy whose include list holds the e-mails */
  CF_ACCESS_POLICY_NAME: z.string().default('allowlist'),

  /**
   * Where the machines' hook scripts post monitor events. Must be reachable from the machines
   * without a browser session: in production the landing host forwards this one path to the
   * app outside Cloudflare Access (https://termhub.dev/api/hooks/events). Default: PUBLIC_URL.
   */
  HOOKS_URL: z.string().url().optional(),

  /**
   * Where public cities live (https://termhub.dev/city in production): share links, the city page's
   * og:url and og:image are built from it. Must be a host without Cloudflare Access. Default: the
   * origin of HOOKS_URL, else PUBLIC_URL (see public/base-url.ts).
   */
  PUBLIC_CITY_URL: z.string().url().optional(),
  /**
   * The public account-deletion page (TER-728) the confirmation e-mail links to, with `?token=…`.
   * Default: /excluir-conta/ on the public city's origin (termhub.dev in production).
   */
  ACCOUNT_DELETION_URL: z.string().url().optional(),
  /**
   * Days a database backup is kept (TER-745). deploy/db-backup.sh prunes by it, and the
   * account-deleted e-mail tells when the copies in backups go. Unset = the e-mail says nothing about
   * backups (an instance without backups).
   */
  BACKUP_RETENTION_DAYS: z.coerce.number().int().min(1).optional(),

  /**
   * Public MCP endpoint (https://termhub.dev/mcp in production), shown in the "claude mcp add"
   * command when a token is created. Unset = the command is not shown, and the chat concierge
   * counts as not configured: it has no endpoint to reach the machines through.
   *
   * No fallback on purpose: PUBLIC_URL is the app host (app.termhub.dev), which sits behind
   * Cloudflare Access, so `${PUBLIC_URL}/mcp` answers an Access redirect instead of MCP and the
   * concierge would talk about the user's machines with no data at all. `/mcp` is exposed outside
   * Access only on the landing host (deploy/nginx/termhub.dev.conf.tmpl).
   */
  MCP_URL: z.string().url().optional(),

  /**
   * Public base of the mobile API (https://termhub.dev in production): the app calls
   * `${MOBILE_PUBLIC_URL}/api/m/v1` and signs every DPoP proof's `htu` against it. Unset = the
   * /api/m/v1 prefix is not registered at all.
   */
  MOBILE_PUBLIC_URL: z.string().url().optional(),
  /** oldest app version (x.y.z) still served; older apps get 426 APP_TOO_OLD. Unset = no floor */
  MOBILE_MIN_APP_VERSION: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  /** Expo push service access token (optional: Expo accepts unauthenticated sends when the project allows it) */
  EXPO_PUSH_ACCESS_TOKEN: z.string().optional(),

  /**
   * Public pages with this instance's terms of use and privacy policy (https://termhub.dev/termos/
   * and /privacidade/ for the hosted service). The login screen and Configurações → Perfil link to
   * them. Unset = no link: a self-hosted instance is not covered by termhub.dev's documents, so it
   * shows its own or none.
   */
  TERMS_URL: z.string().url().optional(),
  PRIVACY_URL: z.string().url().optional(),
  /**
   * Who runs this instance, as the login screen's footer prints it under the legal links, e.g.
   * "8020 Digital Ltda · CNPJ 32.285.763/0001-12" for the hosted service. Unset = no line: a
   * self-hosted instance is not run by termhub.dev's operator.
   */
  LEGAL_ENTITY: z.string().trim().min(1).max(200).optional(),

  /** WhatsApp group the alpha-tester invite (Waitlist tab → Convidar) links to */
  ALPHA_COMMUNITY_URL: z.string().url().default('https://77a.it/comunidadetermhub'),

  /**
   * TypeToAccess API key (a partner of termhub): creates each public city's short link
   * (77a.it/<nickname>). Unset = the short-link feature is off — no calls, no UI — and the long city
   * link is used everywhere, as on a self-hosted instance.
   */
  TYPETOACCESS_API_KEY: z.string().min(1).optional(),

  LOCAL_SHELL: z.string().optional(),
  TMUX_PATH: z.string().default('tmux'),
  SEED_LOCAL_MACHINE: z.enum(['true', 'false']).default('true'),

  // E-mail (login code, invites, device notices). Without SMTP_HOST no e-mail is sent; in
  // development only, EMAIL_DEV_CONSOLE=true prints them (login code included) to the log instead.
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(['true', 'false']).default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  /** HTTP(S) proxy the SMTP connection tunnels through (CONNECT), e.g. http://proxy:3128. Unset = direct. */
  SMTP_PROXY: z.string().url().optional(),
  EMAIL_DEV_CONSOLE: z.enum(['true', 'false']).default('false'),
  EMAIL_FROM: z.string().default('termhub <termhub@localhost>'),
  /** Where the landing's /enterprise contact form is e-mailed (TER-1268), comma-separated. Unset = the instance's first admin. */
  CONTACT_EMAIL_TO: z.string().optional(),
  LOGIN_CODE_TTL_MINUTES: z.coerce.number().int().positive().default(10),

  /** Minutes a Claude tab may wait on its own background work with no hook event before the monitor reads it as done (TER-1053); 0 = never. */
  MONITOR_BACKGROUND_TIMEOUT_MINUTES: z.coerce.number().int().min(0).default(20),

  // Chave (base64, 32 bytes) para criptografar segredos das integrações. Gere com: openssl rand -base64 32
  ENCRYPTION_KEY: z.string().optional(),

  // Speech-to-text service (docker/whisper) for voice input in the terminals. Unset = feature off.
  WHISPER_URL: z.string().url().optional(),
  /** "auto" (default) = whisper detects the spoken language (TER-1096); a code (pt, en...) forces it for every clip */
  WHISPER_LANGUAGE: z.string().default('auto'),
  /** bearer secret shared with the whisper service; empty = transcription off (the service refuses every request) */
  WHISPER_SECRET: z.string().optional(),

  /** Where chat attachments live (spec 2026-09-26 §8): a Docker volume in prod, one directory per user id. */
  CHAT_FILES_DIR: z.string().min(1).default('/data/chat-files'),
  /** Per-user cap on stored attachment bytes; an upload past it answers 413 ATTACHMENT_QUOTA. Default 2 GB. */
  CHAT_FILES_QUOTA_BYTES: z.coerce.number().int().positive().default(2 * 1024 * 1024 * 1024),
  /** TER-1248: per-organization cap on support-portal attachments (under CHAT_FILES_DIR/.support). Default 5 GB. */
  SUPPORT_FILES_QUOTA_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024 * 1024),

  // Embeddings service for semantic search. Unset = feature off.
  EMBED_URL: z.string().url().optional(),
  /** bearer token for embeddings service authentication */
  EMBED_SECRET: z.string().optional(),
  /** TER-642: the default similarity bands of an automatic answer (cosine 0..1 between the card's
   *  question and the precedent's, on the normalised question alone — TER-204), for a person with too
   *  little history to calibrate and no thresholds pinned by hand. From HIGH the answer is sent at once;
   *  from LOW it is suggested and, with "Responder sozinho" on, sent after the countdown; below LOW
   *  nothing is suggested. The worst opposite-meaning pair measured scores 0.948 and a repeat with
   *  another header or options 1.0. LOW above HIGH is read as HIGH. */
  AUTO_ANSWER_HIGH_SIMILARITY: z.coerce.number().min(0.5).max(1).default(0.95),
  AUTO_ANSWER_LOW_SIMILARITY: z.coerce.number().min(0.5).max(1).default(0.85),
  /** seconds a suggested automatic answer stays on the card, cancellable, before the server sends it
   *  (spec 2026-09-26 concierge memory D6, §6); it only counts while termhub is in focus (TER-642).
   *  Bounded so a typo can neither remove the undo window nor leave a tab waiting for ten minutes. */
  AUTO_ANSWER_DELAY_SECONDS: z.coerce.number().int().min(10).max(600).default(60),
  /** cosine similarity (0..1) at which two concierge notes, or two decisions with the same answer, count
   *  as the same rule when consolidating current rules (TER-1010); word overlap groups them too. */
  RULES_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.9),
  /** the least cosine similarity (0..1) between a new `record_decision` note and a current note or card
   *  decision of the same scope for the server to answer "conflicts with X, replace it?" instead of
   *  recording (TER-1015). 1 turns the check off. */
  DECISION_CONFLICT_MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.8),
  /** at most this many concierge wake turns per conversation per hour (spec 2026-09-26 concierge
   *  memory D10): each is a run on the person's own Claude account. 0 disables every wake. */
  AUTO_WAKE_MAX_PER_HOUR: z.coerce.number().int().min(0).max(120).default(12),
  /** how many days the security trail (logins, roles, view-as, tokens, machines: TER-577) keeps a row */
  SECURITY_EVENT_RETENTION_DAYS: z.coerce.number().int().min(7).max(3650).default(365),
  // automatic wakes of the chat for questions in tabs with an automatic run (agentic board spec D18):
  // their own budget per conversation, so automatic work never spends the person's
  AUTOMATION_WAKE_MAX_PER_HOUR: z.coerce.number().int().min(0).max(120).default(30),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Variáveis de ambiente inválidas:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

export type AuthMode = 'app' | 'cloudflare' | 'disabled';

function parseAuthModes(raw: string): Set<AuthMode> {
  const modes = new Set<AuthMode>();
  for (const part of raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (part === 'app' || part === 'cloudflare' || part === 'disabled') modes.add(part);
    else throw new Error(`AUTH_MODE inválido: "${part}"`);
  }
  if (modes.size === 0) modes.add('app');
  if (modes.has('disabled') && modes.size > 1) {
    throw new Error('AUTH_MODE "disabled" não pode ser combinado com outros modos');
  }
  return modes;
}

const authModes = parseAuthModes(env.AUTH_MODE);

/** The password docker-compose.yml falls back to when POSTGRES_PASSWORD is unset. */
export const DEFAULT_DB_PASSWORD = 'termhub';

/** True when the URL carries the compose fallback password. An empty one is left alone: peer auth or .pgpass. */
export function usesDefaultDbPassword(databaseUrl: string): boolean {
  try {
    return decodeURIComponent(new URL(databaseUrl).password) === DEFAULT_DB_PASSWORD;
  } catch {
    return false;
  }
}

if (authModes.has('cloudflare') && (!env.CF_TEAM_DOMAIN || !env.CF_AUD)) {
  throw new Error('AUTH_MODE cloudflare exige CF_TEAM_DOMAIN e CF_AUD');
}
if (authModes.has('disabled') && env.NODE_ENV === 'production') {
  console.warn('AVISO: AUTH_MODE=disabled em produção. Qualquer pessoa com acesso à porta tem acesso total.');
}
if (env.EMAIL_DEV_CONSOLE === 'true' && env.NODE_ENV === 'production') {
  // The dev console prints login codes to the log: refuse to boot rather than leak them.
  throw new Error('EMAIL_DEV_CONSOLE=true não é permitido em produção (imprime o código de login no log); configure SMTP_HOST');
}
if (env.NODE_ENV === 'production' && usesDefaultDbPassword(env.DATABASE_URL)) {
  // docker-compose.yml falls back to this password when POSTGRES_PASSWORD is unset (handy in dev).
  throw new Error(`DATABASE_URL usa a senha padrão "${DEFAULT_DB_PASSWORD}" em produção; defina POSTGRES_PASSWORD (openssl rand -base64 24)`);
}
if (env.WHISPER_URL && !env.WHISPER_SECRET && env.NODE_ENV !== 'test') {
  console.warn('AVISO: WHISPER_URL sem WHISPER_SECRET: a transcrição de voz fica desligada (o serviço whisper recusa pedidos sem o segredo).');
}
if (authModes.has('app') && env.NODE_ENV === 'production' && !env.SMTP_HOST) {
  console.error('ERRO: SMTP_HOST não configurado — o login por código de e-mail não vai funcionar em produção.');
}

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  port: env.PORT,
  host: env.HOST,
  databaseUrl: env.DATABASE_URL,
  publicUrl: env.PUBLIC_URL.replace(/\/$/, ''),
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  hooksUrl: env.HOOKS_URL ?? `${env.PUBLIC_URL.replace(/\/$/, '')}/api/hooks/events`,
  monitorBackgroundTimeoutMs: env.MONITOR_BACKGROUND_TIMEOUT_MINUTES * 60_000,
  mcpUrl: env.MCP_URL ?? null,
  publicCityUrl: resolvePublicCityUrl(env),
  legal: { termsUrl: env.TERMS_URL ?? null, privacyUrl: env.PRIVACY_URL ?? null, entity: env.LEGAL_ENTITY ?? null },
  accountDeletionUrl: env.ACCOUNT_DELETION_URL ?? `${new URL(resolvePublicCityUrl(env)).origin}/excluir-conta/`,
  backupRetentionDays: env.BACKUP_RETENTION_DAYS ?? null,
  alphaCommunityUrl: env.ALPHA_COMMUNITY_URL,
  typeToAccess: env.TYPETOACCESS_API_KEY ? { apiKey: env.TYPETOACCESS_API_KEY } : null,
  auth: {
    modes: authModes,
    sessionTtlMs: env.SESSION_TTL_DAYS * 24 * 60 * 60 * 1000,
    /** null = no idle timeout */
    sessionIdleMs: env.SESSION_IDLE_MINUTES > 0 ? env.SESSION_IDLE_MINUTES * 60 * 1000 : null,
    cookieSecure:
      env.COOKIE_SECURE === 'auto' ? env.PUBLIC_URL.startsWith('https://') : env.COOKIE_SECURE === 'true',
    googleSignup: env.AUTH_GOOGLE_SIGNUP === 'true',
    defaultRole: env.AUTH_DEFAULT_ROLE,
    google:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
        : null,
    cloudflare:
      env.CF_TEAM_DOMAIN && env.CF_AUD
        ? { teamDomain: env.CF_TEAM_DOMAIN.replace(/\/$/, ''), aud: env.CF_AUD }
        : null,
    loginCodeTtlMs: env.LOGIN_CODE_TTL_MINUTES * 60 * 1000,
  },
  cloudflareAccess:
    env.CF_ACCOUNT_ID && env.CF_API_TOKEN
      ? {
          accountId: env.CF_ACCOUNT_ID,
          apiToken: env.CF_API_TOKEN,
          appDomain: env.CF_ACCESS_APP_DOMAIN || new URL(env.PUBLIC_URL).host,
          policyName: env.CF_ACCESS_POLICY_NAME,
        }
      : null,
  email: {
    smtp: env.SMTP_HOST
      ? {
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_SECURE === 'true',
          auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? '' } : undefined,
          proxy: env.SMTP_PROXY,
        }
      : null,
    devConsole: env.EMAIL_DEV_CONSOLE === 'true',
    from: env.EMAIL_FROM,
    contactTo: (env.CONTACT_EMAIL_TO ?? '').split(',').map((e) => e.trim()).filter(Boolean),
  },
  seedLocalMachine: env.SEED_LOCAL_MACHINE === 'true',
  encryptionKey: env.ENCRYPTION_KEY ?? null,
  transcription:
    env.WHISPER_URL && env.WHISPER_SECRET
      ? { url: env.WHISPER_URL.replace(/\/$/, ''), language: env.WHISPER_LANGUAGE, secret: env.WHISPER_SECRET }
      : null,
  chatFiles: { dir: env.CHAT_FILES_DIR, quotaBytes: env.CHAT_FILES_QUOTA_BYTES },
  supportFiles: { quotaBytes: env.SUPPORT_FILES_QUOTA_BYTES },
  embeddings: env.EMBED_URL && env.EMBED_SECRET ? { url: env.EMBED_URL.replace(/\/$/, ''), secret: env.EMBED_SECRET } : null,
  autoAnswerHigh: env.AUTO_ANSWER_HIGH_SIMILARITY,
  autoAnswerLow: Math.min(env.AUTO_ANSWER_LOW_SIMILARITY, env.AUTO_ANSWER_HIGH_SIMILARITY),
  autoAnswerDelayMs: env.AUTO_ANSWER_DELAY_SECONDS * 1000,
  rulesSimilarityThreshold: env.RULES_SIMILARITY_THRESHOLD,
  decisionConflictMinSimilarity: env.DECISION_CONFLICT_MIN_SIMILARITY,
  autoWakeMaxPerHour: env.AUTO_WAKE_MAX_PER_HOUR,
  securityEventRetentionDays: env.SECURITY_EVENT_RETENTION_DAYS,
  automationWakeMaxPerHour: env.AUTOMATION_WAKE_MAX_PER_HOUR,
  /**
   * The mobile app's API (/api/m/v1), or null when MOBILE_PUBLIC_URL is unset (the prefix is off).
   *
   * MOBILE_PUBLIC_URL has no fallback on purpose — PUBLIC_URL is the app host (app.termhub.dev),
   * which sits behind Cloudflare Access, and a phone cannot pass Access: the mobile prefix is exposed
   * outside Access only on the landing host, like /mcp. The base is that landing host, never
   * PUBLIC_URL, and every proof's `htu` is checked against it.
   */
  mobile: env.MOBILE_PUBLIC_URL
    ? {
        publicUrl: env.MOBILE_PUBLIC_URL.replace(/\/$/, ''),
        minAppVersion: env.MOBILE_MIN_APP_VERSION ?? null,
        expoPushToken: env.EXPO_PUSH_ACCESS_TOKEN ?? null,
      }
    : null,
  terminal: {
    localShell: env.LOCAL_SHELL || process.env.SHELL || (os.platform() === 'win32' ? 'powershell.exe' : '/bin/sh'),
    tmuxPath: env.TMUX_PATH,
  },
} as const;
