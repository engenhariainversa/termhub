import { z } from 'zod';

/**
 * What a chat message can carry (spec 2026-09-26 §5.2). The server is the judge — it recognises a
 * file by its magic bytes, never by its name — and this table only lets a client refuse early with
 * the same limits, so a drift moves a refusal from the client to the server and never the other way.
 */
export const ATTACHMENT_KINDS = ['image', 'pdf', 'docx', 'xlsx', 'audio', 'video', 'text'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

const MB = 1024 * 1024;
/** Max bytes per kind. */
export const ATTACHMENT_LIMITS: Record<AttachmentKind, number> = {
  image: 10 * MB,
  pdf: 20 * MB,
  docx: 20 * MB,
  xlsx: 20 * MB,
  audio: 64 * MB,
  video: 64 * MB,
  text: 1 * MB,
};
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;
/**
 * A text file must be valid UTF-8 (or UTF-16 with a BOM) *and* be named like one: a body of text alone is
 * not enough. TER-1214 widened it to the config and source files of everyday work. Web pages and SVG stay
 * out (they are documents a browser runs), and so does anything named like a secret (`isSecretFileName`).
 * The web keeps a copy in `apps/web/src/lib/attachments.ts`.
 */
export const TEXT_EXTENSIONS: readonly string[] = [
  // text and data
  '.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.log', '.json', '.jsonc', '.json5', '.yaml', '.yml', '.toml', '.xml', '.sql', '.diff', '.patch', '.srt', '.vtt',
  // config
  '.ini', '.cfg', '.conf', '.properties', '.editorconfig', '.gitignore', '.gitattributes', '.dockerignore', '.env.example', '.env.sample', '.env.template',
  // source
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.kts', '.swift', '.m', '.h', '.c', '.cpp', '.cs', '.php', '.css', '.scss', '.graphql', '.prisma',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.gradle',
  // Apple and Android projects (a .plist has its own rule: `PLIST_EXTENSION`)
  '.entitlements', '.xcconfig', '.strings', '.stringsdict', '.pbxproj', '.storyboard', '.xib', '.xcscheme',
];

/** Env-file templates: named like `.env.*`, but meant to be shared. */
const ENV_TEMPLATE_SUFFIXES = ['.example', '.sample', '.template', '.dist'];

/**
 * A name that usually holds credentials: `.env`, `prod.env`, `.env.local` and the like (but not an
 * `.env.example`), keys and keystores, and the dotfiles that keep tokens. Refused on every path, even when
 * the rest of the name looks like text, so a secret is never attached by a slip of the picker.
 */
export function isSecretFileName(name: string): boolean {
  const base = (name.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (base === '.env' || base.endsWith('.env')) return true;
  if (base.startsWith('.env.') && !ENV_TEMPLATE_SUFFIXES.some((s) => base.endsWith(s))) return true;
  if (/\.(pem|key|p8|p12|pfx|jks|keystore|mobileprovision)$/.test(base)) return true;
  return ['.npmrc', '.netrc', '.pgpass', '.pypirc', 'credentials', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519'].includes(base);
}
/**
 * A property list (TER-1167) is a text attachment too, XML or binary, but not one of `TEXT_EXTENSIONS`:
 * the server takes it only when the bytes are a plist, never because of the name.
 */
export const PLIST_EXTENSION = '.plist';
export function hasPlistExtension(name: string): boolean {
  return !isSecretFileName(name) && name.toLowerCase().endsWith(PLIST_EXTENSION);
}
/** The stored MIME of the kinds with one fixed value; images, audio and video keep the sniffed one. */
export const ATTACHMENT_MIMES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  text: 'text/plain; charset=utf-8',
} as const;

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function hasTextExtension(name: string): boolean {
  if (isSecretFileName(name)) return false;
  const lower = name.toLowerCase();
  return TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** A client-side guess from the picker's name and MIME — for the early refusal and the chip's icon only. */
export function kindFromNameAndMime(name: string, mime: string): AttachmentKind | null {
  const m = mime.split(';')[0].trim().toLowerCase();
  const lower = name.toLowerCase();
  if (IMAGE_MIMES.has(m)) return 'image';
  if (m === ATTACHMENT_MIMES.pdf || lower.endsWith('.pdf')) return 'pdf';
  if (m === ATTACHMENT_MIMES.docx || lower.endsWith('.docx')) return 'docx';
  if (m === ATTACHMENT_MIMES.xlsx || lower.endsWith('.xlsx')) return 'xlsx';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (hasTextExtension(name) || hasPlistExtension(name)) return 'text';
  return null;
}

export const attachmentStatus = z.enum(['pending', 'ready', 'failed']);

/** Mirrors `toPublicAttachment` in `apps/server/src/db/repositories/chat-attachments.ts`. */
export const chatAttachment = z.object({
  id: z.string(),
  name: z.string(),
  mime: z.string(),
  kind: z.enum(ATTACHMENT_KINDS),
  bytes: z.number().int(),
  status: attachmentStatus,
  error_code: z.string().nullable(),
  /** pages, duration_s, sheets, width, height, truncated — whatever the extractor learned; `reason` on an unavailable transcription (TER-1035) */
  meta: z.record(z.unknown()).nullable(),
  created_at: z.string(),
  /** What whisper heard in an audio attachment, once it is `ready` (TER-1036): the bubble shows it
   * under the player. Null for every other kind; absent from a server older than this field. */
  transcript: z.string().nullable().optional(),
});
export type ChatAttachment = z.infer<typeof chatAttachment>;

// --- pt-BR copy both clients show (the web keeps its own copy in `apps/web/src/lib/attachments.ts`) ---

/** `512 B`, `1,2 KB`, `10 MB` — a decimal comma, as the product speaks. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const text = value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1).replace('.', ',');
  return `${text} ${units[i]}`;
}

/** Why an extraction gave up, by the server's error code (`ExtractError`). */
export const ATTACHMENT_FAILURE_REASON: Record<string, string> = {
  ATTACHMENT_INVALID: 'arquivo inválido',
  TRANSCRIPTION_UNAVAILABLE: 'transcrição indisponível',
  TRANSCRIPTION_FAILED: 'transcrição falhou',
};

/** The line under a chip or a bubble's attachment while the server works on it, or after it gave up. */
export function attachmentStatusText(a: Pick<ChatAttachment, 'kind' | 'status' | 'error_code'>): string | null {
  if (a.status === 'pending') return a.kind === 'audio' || a.kind === 'video' ? 'transcrevendo…' : 'processando…';
  if (a.status === 'failed') return `falhou: ${(a.error_code && ATTACHMENT_FAILURE_REASON[a.error_code]) || 'erro'}`;
  return null;
}
