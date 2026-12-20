import RegistrationWithdrawal from './RegistrationWithdrawal.jsx';
import { useRef, useState } from 'react';
import { entryState } from '../lib/playerEntry.js';
import { issueTournamentMatchTicket } from '../lib/tournamentHostingClient.js';
import { getPublicChampionLabel } from '../lib/publicBracketPresentation.js';
import CheckInScreen, { includeConfirmedSignup } from '../screens/CheckInScreen.jsx';
import { EventDate, EventSuit } from './PlayerDirectory.jsx';
import { Icon } from './TableArt.jsx';
import { TournamentInvite } from './TournamentInvite.jsx';
import { getConfirmedSponsors } from '../lib/sponsorPresentation.js';

function MatchLink({ slug, match, refresh }) {
  const pending = useRef(false);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  async function play() {
    if (pending.current) return;
    pending.current = true;
    setOpening(true);
    setFailed(false);
    try {
      const ticket = await issueTournamentMatchTicket({ slug, matchId: match.id });
      if (!ticket?.roomUrl) throw new Error('Missing match link');
      globalThis.location.assign(ticket.roomUrl);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }
  return <>
    <div className="pv-kicker"><Icon name="bracket"/>{match.round?.title || 'Your match'}</div>
    <h2>Your match is ready</h2>
    <p>{match.players?.map(p => p?.handle || p?.name).filter(Boolean).join(' vs ')}</p>
    <button className="pv-primary" onClick={play} disabled={opening}>{opening ? 'Opening…' : 'Open my match'} <Icon name="arrow"/></button>
    {failed && <div className="pv-hint" role="alert">We couldn’t open your table. <button className="pv-link" onClick={refresh}>Refresh match status</button></div>}
  </>;
}

function PlayerAction({ event, withdrawal, previousSignupId, stage, status, champion, signInPath, refresh, onJoined, onAccountChange, initialAccountMode, onSelect }) {
  const { account, currentMatch } = status;
  if (stage === 'loading') return <p role="status">Checking your tournament status…</p>;
  if (stage === 'error') return <>
    <h2>We couldn’t confirm your spot</h2>
    <button className="pv-secondary" onClick={refresh}><Icon name="refresh"/> Try again</button>
  </>;
  if (stage === 'host') return <>
    <h2>Host account</h2>
    <p>Use a player account to enter this tournament.</p>
    <a href="/admin" className="pv-secondary">Open host controls <Icon name="arrow"/></a>
  </>;
  if (stage === 'full') return <>
    <h2>Tournament full</h2>
    <p>Check back for an open spot before registration closes.</p>
    <button className="pv-secondary" onClick={refresh}>Refresh status</button>
  </>;
  if (stage === 'match') return <MatchLink key={currentMatch.id} slug={event.slug} match={currentMatch} refresh={refresh}/>;
  if (['join', 'signin', 'username', 'verify'].includes(stage)) return (
    <CheckInScreen key={stage + '-' + (account?.id || '')} slug={event.slug}
      initialAccountMode={initialAccountMode || 'login'}
      entry={{ event, account, previousSignupId, stage, onJoined, onAccountChange, emailRecovery: status.emailRecovery }}/>
  );
  if (stage === 'joined' || stage === 'opponent') return <>
    <div className="pv-success"><Icon name="check"/> Registered</div>
    <h2>{stage === 'opponent' ? 'Waiting for your opponent' : 'You’re on the roster'}</h2>
    <p>{stage === 'joined' && event.agenda?.[0]?.label === 'Check-in opens' && !status.bracketStatus
      ? 'Check-in opens at ' + event.agenda[0].time + '. ' : ''}
      Keep this page open. Your match will appear here automatically.</p>
    {withdrawal}
    <button className="pv-secondary" onClick={refresh}><Icon name="refresh" size={17}/> Refresh status</button>
  </>;
  if (['eliminated', 'champion', 'complete'].includes(stage)) return <>
    <div className="pv-kicker"><Icon name="cup"/>{stage === 'eliminated' ? 'Your result' : 'Final result'}</div>
    <h2>{stage === 'champion' ? 'You are the champion.' : stage === 'eliminated' ? 'You’ve been eliminated.' : 'Tournament complete'}</h2>
    {champion && <p>Champion · <strong>{champion}</strong></p>}
    <button className="pv-secondary" onClick={() => onSelect('bracket')}>View bracket <Icon name="bracket"/></button>
  </>;
  return <>
    <h2>{event.registrationStatus === 'coming-soon' ? 'Registration opens soon' : 'Registration closed'}</h2>
    {!account ? <><p>Already registered? Sign in to find your match.</p>
      <a className="pv-primary" href={signInPath}>Sign in <Icon name="arrow"/></a></> :
      <button className="pv-secondary" onClick={() => onSelect('bracket')}>View bracket <Icon name="bracket"/></button>}
  </>;
}

export function PlayerLobby({ event, game, summary, status, bracket, bracketState, registration, complete, live,
  result, refresh, onWithdrawn, withdrawn, onAccountChange, onJoined, receipt, signInPath, initialAccountMode, board, info, tabs, activeTab, onSelect }) {
  const data = status.data || {};
  const mine = receipt?.owner && receipt.owner === data.account?.id ? receipt : null;
  const roster = includeConfirmedSignup(summary.signups, data.signup || mine?.signup);
  const count = event.venueRoster ? roster.filter(r => r.category === 'participant').length : Math.max(roster.length, summary.count, mine?.count || 0);
  const capacity = Number(event.rosterCap) || null;
  const champion = getPublicChampionLabel(bracket) || result?.winner;
  const closing = ['archived', 'cancelled', 'deleted', 'draft'].includes(event.status) || live || bracket;
  const effective = closing ? { value: 'closed', label: 'Registration closed' } : registration;
  const entry = status.loading || bracketState.loading || summary.loading ? 'loading'
    : status.error || (!data.signup && !mine && !complete && (bracketState.error || summary.error)) ? 'error'
    : entryState({ status: data, registration: effective, bracket, complete, roster, receipt: mine });
  const stage = entry === 'join' && summary.full ? 'full' : entry;
  const own = roster.find(row => row.currentPlayer && row.accountId === data.account?.id);
  const withdrawal = stage === 'joined' && effective.value === 'open' && !complete && !status.error
    && !bracketState.error && !summary.error && !data.bracketStatus && summary.canWithdraw && own?.id
    ? <RegistrationWithdrawal key={own.id} tournament={event} signup={own} onWithdrawn={onWithdrawn}/> : null;
  const badge = complete ? 'Completed' : live ? 'Live now' : bracket ? 'Bracket published' : effective.label;
  const accepting = !complete && effective.value === 'open' && !summary.error && !bracketState.error && !summary.loading && !bracketState.loading;
  const confirmedSponsors = getConfirmedSponsors({ eventSlug: event.slug, gameSlug: event.gameSlug });
  function jump(tab) {
    onSelect(tab);
    globalThis.document?.getElementById('pv-details')?.scrollIntoView({ block: 'start' });
  }
  return <main className="pv">
    <div className="pv-invite-bar">
      <a className="pv-back" href="/tournaments"><Icon name="back" size={17}/> All tournaments</a>
      <TournamentInvite event={event} accepting={accepting}/>
    </div>
    <section className="pv-lobby">
      <div className="pv-description">
        <div className="pv-game"><EventSuit game={game.slug}/>{game.shortName}<span>·</span>{badge}</div>
        <h1>{event.title}</h1>
        <div className="pv-fact"><Icon name="calendar"/><EventDate event={event}/></div>
        {event.location && <div className="pv-fact"><Icon name="pin"/>{event.location}</div>}
        <div className="pv-fact"><Icon name="players"/>
          {summary.loading || summary.error ? 'Roster pending' : count + (capacity ? ' / ' + capacity : '') + ' players'}
          {event.venueRoster && <span>· {roster.filter(r => r.category === 'backup').length} / {event.backupCapacity} backups</span>}
          {event.format && <span>· {event.format.replaceAll('-', ' ')}</span>}
        </div>
      </div>
      <div className="pv-panel" aria-live="polite" aria-atomic="false">
        {withdrawn && !data.signup && data.account && <div className="pv-success" role="status"><Icon name="check"/> Registration withdrawn.</div>}
        <PlayerAction previousSignupId={summary.previousSignupId} withdrawal={withdrawal} {...{ event, stage, status: data, champion, refresh, signInPath, initialAccountMode, onJoined, onAccountChange }} onSelect={jump}/>
      </div>
    </section>
    <section id="pv-details">
      <nav className="pv-tabs" aria-label="Tournament details">{tabs.map(tab =>
        <button key={tab.id} aria-pressed={activeTab === tab.id} onClick={() => onSelect(tab.id)}>{tab.label}</button>
      )}</nav>
      <div className="pv-content">
        {activeTab === 'play' && <>
          <h2>Event details</h2>
          {event.detail && <p>{event.detail}</p>}
          {event.agenda?.length > 0 && <ul className="pv-agenda">{event.agenda.map((step,i) =>
            <li key={i}><span>{step.time}</span>{step.label}</li>
          )}</ul>}
          {!event.detail && !event.agenda?.length && <p>{event.format || game.name}</p>}
          {confirmedSponsors.length ? <section className="pv-sponsor-recognition" aria-labelledby="pv-confirmed-sponsors">
            <div className="pv-kicker"><span/>Confirmed sponsors</div>
            <h2 id="pv-confirmed-sponsors">Partners supporting this event</h2>
            <div className="pv-sponsor-grid">{confirmedSponsors.map(sponsor => (
              <a className="pv-sponsor-card" href={sponsor.website} key={sponsor.id} target="_blank" rel="noreferrer">
                {sponsor.logoUrl ? <img src={sponsor.logoUrl} alt={sponsor.logoAlt} /> : <span className="pv-sponsor-mark">{sponsor.name.slice(0, 1)}</span>}
                <span><strong>{sponsor.name}</strong><small>{sponsor.tier} · Visit website</small></span>
              </a>
            ))}</div>
          </section> : null}
        </>}
        {activeTab === 'info' && info}
        {activeTab === 'roster' && (summary.error ? <button className="pv-link" onClick={refresh}>Retry roster</button> :
          !roster.length ? <p>{summary.loading ? 'Loading players…' : 'No players yet.'}</p> :
          <ol className="pv-roster">{roster.map((p, i) => <li key={p.id || i}>{p.playerHandle || p.playerName}{p.currentPlayer ? ' (you)' : ''}</li>)}</ol>)}
        {activeTab === 'bracket' && (bracketState.error ? <button className="pv-link" onClick={refresh}>Retry bracket</button> :
          board || <p>{bracketState.loading ? 'Loading bracket…' : 'The bracket will appear here when the host publishes it.'}</p>)}
        {activeTab === 'results' && <><h2>{champion ? 'Champion · ' + champion : 'Results'}</h2>
          {complete ? board || <p>{result?.summary || 'This tournament is complete.'}</p> : <p>Final results will appear after the last match.</p>}</>}
      </div>
    </section>
  </main>;
}
