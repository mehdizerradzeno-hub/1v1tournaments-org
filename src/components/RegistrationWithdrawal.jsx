import { useRef, useState } from 'react';
import { Alert, Platform, Text } from 'react-native';
import { ActionButton } from './hub-ui.jsx';
import { submitTournamentSignup } from '../lib/tournamentHostingClient.js';

export default function RegistrationWithdrawal({ tournament, signup, onWithdrawn }) {
  const dialog = useRef(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const question = 'Withdraw from this tournament?';
  const detail = 'Your spot in ' + tournament.title + ' will be released. You can rejoin if registration is open and a spot is available.';

  async function confirm() {
    if (pending.current) return;
    pending.current = true;
    setError('');
    setBusy(true);
    try {
      const result = await submitTournamentSignup({
        tournamentSlug: tournament.slug, action: 'withdraw', signupId: signup.id,
      });
      dialog.current?.close();
      onWithdrawn(result);
    } catch (failure) {
      setError(failure.message || 'Refresh to check your registration before trying again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (Platform.OS !== 'web') return <>
    <ActionButton variant="secondary" disabled={busy} onPress={() => Alert.alert(question, detail, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Confirm withdrawal', style: 'destructive', onPress: confirm },
    ])}>{busy ? 'Withdrawing…' : 'Withdraw'}</ActionButton>
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
  </>;

  return <>
    <button className="pv-secondary" type="button" aria-haspopup="dialog"
      onClick={() => { setError(''); dialog.current.showModal(); }}>Withdraw</button>
    <dialog className="pv-withdraw" ref={dialog} aria-labelledby="withdraw-title" aria-describedby="withdraw-detail"
      onCancel={event => { if (pending.current) event.preventDefault(); }}>
      <h2 id="withdraw-title">{question}</h2>
      <p id="withdraw-detail">{detail}</p>
      {error && <div role="alert" className="pv-hint">{error}</div>}
      <button type="button" className="pv-secondary" disabled={busy} onClick={() => dialog.current.close()}>Cancel</button>
      <button type="button" className="pv-primary" disabled={busy} onClick={confirm}>
        {busy ? 'Withdrawing…' : 'Confirm withdrawal'}
      </button>
    </dialog>
  </>;
}
