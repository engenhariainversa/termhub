import type { ReactNode } from 'react';
import { DICT, LANGS, useLang, type Dict } from '../i18n';
import { APP_URL, Site, SiteFooter, SiteHeader, trackCta } from '../Site';
import { useReveal } from '../useReveal';
import { ContactForm } from './ContactForm';
import { ENTERPRISE_COPY, type Status } from './copy';

/**
 * /enterprise (TER-1268) — termhub for companies: organizations (TER-1247) plus the support portal
 * whose tickets AI triages and agents fix (TER-1248/1249/1250), with a contact form. Every step and
 * item carries its status from the board (copy.ts): nothing still being built reads as available.
 */

const ORG_ICONS = ['@', '◎', '⌘', '⊘', '▦', '↗'];

/** Tiles fade up in sequence, capped so the last one never feels late. */
const revealDelay = (index: number) => ({ transitionDelay: `${Math.min(index * 60, 300)}ms` });

const STATUS_TONE: Record<Status, string> = {
  live: 'border-accent/50 text-accent',
  early: 'border-frost/40 text-frost',
  building: 'border-dashed border-border-2 text-muted',
};

function StatusTag({ status }: { status: Status }) {
  const { lang } = useLang();
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-field border px-2 py-0.5 text-caption ${STATUS_TONE[status]}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${status === 'building' ? 'border border-muted' : status === 'live' ? 'bg-accent' : 'bg-frost'}`} />
      {ENTERPRISE_COPY[lang].status[status]}
    </span>
  );
}

function Section({ id, title, lead, children }: { id?: string; title: string; lead?: string; children: ReactNode }) {
  const ref = useReveal<HTMLElement>();
  return (
    <section id={id} ref={ref} className="reveal scroll-mt-20 border-t border-border-2 py-16">
      <h2 className="text-heading-sm md:text-heading-lg">{title}</h2>
      {lead && <p className="mt-3 max-w-2xl text-body text-frost">{lead}</p>}
      <div className="mt-8">{children}</div>
    </section>
  );
}

function FlowStep({ step, title, text, status, index }: { step: number; title: string; text: string; status: Status; index: number }) {
  const ref = useReveal<HTMLLIElement>();
  return (
    <li ref={ref} style={revealDelay(index)} className="reveal relative flex flex-col rounded-card border border-border-2 bg-surface p-5 pt-6 hover:border-border/40">
      <span className="absolute -top-3 left-5 flex h-6 w-6 items-center justify-center rounded-full bg-border-2 text-caption font-medium text-accent">{step}</span>
      <h3 className="text-body">{title}</h3>
      <p className="mt-1.5 flex-1 text-body-sm text-frost">{text}</p>
      <div className="mt-4">
        <StatusTag status={status} />
      </div>
    </li>
  );
}

function OrgTile({ icon, title, text, index }: { icon: string; title: string; text: string; index: number }) {
  const ref = useReveal<HTMLLIElement>();
  return (
    <li ref={ref} style={revealDelay(index)} className="reveal rounded-card border border-border-2 bg-surface p-5 hover:border-border/40">
      <span aria-hidden="true" className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-field bg-border-2 font-mono text-body-sm text-accent">
        {icon}
      </span>
      <h3 className="text-body">{title}</h3>
      <p className="mt-1.5 text-body-sm text-frost">{text}</p>
    </li>
  );
}

function Page() {
  const { lang } = useLang();
  const c = ENTERPRISE_COPY[lang];
  return (
    <div className="min-h-full">
      <SiteHeader
        nav={
          <>
            <a href="/" className="nav-link">‹ {c.back}</a>
            <a href="#fluxo" className="nav-link">{c.nav.flow}</a>
            <a href="#organizacoes" className="nav-link">{c.nav.org}</a>
            <a href="#status" className="nav-link hidden lg:inline-flex">{c.nav.status}</a>
            <a href="#contato" className="nav-link">{c.nav.contact}</a>
          </>
        }
      />

      <main className="mx-auto max-w-page px-4 md:px-6">
        {/* hero */}
        <section className="pb-16 pt-14 md:pt-20">
          <p className="mb-4 inline-flex items-center gap-2 rounded-field border border-border-2 bg-canvas px-3 py-1 text-caption text-frost">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" /> {c.hero.badge}
          </p>
          <h1 className="max-w-4xl text-heading-lg [text-wrap:balance] md:text-display">
            {c.hero.title_a}
            <span className="text-accent">{c.hero.title_b}</span>.
          </h1>
          <p className="mt-5 max-w-2xl text-subheading text-frost">{c.hero.lead}</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href="#contato" className="btn-primary" onClick={trackCta('enterprise_contact', 'enterprise_hero')}>{c.hero.cta}</a>
            <a href="/security/" className="btn-ghost" onClick={trackCta('security', 'enterprise_hero')}>{c.hero.security}</a>
            {/* TER-1269: the app's guided onboarding; signed out, the app sends the person back here after the login */}
            <a href={`${APP_URL}/organizations/start`} className="btn-ghost" onClick={trackCta('enterprise_setup', 'enterprise_hero')}>{c.hero.setup}</a>
          </div>
          <p className="mt-3 max-w-2xl text-caption text-muted">{c.hero.hint}</p>
        </section>

        <Section id="fluxo" title={c.flow.title} lead={c.flow.lead}>
          <ol className="grid gap-5 pt-3 sm:grid-cols-2 lg:grid-cols-5">
            {c.flow.steps.map((s, i) => (
              <FlowStep key={s.title} step={i + 1} title={s.title} text={s.text} status={s.status} index={i} />
            ))}
          </ol>
        </Section>

        <Section id="organizacoes" title={c.org.title} lead={c.org.lead}>
          <div className="mb-6">
            <StatusTag status="early" />
          </div>
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {c.org.items.map((item, i) => (
              <OrgTile key={item.title} icon={ORG_ICONS[i]} title={item.title} text={item.text} index={i} />
            ))}
          </ul>
        </Section>

        <Section id="status" title={c.status_section.title} lead={c.status_section.lead}>
          <div className="grid gap-5 md:grid-cols-3">
            {c.status_section.groups.map((g) => (
              <div key={g.status} className="rounded-card border border-border-2 bg-surface p-5">
                <StatusTag status={g.status} />
                <ul className="mt-4 space-y-2.5 text-body-sm">
                  {g.items.map((item) => (
                    <li key={item} className="flex gap-2.5">
                      <span aria-hidden="true" className={g.status === 'building' ? 'text-muted' : 'text-accent'}>{g.status === 'building' ? '○' : '✓'}</span>
                      <span className="text-frost">{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <p className="mt-5 max-w-3xl text-caption text-muted">{c.status_section.note}</p>
        </Section>

        <section id="contato" className="scroll-mt-20 border-t border-border-2 pb-20 pt-16">
          <div className="grid gap-10 md:grid-cols-2">
            <div>
              <h2 className="text-heading-sm md:text-heading-lg">{c.contact.title}</h2>
              <p className="mt-4 max-w-xl text-body text-frost">{c.contact.lead}</p>
              <ul className="mt-5 space-y-2 text-body-sm">
                {c.contact.perks.map((p) => (
                  <li key={p} className="flex gap-2">
                    <span className="text-accent">✓</span>
                    <span className="text-frost">{p}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-card border border-border-2 bg-surface p-5">
              <h3 className="mb-4 text-subheading">{c.contact.form.title}</h3>
              <ContactForm />
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}

/** `Site` hands the page the main dictionary of the current language; this page's own copy is picked by the same language. */
const meta = (t: Dict) => ENTERPRISE_COPY[LANGS.find((l) => DICT[l] === t) ?? 'pt'].meta;

export function EnterprisePage() {
  return (
    <Site meta={meta}>
      <Page />
    </Site>
  );
}
