import { useEffect, useRef, useState } from 'react';
import { fetchSignupSummary } from '../lib/tournamentHostingClient.js';
import { useRouter } from 'expo-router';
import { eventFromInvite, searchSchedule } from '../lib/playerEntry.js';
import { formatDateLine } from '../lib/format.js';
import { getPublicEventAction, getPublicGamePresentation } from '../lib/publicPresentationCatalog.js';
import { Icon, Suit, TableArt } from './TableArt.jsx';
import '../styles/playerView.css';

export function PlayerHeader({ account, accountPath, loading, items, founder }) {
  const [open, setOpen] = useState(false);
  const main = ['Tournaments', 'Games', 'Results'];
  const player = account?.username || account?.playerHandle || account?.playerName;
  return <header className="pv-header" onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}>
    <a href="/" className="pv-brand" aria-label="1v1 Tournaments home">
      <span className="pv-mark"><Suit size={32} /><i>1</i></span><strong>1v1</strong> Tournaments
    </a>
    <nav aria-label="Main" className="pv-nav">{main.map(label =>
      <a href={items.find(item => item.label === label)?.href} key={label}>{label}</a>
    )}</nav>
    <div className="pv-tools">
      {account?.hostApproved ? <a className="pv-host" href="/admin">Admin</a> : null}
      <a className="pv-user" href={accountPath}><Icon name="user" size={17}/><span>{loading ? 'Account' : player || (account ? 'Profile' : 'Sign in')}</span></a>
      <button type="button" className="pv-icon" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'close' : 'menu'} size={22}/></button>
      {open && <>
        <button className="pv-dismiss" aria-label="Dismiss menu" tabIndex={-1} onClick={() => setOpen(false)} />
        <nav aria-label="More" className="pv-menu">
          {items.map(item => <a key={item.label} href={item.label === 'Profile' ? accountPath : item.href} onClick={() => setOpen(false)}>{item.label}</a>)}
          <a href="/leagues">Leagues</a>
          {account?.hostApproved && <a href="/admin">Admin</a>}
          {founder && <a href="/admin/analytics">Analytics Hub</a>}
        </nav>
      </>}
    </div>
  </header>;
}

export function EventSuit({ game }) {
  if (!['spades', 'euchre'].includes(game)) return <span aria-hidden="true" className="pv-suit"><Icon name="cup"/></span>;
  const red = game === 'euchre';
  return <span aria-hidden="true" className={'pv-suit ' + (red ? 'red' : '')}>
    <span>{red ? 'J' : 'A'}</span><Suit size={26} red={red} />
  </span>;
}

export function EventDate({ event }) {
  return <>{formatDateLine(event.date, event.timeZone || undefined, event.timeZoneLabel || event.timeZone || 'ET').replace(' • ', ' · ')}</>;
}

// Only request status for visible standard events. Refresh on a schedule
// update, restored page or a write in a sibling tab. No extra polling timer.
function ScheduleItem({ event, now, feed }) {
  const item = useRef(null);
  const [seat, setSeat] = useState(null);
  useEffect(() => {
    if (event.status === 'live' || event.slug.startsWith('venue-r2-')
      || !['spades', 'euchre'].includes(event.gameSlug)) return;
    let version = 0;
    let visible = false;
    const load = (changed = false) => {
      const request = ++version;
      if (!changed && (!visible || document.hidden)) return;
      fetchSignupSummary({ slug: event.slug, card: true }).then(summary => {
        if (version === request) setSeat({
          count: summary.signupCount,
          registered: summary.registered,
        });
      }).catch(() => { if (version === request) setSeat(null); });
    };
    const sync = e => {
      if (e.persisted) load();
      if (e.key === 'hub-roster-change' && e.newValue === event.slug) load(true);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) load();
    });
    observer.observe(item.current);
    window.addEventListener('storage', sync);
    window.addEventListener('pageshow', sync);
    return () => {
      version++;
      observer.disconnect();
      window.removeEventListener('storage', sync);
      window.removeEventListener('pageshow', sync);
    };
  }, [event.slug, event.status, event.gameSlug, feed]);
  const registered = seat?.registered && event.status !== 'live';
  const count = seat?.count ?? event.registeredCount;
  const game = getPublicGamePresentation(event.gameSlug);
  const action = getPublicEventAction({ ...event, registeredCount: count }, game);
  const live = event.status === 'live';
  const join = !registered && !live && new Date(event.date).getTime() > now && action.label === 'Register';
  const label = registered ? 'Manage' : live ? 'View bracket' : join ? 'Join' : 'View event';
  const path = join ? action.href : '/tournaments/' + event.slug;
  return <li ref={item}>
    <a className="pv-event" href={path}>
      <EventSuit game={event.gameSlug}/>
      <div className="pv-name">
        <div className="pv-meta">{game.shortName} <span aria-hidden="true">·</span> <span className={registered || live || join ? 'pv-open' : ''}>{registered ? 'Registered' : live ? 'Live now' : join ? 'Open' : event.registrationStatus === 'closed' ? 'Registration closed' : 'Scheduled'}</span></div>
        <h3>{event.title}</h3>
        <div className="pv-fact"><Icon name="calendar" size={16}/><EventDate event={event}/></div>
      </div>
      <div className="pv-seats">
        {event.rosterCap && <span className="pv-fact"><Icon name="players" size={17}/>{count == null ? event.rosterCap + ' seats' : count + ' / ' + event.rosterCap + ' players'}</span>}
        {event.format && <span>{event.format.replaceAll('-', ' ')}</span>}
      </div>
      <span className={join ? 'pv-primary' : 'pv-secondary'}>{label}<Icon name="arrow" size={17}/></span>
    </a>
  </li>;
}

