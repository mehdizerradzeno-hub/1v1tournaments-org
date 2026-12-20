import { useCallback, useEffect, useRef, useState } from 'react';
import { TournamentInvite } from '../components/TournamentInvite.jsx';
import { SponsorRecognition } from '../components/SponsorRecognition.jsx';
import Ten20Flyer from '../components/Ten20Flyer.jsx';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { ActionButton } from '../components/hub-ui.jsx';
import { buildTournamentAccountPath, signOutAccountConnectSession, watchVenueSignOut, resolveTournamentAccountDestination } from '../lib/accountConnect.js';
import { startVisibilityAwarePolling } from '../lib/visibilityPoller.js';
import { logoutPlayerAccount, venueRosterRequest } from '../lib/tournamentHostingClient.js';

const phases = { registration: 'Registration', 'check-in': 'Check-in open', finalized: 'Roster finalized',
  live: 'In progress', complete: 'Event completed' };
const labels = { participant: 'Participants', backup: 'Backups' };
const gold = '#efbc62';
const muted = '#bdb7ad';

function download(blob, slug) {
  const link = globalThis.document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = slug + '-participants.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function useVenueRoster(slug, admin, accountId, token) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState('');
  const [replace, setReplace] = useState(null);
  const [caps, setCaps] = useState(null);
  const [accessLost, setAccessLost] = useState(false);
  const [syncError, setSyncError] = useState('');
  // A later action supersedes earlier reads. Discard any late result after navigation.
  const request = useRef(null);
  const writing = useRef(false);
  const revision = useRef(null);

  const clearSelection = useCallback(() => {
    setConfirm('');
    setReplace(null);
    setCaps(null);
  }, []);

  const accept = useCallback(result => {
    if (revision.current !== null && revision.current !== result.revision) {
      clearSelection();
      setMessage('');
      setError('');
    }
    revision.current = result.revision;
    setData(result);
    setSyncError('');
  }, [clearSelection]);

  const denyAccess = useCallback(() => {
    setAccessLost(true);
    setData(null);
    setMessage('');
    clearSelection();
  }, [clearSelection]);

  useEffect(() => {
    if (accessLost) return undefined;
    let active = true;
    async function refresh() {
      if (writing.current) return;
      const id = Symbol();
      request.current = id;
      try {
        const result = await venueRosterRequest(slug, admin, null, token, accountId);
        if (active && request.current === id) accept(result);
      } catch (err) {
        if (!active || request.current !== id) return;
        if ([401, 403, 404, 409].includes(err.status)) denyAccess();
        setSyncError('Could not refresh the roster. ' + err.message);
      } finally {
        if (request.current === id) request.current = null;
      }
    }
    const stop = startVisibilityAwarePolling(refresh, admin ? 8000 : 15000, { pageTarget: globalThis.window });
    return () => {
      active = false;
      request.current = null;
      writing.current = false;
      stop();
    };
  }, [slug, admin, accountId, token, accept, denyAccess, accessLost]);

  async function send(action, fields = {}, feedback = 'Roster updated.') {
    if (writing.current || (!action && request.current)) return;
    writing.current = true;
    const id = Symbol();
    request.current = id;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await venueRosterRequest(slug, admin, action ? {
        action, ...fields, ...(admin ? { revision: data.revision } : {}),
      } : null, token, accountId);
      if (request.current !== id) return;
      if (action === 'export-csv') download(result, slug);
      else accept(result);
      setMessage(feedback);
      clearSelection();
    } catch (err) {
      if (request.current !== id) return;
      if ([401, 404].includes(err.status) || (admin && err.status === 403)
          || (!action && [403, 409].includes(err.status))) denyAccess();
      if (err.status === 409) clearSelection();
      setError(err.message);
    } finally {
      if (request.current === id) {
        request.current = null;
        writing.current = false;
        setBusy(false);
      }
    }
  }

  return { data, accessLost, busy, message, error, syncError, send, confirm, setConfirm, replace, setReplace, caps, setCaps };
}

