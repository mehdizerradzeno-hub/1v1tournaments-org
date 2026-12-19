import { useMemo, useRef, useState } from 'react';
import { drawInvitePng, qrArtwork, tournamentInviteUrl } from '../lib/tournamentInvite.js';
import { Icon } from './TableArt.jsx';

export function TournamentInvite({ event, accepting }) {
  const dialog = useRef(null);
  const input = useRef(null);
  const [message, setMessage] = useState('');
  const url = tournamentInviteUrl(event.slug);
  const art = useMemo(() => qrArtwork(url), [url]);
  if (!url || event.deleted || event.cancelledAt || ['cancelled', 'deleted', 'draft'].includes(event.status)) return null;

  async function copy() {
    try {
      await globalThis.navigator.clipboard.writeText(url);
      setMessage('Link copied.');
    } catch {
      input.current?.select();
      setMessage('Copy the selected link to share it.');
    }
  }

  function download() {
    const anchor = document.createElement('a');
    try {
      anchor.href = drawInvitePng(art, document.createElement('canvas'));
      anchor.download = event.slug + '-qr.png';
    } catch {
      anchor.href = art.uri;
      anchor.download = event.slug + '-qr.svg';
    }
    anchor.click();
  }

  return <>
    <button className="pv-invite-open" type="button" aria-haspopup="dialog"
      onClick={() => { setMessage(''); dialog.current.showModal(); }}>
      <Icon name="share" size={16}/> Share QR code
    </button>
    <dialog className="pv-invite" ref={dialog} aria-labelledby="pv-invite-name">
      <div className="pv-invite-head">
        <span className="pv-kicker">{accepting ? 'Scan to join' : 'Scan to view event'}</span>
        <button type="button" className="pv-icon" aria-label="Close QR code" onClick={() => dialog.current.close()}><Icon name="close"/></button>
      </div>
      <h2 id="pv-invite-name">{event.title}</h2>
      <img src={art.uri} alt={'QR code for ' + event.title} width="292" height="292"/>
      <p>{event.venueRoster ? 'Open this event to view registration and check-in. Private events require an invited account.' : accepting ? 'Scan with your phone camera, sign in and tap Join tournament.' : 'Open this tournament to check your match or see the bracket.'}</p>
      <input aria-label="Tournament link" readOnly value={url} ref={input} onFocus={e => e.target.select()}/>
      <div className="pv-invite-actions">
        <button type="button" className="pv-secondary" onClick={copy}>Copy link</button>
        <button type="button" className="pv-primary" onClick={download}>Save QR code</button>
      </div>
      <div className="pv-invite-status" role="status">{message}</div>
    </dialog>
  </>;
}