export function PlayerDirectory({ events, now, activeGame, selectGame, feed, reload }) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const router = useRouter();
  const invite = eventFromInvite(query);
  const filtered = searchSchedule(events, query);
  const games = ['spades', 'euchre'];
  const invalidLink = !invite && /^(https?:|\/)|:\/\//i.test(query.trim());
  function find(event) {
    event.preventDefault();
    if (invite) {
      router.push(invite);
      return;
    }
    if (invalidLink) return;
    if (query.trim() && filtered.length === 1) {
      router.push('/tournaments/' + filtered[0].slug);
      return;
    }
    if (query.trim() && !filtered.length) setError('Check the event name or paste the link from your host.');
    else globalThis.document?.getElementById('event-list')?.focus();
  }
  const noEvents = !filtered.length && !invite && !invalidLink;
  return <main className="pv">
    <section className="pv-hero">
      <TableArt/>
      <div className="pv-copy">
        <div className="pv-kicker"><span/>HEAD-TO-HEAD CARD GAMES</div>
        <h1>Find your <em>tournament</em></h1>
        <p>Choose an event below or use your host’s invite link.</p>
        <form onSubmit={find} className="pv-search" role="search">
          <Icon name="search" size={22}/>
          <input type="text" aria-label="Search tournaments or paste an invite link" autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="Event name or invite link" value={query}
            onChange={e => { setQuery(e.target.value); setError(''); }} />
          {query && <button type="button" className="pv-icon" aria-label="Clear search" onClick={() => { setQuery(''); setError(''); }}><Icon name="close" size={17}/></button>}
          <button className="pv-primary" type="submit" disabled={invalidLink}>{invite ? 'Open' : 'Find'} <Icon name="arrow"/></button>
        </form>
        {(invalidLink || error) && <div className="pv-hint" role="alert">{invalidLink ? 'Use a tournament or check-in link from 1v1tournaments.org.' : error}</div>}
      </div>
    </section>
    <section id="event-list" tabIndex={-1} className="pv-schedule">
      <div className="pv-heading">
        <h2>{invite ? 'Your invitation' : query.trim() ? 'Search results' : 'Tournament schedule'}</h2>
        {!invite && <div className="pv-filters" role="group" aria-label="Filter by game">
          {['all', ...games].map(slug => <button type="button" key={slug} aria-pressed={slug === activeGame} onClick={() => { setError(''); selectGame(slug); }}>
            {slug !== 'all' && <Suit red={slug === 'euchre'} size={15}/>}{slug === 'all' ? 'All games' : getPublicGamePresentation(slug).shortName}
          </button>)}
        </div>}
      </div>
      <div aria-live="polite">
        {invite ? <a className="pv-event" href={invite}><Icon name="cup"/><strong>Open invited tournament</strong><Icon name="arrow"/></a>
        : invalidLink ? null
        : feed.status === 'loading' ? <div className="pv-empty">Loading tournaments…</div>
        : feed.status === 'error' ? <div className="pv-empty">We couldn’t load the schedule. <button type="button" className="pv-link" onClick={reload}>Try again</button></div>
        : <>
          {feed.status === 'stale' && <p>Showing the last available schedule. <button className="pv-link" onClick={reload}>Refresh</button></p>}
          {noEvents ? <div className="pv-empty">
            <Icon name="calendar" size={26}/><div><h3>{query.trim() ? 'No matching events' : 'No upcoming ' + (activeGame === 'all' ? '' : getPublicGamePresentation(activeGame)?.shortName + ' ') + 'tournaments'}</h3>
            <p>{query.trim() || activeGame !== 'all' ? 'Try a different name or game.' : 'Private events open directly from your invitation.'}</p></div>
            {query.trim() || activeGame !== 'all' ? <button type="button" className="pv-link" onClick={() => { setQuery(''); setError(''); selectGame('all'); }}>Clear filters</button> : <a className="pv-link" href="/games">Browse games <Icon name="arrow" size={16}/></a>}
          </div> : <ul className="pv-events">{filtered.map(event => <ScheduleItem key={event.slug} event={event} now={now} feed={feed.events}/>)}</ul>}
        </>}
      </div>
      <div className="pv-bottom"><a href="/hosting"><Icon name="cup" size={18}/> Host a tournament</a><a href="/results">Past results <Icon name="arrow" size={16}/></a></div>
    </section>
  </main>;
}
