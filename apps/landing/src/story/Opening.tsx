import { ENTERPRISE_COPY, TEAM_SIZES } from '../enterprise/copy';
import { useLang } from '../i18n';
import { STORY_COPY } from './copy';
import { AGENTS, type StoryPath } from './path';
import { useStory } from './state';

/**
 * "Como você vai usar o termhub?" in the hero (TER-1334). The first answer picks the path and opens a
 * second, optional question that only changes examples (the agent in the mocks, or the team size the
 * contact form receives); answering it, or "Começar a história", scrolls to chapter 1.
 */
export function Opening() {
  const { lang } = useLang();
  const o = STORY_COPY[lang].opening;
  const { path, agent, team, choosePath, chooseAgent, chooseTeam, startStory } = useStory();

  // a plain function, not a component: a component declared here would remount, and drop focus, on every render
  const choice = (value: StoryPath, label: string, hint: string) => (
    <button
      key={value}
      type="button"
      aria-pressed={path === value}
      onClick={() => choosePath(value, 'question')}
      className={`hover-tint flex flex-1 flex-col items-start rounded-card border px-4 py-3 text-left transition duration-150 coarse:min-h-11 ${
        path === value ? 'border-accent bg-border-2/60' : 'border-border-2 bg-canvas hover:border-border/40'
      }`}
    >
      <span className="text-body font-medium text-white">{label}</span>
      <span className="mt-0.5 text-caption text-muted">{hint}</span>
    </button>
  );

  const chip = (selected: boolean) =>
    `hover-tint tap rounded-full border px-3 py-1 text-body-sm transition duration-150 ${selected ? 'border-accent text-white' : 'border-border-2 text-frost hover:text-white'}`;

  return (
    <div className="mt-5 rounded-card border border-border-2 bg-surface p-4 sm:mt-7 md:p-5" role="group" aria-labelledby="opening-q">
      <p id="opening-q" className="text-subheading font-medium text-white">
        {o.question}
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        {choice('individual', o.individual, o.individual_hint)}
        {choice('empresa', o.empresa, o.empresa_hint)}
      </div>

      {path === 'individual' && (
        <div className="mt-4" role="group" aria-labelledby="opening-agent">
          <p id="opening-agent" className="text-body-sm text-frost">{o.agent_q}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {AGENTS.map((a) => (
              <button
                key={a}
                type="button"
                aria-pressed={agent === a}
                className={chip(agent === a)}
                onClick={() => {
                  chooseAgent(a);
                  startStory();
                }}
              >
                {o.agents[a]}
              </button>
            ))}
          </div>
        </div>
      )}

      {path === 'empresa' && (
        <div className="mt-4" role="group" aria-labelledby="opening-team">
          <p id="opening-team" className="text-body-sm text-frost">{o.team_q}</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {TEAM_SIZES.map((size) => (
              <button
                key={size}
                type="button"
                aria-pressed={team === size}
                className={chip(team === size)}
                onClick={() => {
                  chooseTeam(size);
                  startStory();
                }}
              >
                {ENTERPRISE_COPY[lang].contact.form.team_sizes[size]}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        {path && path !== 'tudo' ? (
          <button type="button" className="btn-primary px-4 py-1.5 text-body-sm" onClick={startStory}>
            {o.start} ↓
          </button>
        ) : null}
        <button
          type="button"
          className="section-link"
          aria-pressed={path === 'tudo'}
          onClick={() => choosePath('tudo', 'question', { scroll: true })}
        >
          {o.all} ↓
        </button>
      </div>
    </div>
  );
}
