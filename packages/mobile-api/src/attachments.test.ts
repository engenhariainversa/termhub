import { describe, expect, it } from 'vitest';
import { ATTACHMENT_LIMITS, MAX_ATTACHMENTS_PER_MESSAGE, TEXT_EXTENSIONS, attachmentStatusText, chatAttachment, formatBytes, hasPlistExtension, hasTextExtension, isSecretFileName, kindFromNameAndMime } from './attachments.js';

describe('limits table', () => {
  it('is the spec table (§5.2), in bytes', () => {
    expect(ATTACHMENT_LIMITS).toEqual({ image: 10_485_760, pdf: 20_971_520, docx: 20_971_520, xlsx: 20_971_520, audio: 67_108_864, video: 67_108_864, text: 1_048_576 });
    expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(5);
    // TER-1214: the first ten stay, so nothing an older client accepted is refused now.
    expect(TEXT_EXTENSIONS).toEqual(expect.arrayContaining(['.txt', '.md', '.csv', '.json', '.log', '.yaml', '.yml', '.ts', '.js', '.py']));
    expect(TEXT_EXTENSIONS).not.toContain('.html');
    expect(TEXT_EXTENSIONS).not.toContain('.svg');
  });
});

describe('kindFromNameAndMime', () => {
  it.each([
    ['foto.jpg', 'image/jpeg', 'image'],
    ['foto.PNG', 'image/png', 'image'],
    ['logo.svg', 'image/svg+xml', null],
    ['relatorio.pdf', 'application/pdf', 'pdf'],
    ['relatorio.pdf', 'application/octet-stream', 'pdf'],
    ['ata.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    ['vendas.xlsx', 'application/octet-stream', 'xlsx'],
    ['antigo.doc', 'application/msword', null],
    ['nota.m4a', 'audio/x-m4a', 'audio'],
    ['clipe.mov', 'video/quicktime', 'video'],
    ['notas.md', 'text/markdown', 'text'],
    ['dados.csv', '', 'text'],
    ['binario.exe', 'application/octet-stream', null],
    // TER-1167: whatever MIME the picker reports for a property list, it uploads as text.
    ['Info.plist', 'application/x-plist', 'text'],
    ['com.apple.dock.PLIST', 'application/octet-stream', 'text'],
    ['Info.plist', 'text/xml', 'text'],
    ['Info.plist', 'application/xml', 'text'],
    // TER-1214: config and source files of everyday work
    ['App.entitlements', 'application/octet-stream', 'text'],
    ['Debug.xcconfig', '', 'text'],
    ['Localizable.strings', '', 'text'],
    ['Cargo.toml', 'application/toml', 'text'],
    ['php.ini', '', 'text'],
    ['gradle.properties', '', 'text'],
    ['build.gradle', '', 'text'],
    ['AndroidManifest.xml', 'text/xml', 'text'],
    ['deploy.sh', 'application/x-sh', 'text'],
    ['.env.example', '', 'text'],
    ['.env', '', null],
    ['.env.local', 'text/plain', null],
    ['prod.env', '', null],
    ['server.key', '', null],
    ['.env.plist', '', null],
    ['pagina.html', 'text/html', null],
  ])('%s (%s) → %s', (name, mime, kind) => {
    expect(kindFromNameAndMime(name, mime)).toBe(kind);
  });

  it('ignores MIME parameters and case', () => {
    expect(kindFromNameAndMime('a.bin', 'IMAGE/JPEG; charset=binary')).toBe('image');
    expect(hasTextExtension('NOTAS.TXT')).toBe(true);
    expect(hasTextExtension('notas.txt.exe')).toBe(false);
    // A .plist is not a plain text name: the server accepts it only by its plist content.
    expect(hasTextExtension('Info.plist')).toBe(false);
    expect(hasPlistExtension('Info.plist')).toBe(true);
  });

  it('isSecretFileName: env files, keys and token dotfiles, but not templates (TER-1214)', () => {
    for (const n of ['.env', '.ENV', '.env.local', '.env.production', 'prod.env', 'app/.env', 'C:\\app\\.env', 'cert.pem', 'server.key', 'AuthKey_X.p8', 'dist.p12', 'release.keystore', 'App.mobileprovision', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519']) {
      expect(isSecretFileName(n), n).toBe(true);
    }
    for (const n of ['.env.example', '.env.sample', '.env.template', '.env.dist', 'environment.ts', 'env.ts', 'env.d.ts', 'vite-env.d.ts', 'Info.plist', 'notas.txt', 'id_rsa.pub', 'keys.json']) {
      expect(isSecretFileName(n), n).toBe(false);
    }
  });
});

it('chatAttachment parses the wire shape and refuses an unknown kind or status', () => {
  const a = { id: 'at1', name: 'relatorio.pdf', mime: 'application/pdf', kind: 'pdf', bytes: 1234, status: 'ready', error_code: null, meta: { pages: 12 }, created_at: '2026-09-26T12:00:00.000Z' };
  expect(chatAttachment.safeParse(a).success).toBe(true);
  expect(chatAttachment.safeParse({ ...a, meta: null, status: 'failed', error_code: 'ATTACHMENT_INVALID' }).success).toBe(true);
  expect(chatAttachment.safeParse({ ...a, kind: 'exe' }).success).toBe(false);
  expect(chatAttachment.safeParse({ ...a, status: 'done' }).success).toBe(false);
});

describe('pt-BR copy', () => {
  it('formats sizes with a decimal comma', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1234)).toBe('1,2 KB');
    expect(formatBytes(10_485_760)).toBe('10 MB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
  });

  it('says what the server is doing with a file, or why it gave up', () => {
    expect(attachmentStatusText({ kind: 'pdf', status: 'pending', error_code: null })).toBe('processando…');
    expect(attachmentStatusText({ kind: 'audio', status: 'pending', error_code: null })).toBe('transcrevendo…');
    expect(attachmentStatusText({ kind: 'video', status: 'pending', error_code: null })).toBe('transcrevendo…');
    expect(attachmentStatusText({ kind: 'pdf', status: 'failed', error_code: 'ATTACHMENT_INVALID' })).toBe('falhou: arquivo inválido');
    expect(attachmentStatusText({ kind: 'audio', status: 'failed', error_code: 'TRANSCRIPTION_FAILED' })).toBe('falhou: transcrição falhou');
    expect(attachmentStatusText({ kind: 'pdf', status: 'failed', error_code: null })).toBe('falhou: erro');
    expect(attachmentStatusText({ kind: 'pdf', status: 'ready', error_code: null })).toBeNull();
  });
});
