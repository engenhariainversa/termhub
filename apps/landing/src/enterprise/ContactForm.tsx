import { useState, type FormEvent } from 'react';
import { track } from '../analytics';
import { useLang } from '../i18n';
import { ENTERPRISE_COPY, TEAM_SIZES, type TeamSize } from './copy';

/** The failure is stored as a reason, not as a string, so switching language re-renders it. */
type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'done' } | { kind: 'error'; reason: 'generic' | 'rate_limited' };

/** Basic shape, mirroring the server's `.email()` guard. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Desaturated red, for form semantics only — it is not part of the page palette (same as the waitlist form). */
const FORM_RED = '#d98b8b';

/**
 * Posts to /api/contact on the same origin (nginx forwards termhub.dev/api/contact to the app,
 * apps/server/src/routes/contact.ts): the message is stored and e-mailed to the termhub team.
 */
export function ContactForm() {
  const { lang } = useLang();
  const f = ENTERPRISE_COPY[lang].contact.form;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [company, setCompany] = useState('');
  // the home page story (TER-1334) links here with the team size the reader already gave: ?team=11-50
  // (?time= is the Portuguese param of the first release, still read)
  const [teamSize, setTeamSize] = useState<TeamSize | ''>(() => {
    const params = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search);
    const q = params === null ? null : (params.get('team') ?? params.get('time'));
    return (TEAM_SIZES as readonly string[]).includes(q ?? '') ? (q as TeamSize) : '';
  });
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [state, setState] = useState<State>({ kind: 'idle' });

  const emailOk = EMAIL_RE.test(email.trim());
  const showEmailError = emailTouched && email.trim() !== '' && !emailOk;
  const ready = name.trim() && emailOk && company.trim() && teamSize && message.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setState({ kind: 'sending' });
    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name, email, company, team_size: teamSize, message, locale: lang, website }),
      });
      if (res.status === 429) {
        setState({ kind: 'error', reason: 'rate_limited' });
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean };
      if (!res.ok || !data.ok) throw new Error('generic');
      setState({ kind: 'done' });
      // the locale is the whole payload, never the person's data
      track('enterprise_contact_submit', { locale: lang });
    } catch {
      setState({ kind: 'error', reason: 'generic' });
    }
  };

  if (state.kind === 'done') {
    return (
      <div role="status" className="rounded-card border border-accent/40 bg-surface p-5">
        <p className="font-medium text-white">
          <span className="mr-2 text-accent" aria-hidden="true">✓</span>
          {f.done_title}
        </p>
        <p className="mt-1 text-body-sm text-frost">{f.done_text}</p>
      </div>
    );
  }

  const label = 'mb-1 block text-caption font-medium uppercase tracking-wide text-muted';
  const sending = state.kind === 'sending';

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="ct-name">{f.name}</label>
          <input id="ct-name" className="field" value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" />
        </div>
        <div>
          <label className={label} htmlFor="ct-email">{f.email}</label>
          <input
            id="ct-email"
            className="field"
            type="email"
            inputMode="email"
            placeholder={f.email_placeholder}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => setEmailTouched(true)}
            aria-invalid={showEmailError}
            aria-describedby={showEmailError ? 'ct-email-error' : undefined}
            required
            maxLength={200}
            autoComplete="email"
          />
          {showEmailError && (
            <p id="ct-email-error" role="alert" className="mt-1 text-caption" style={{ color: FORM_RED }}>
              {f.email_invalid}
            </p>
          )}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="ct-company">{f.company}</label>
          <input id="ct-company" className="field" value={company} onChange={(e) => setCompany(e.target.value)} required maxLength={160} autoComplete="organization" />
        </div>
        <div>
          <label className={label} htmlFor="ct-size">{f.team_size}</label>
          <select id="ct-size" className="field" value={teamSize} onChange={(e) => setTeamSize(e.target.value as TeamSize | '')} required>
            <option value="" disabled>{f.team_size_placeholder}</option>
            {TEAM_SIZES.map((s) => (
              <option key={s} value={s}>{f.team_sizes[s]}</option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <label className={label} htmlFor="ct-message">{f.message}</label>
        <textarea
          id="ct-message"
          className="field min-h-[132px] resize-y"
          placeholder={f.message_placeholder}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          required
          maxLength={4000}
        />
      </div>
      {/* honeypot: hidden from people, filled by bots */}
      <div className="absolute -left-[9999px] top-auto h-px w-px overflow-hidden" aria-hidden="true">
        <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} name="website" />
      </div>
      {state.kind === 'error' && (
        <p role="alert" className="text-body-sm" style={{ color: FORM_RED }}>
          {state.reason === 'rate_limited' ? f.rate_limited : f.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <button
          type="submit"
          className="btn-primary px-4 py-2 text-body-sm disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:brightness-100"
          disabled={sending || !ready}
        >
          {sending ? f.sending : f.submit}
        </button>
        <span className="text-caption text-muted">
          {f.privacy_a}
          <a href="/privacy/" className="underline decoration-border-2 underline-offset-2 hover:text-frost">{f.privacy_link}</a>
          {f.privacy_b}
        </span>
      </div>
    </form>
  );
}