export default function VenueScreen({ event, account, verification, admin = false, token = '', onExit }) {
  const { slug } = event;
  const { width } = useWindowDimensions();
  const { data: roster, accessLost, busy, message, error, syncError, send, confirm, setConfirm, replace, setReplace, caps, setCaps }
    = useVenueRoster(slug, admin, account?.id, token);
  // Keep the render model defined while loading. Controls still require a server response.
  const data = roster ?? {};
  const rows = data.signups || [];
  const mine = rows.find(row => row.currentPlayer && account);
  const absent = rows.find(row => row.id === replace);
  const checkIn = data.phase === 'check-in';
  const final = data.finalized;
  const duplicates = admin && rows.some(row => row.duplicateHandle);
  const canFinalize = !duplicates && data.participant >= event.minimumPlayers
    && rows.every(row => row.category === 'backup' || row.attendance === 'checked-in');
  const path = resolveTournamentAccountDestination('/check-in/' + slug);
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  useEffect(() => {
    if (Platform.OS !== 'web' || !account) return undefined;
    return watchVenueSignOut();
  }, [account]);

  async function signOut() {
    if (busy || leaving) return;
    setLogoutError('');
    setLeaving(true);
    try {
      await signOutAccountConnectSession(logoutPlayerAccount);
      globalThis.location.replace(path);
    } catch {
      setLogoutError('Could not sign out. Please try again.');
      setLeaving(false);
    }
  }

  function button(label, press, variant = 'secondary', disabled = false) {
    return <ActionButton disabled={busy || leaving || disabled} onPress={press} variant={variant}>{label}</ActionButton>;
  }

  function playerControls() {
    if (account?.hostApproved) return <ActionButton href={'/admin/tournaments?event=' + slug}>Manage roster</ActionButton>;
    if (verification.loading) return <Text style={s.copy}>Checking your account…</Text>;
    if (account && account.emailVerification?.status !== 'verified') {
      return <>
        <Text style={s.heading}>Verify your email</Text>
        <Text style={s.copy}>Enter the six-digit code sent to your account email. It expires in 15 minutes.</Text>
        <TextInput style={s.input} accessibilityLabel="Verification code" placeholder="Verification code"
          placeholderTextColor={muted} keyboardType="number-pad" autoComplete="one-time-code"
          value={verification.code} onChangeText={value => verification.setCode(value.replace(/\D/g, '').slice(0, 6))} />
        <View style={s.buttons}>
          {button('Verify email', verification.submit, 'primary', verification.busy || verification.code.length !== 6)}
          {button('Send another code', verification.resend, 'secondary', verification.busy)}
        </View>
        {verification.error ? <Text accessibilityRole="alert" style={s.copy}>{verification.error}</Text> : null}
        {verification.message ? <Text accessibilityLiveRegion="polite" style={s.date}>{verification.message}</Text> : null}
      </>;
    }
    if (!account || account.usernameRequired) {
      return <ActionButton href={buildTournamentAccountPath(path, account ? 'manage' : 'signin')}>
        {account ? 'Finish account setup' : 'Sign in to register'}
      </ActionButton>;
    }
    return <>
      <Text style={s.heading}>{mine ? (mine.category === 'participant' ? 'Participant confirmed' : 'Backup confirmed') : 'Signed in as @' + account.playerName}</Text>
      {mine && <Text style={s.copy}>@{account.playerName}  ·  {mine.attendance === 'pending' ? 'Check in with the host on arrival.' : mine.attendance}</Text>}
      {!final && <Text style={s.copy}>We’ll confirm your Spades account in person at check-in.</Text>}
      {!data.open ? <Text style={s.copy}>Registration closed. Contact the organizer for help.</Text> :
        confirm === 'withdraw' && mine ? <>
          <Text style={s.heading}>Withdraw from this event?</Text>
          <Text style={s.copy}>Your {mine.category} spot will be released. Your account and event history stay intact.</Text>
          <View style={s.buttons}>
            {button('Confirm withdrawal', () => send('withdraw', { signupId: mine.id }, 'Registration withdrawn.'), 'danger')}
            {button('Keep my spot', () => setConfirm(''))}
          </View>
        </> : <>
          <View style={s.buttons}>
            {Object.keys(labels).map(category => {
              if (category === mine?.category) return null;
              const full = data[category] >= data[category + 'Capacity'];
              const label = (mine ? 'Switch to ' : 'Register as ') + category;
              return <ActionButton key={category} variant={category === 'participant' ? 'primary' : 'secondary'}
                disabled={busy || leaving || full || (mine && mine.attendance !== 'pending')}
                onPress={() => send(mine ? 'switch' : 'register', mine ? { signupId: mine.id, category } : { category },
                  mine ? 'Registration changed.' : 'Registration saved.')}>
                {full ? labels[category] + ' full' : label}
              </ActionButton>;
            })}
            {mine && button('Withdraw', () => setConfirm('withdraw'), 'danger')}
          </View>
        </>}
    </>;
  }

  function desk() {
    if (final) return <>
      <Text style={s.heading}>{data.participant} eligible participants</Text>
      <Text style={s.copy}>The roster is frozen. Only checked-in participants appear in the game entry file.</Text>
      <View style={s.buttons}>
        {button('Export final CSV', () => send('export-csv', {}, 'CSV downloaded.'), 'primary')}
        {data.phase === 'finalized' && button('Start event', () => send('start'))}
        {data.phase === 'live' && button('Complete event', () => send('complete'))}
      </View>
    </>;
    if (confirm === 'finalize') return <>
      <Text style={s.heading}>Finalize {data.participant} participants?</Text>
      <Text style={s.copy}>This permanently locks both lists. Backups are excluded from the export.</Text>
      <View style={s.buttons}>
        {button('Confirm final roster', () => send('finalize-roster', {}, 'Final roster saved.'), 'primary')}
        {button('Cancel', () => setConfirm(''))}
      </View>
    </>;
    return <>
      <Text style={s.heading}>Organizer controls</Text>
      <Text style={s.copy}>Verify each game username in person. Confirm missing names separately before transfer.</Text>
      {duplicates && <Text accessibilityRole="alert" style={s.date}>Resolve duplicate participant game usernames before finalizing.</Text>}
      <Text style={s.copy}>Participants checked in · {rows.filter(row => row.category === 'participant' && row.attendance === 'checked-in').length} · {rows.filter(row => row.attendance === 'absent').length} absent</Text>
      <View style={s.buttons}>
        {button(data.locked ? 'Unlock registration' : 'Lock registration', () => send('set-lock', { locked: !data.locked }))}
        {!checkIn ? button('Open check-in', () => send('open-check-in'), 'primary') :
          button('Finalize roster', () => setConfirm('finalize'), 'primary', !canFinalize)}
        {button('Capacity', () => setCaps(caps ? null : [String(data.participantCapacity), String(data.backupCapacity)]))}
      </View>
      {caps && <>
        {Object.values(labels).map((label, i) => <View key={label}>
          <Text style={s.copy}>{label}</Text>
          <TextInput style={s.input} accessibilityLabel={label} inputMode="numeric" value={caps[i]}
            onChangeText={value => setCaps(caps.map((v, j) => j === i ? value : v))} />
        </View>)}
        {button('Save limits', () => send('configure', { participantCapacity: Number(caps[0]), backupCapacity: Number(caps[1]) }))}
      </>}
    </>;
  }

  function manage(row) {
    const signupId = row.id;
    const backup = row.category === 'backup';
    const checked = row.attendance === 'checked-in';
    const noShow = row.attendance === 'absent';
    const act = (action) => () => send(action, { signupId }, row.playerName + ' updated.');
    if (confirm === signupId) return <View style={s.buttons}>
      {button('Confirm removal', act('remove-registration'), 'danger')}
      {button('Cancel', () => setConfirm(''))}
    </View>;
    return <>
      <View style={s.buttons}>
        {checkIn && !checked && button('Check in', act('check-in'), 'primary')}
        {checkIn && !noShow && button('Absent', act('mark-absent'))}
        {backup ? button('Promote', act('promote-backup'), 'secondary',
          (checkIn && !checked) || data.participant >= data.participantCapacity)
          : noShow ? button('Replace', () => setReplace(signupId), 'primary')
            : button('Move to backup', act('demote-participant'), 'secondary', data.backup >= data.backupCapacity)}
        {button('Remove', () => setConfirm(signupId), 'danger')}
      </View>
      {absent === row && <>
        <Text style={s.copy}>Select a checked-in backup to replace {row.playerName}.</Text>
        {rows.filter(r => r.category === 'backup' && r.attendance === 'checked-in').map(r =>
          <ActionButton key={r.id} disabled={busy} onPress={() => send('replace', { signupId, backupId: r.id }, r.playerName + ' promoted.')}>
            Promote {r.playerName}
          </ActionButton>)}
        {button('Cancel', () => setReplace(null))}
      </>}
    </>;
  }

  if (accessLost) return <View style={[s.page, s.center]}>
    <Text accessibilityRole="alert" style={s.copy}>Roster unavailable. Reload and sign in with an authorized account.</Text>
    {admin ? <ActionButton href="/account">Account</ActionButton>
      : <ActionButton href={buildTournamentAccountPath(path)}>Sign in</ActionButton>}
  </View>;

  return <ScrollView style={s.page} contentContainerStyle={s.center}>
    <View style={[s.wrap, width < 375 && { padding: 12 }]}>
      <View style={s.line}>
        <Text style={s.brand}>1V1   /   SPADES</Text>
        <View style={s.buttons}>
          {button('Refresh', () => send(null, {}, 'Roster refreshed.'))}
          {!admin && account && Platform.OS === 'web' && button(leaving ? 'Signing out…' : 'Sign out', signOut)}
        </View>
      </View>
      {logoutError ? <Text accessibilityRole="alert" style={s.date}>{logoutError}</Text> : null}
      <Text style={s.title}>{event.title}</Text>
      <Ten20Flyer event={event} />
      <SponsorRecognition eventSlug={event.slug} gameSlug={event.gameSlug} compact />
      {Platform.OS === 'web' && !admin && <div className="pv" style={{
        '--gold':gold, '--muted':muted, '--line':'#38342d', '--surface':'#171719', padding:0, margin:0,
      }}><TournamentInvite event={event} accepting={Boolean(data.open)}/></div>}
      <Text style={s.date}>{new Date(event.date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: event.timeZone })}</Text>
      <Text style={s.copy}>{event.summary}</Text>
      {syncError ? <Text accessibilityRole="alert" style={s.date}>{syncError}</Text> : null}
      {!roster && !error && !syncError && <Text style={s.copy}>Loading roster…</Text>}
      {roster && <>
        <View style={s.metrics}>
          {Object.keys(labels).map(key => <View key={key} style={[s.panel, s.metric]}>
            <Text style={s.copy}>{labels[key]}</Text>
            <Text style={s.number}>{data[key]} / {data[key + 'Capacity']}</Text>
            <View style={s.track}><View style={{ height: 4, backgroundColor: gold, width: (100 * data[key] / (data[key + 'Capacity'] || 1)) + '%' }} /></View>
          </View>)}
        </View>
        <View style={s.panel}>
          <Text style={s.brand}>{phases[data.phase]}{!final && (data.open ? '  ·  Open signup' : '  ·  Signup closed')}</Text>
          {admin ? desk() : playerControls()}
          {!admin && <Text style={s.copy}>Backups check in at the venue. A backup plays only if the organizer promotes them.</Text>}
        </View>
      </>}
      {error ? <Text accessibilityRole="alert" style={[s.copy, { color: '#ffaaa2' }]}>{error}</Text> : null}
      {message ? <Text accessibilityLiveRegion="polite" style={s.date}>{message}</Text> : null}
      {roster && <View style={width >= 900 ? s.metrics : s.stack}>
        {Object.keys(labels).map(key => <View style={[s.panel, width >= 900 && s.metric]} key={key}>
          <Text style={s.heading}>{labels[key]}  ·  {data[key]}</Text>
          {!data[key] && <Text style={s.copy}>No registrations yet.</Text>}
          {rows.filter(r => r.category === key).map((row, i) => <View key={row.id} style={s.row}>
            <View style={s.line}>
              <Text style={s.name}>{String(i + 1).padStart(2, '0')}   {row.playerName}{row.currentPlayer ? '  ·  You' : ''}</Text>
              {admin && <Text style={s.date}>{row.attendance}</Text>}
            </View>
            {admin && <Text style={row.duplicateHandle ? s.date : s.copy}>
              {row.duplicateHandle ? 'Duplicate game username · ' : 'Game username · '}{row.gameUsername || 'Not supplied'}
            </Text>}
            {admin && !final && manage(row)}
          </View>)}
        </View>)}
      </View>}
      <View style={s.buttons}>
        {admin && button('Event selector', onExit)}
        {!admin && account && <ActionButton href={buildTournamentAccountPath(path, 'manage')} variant="secondary">Account</ActionButton>}
        <ActionButton href={admin ? path : '/tournaments'} variant="secondary">{admin ? 'Player page' : 'All events'}</ActionButton>
      </View>
    </View>
  </ScrollView>;
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#0b0b0c' },
  center: { alignItems: 'center' },
  wrap: { width: '100%', maxWidth: 1024, gap: 14, padding: 20, paddingBottom: 80 },
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  brand: { color: gold, fontSize: 13, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase' },
  title: { color: '#fff9f0', fontSize: 33, fontWeight: '900', letterSpacing: -1 },
  heading: { color: '#fff9f0', fontWeight: '800', fontSize: 21 },
  name: { color: '#fbf6ef', fontWeight: '600', fontSize: 16, flexShrink: 1 },
  date: { color: gold, fontSize: 15, fontWeight: '600' },
  copy: { color: muted, fontSize: 15, lineHeight: 21 },
  metrics: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  stack: { gap: 12 },
  metric: { flex: 1, minWidth: 0 },
  panel: { backgroundColor: '#171719', borderColor: '#38342d', borderWidth: 1, borderRadius: 16, padding: 14, gap: 12 },
  number: { color: '#fff9f0', fontSize: 24, fontWeight: '800' },
  track: { backgroundColor: '#393531', borderRadius: 4, overflow: 'hidden' },
  input: { backgroundColor: '#0d0d0e', color: '#fff', borderRadius: 9, padding: 12, minHeight: 46, fontSize: 16, minWidth: 0, width: '100%' },
  buttons: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  row: { gap: 10, paddingVertical: 10, borderTopColor: '#393530', borderTopWidth: 1 },
});
