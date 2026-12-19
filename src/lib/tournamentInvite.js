import { toQR } from 'toqr';
import { tournamentOrigin } from './downloadLinks.js';
import { resolveTournamentAccountDestination } from './accountConnect.js';

// Share only the event route, never the current address, session or match ticket.
export function tournamentInviteUrl(slug) {
  if (typeof slug !== 'string' || slug.length > 80 || slug !== slug.trim()) return null;
  const path = '/check-in/' + slug;
  const origin = tournamentOrigin();
  return origin && resolveTournamentAccountDestination(path) === path ? origin + path : null;
}

const QUIET_ZONE = 4;
const ERROR_CORRECTION_M = 0;

export function qrArtwork(url) {
  if (!url) return null;
  const matrix = toQR(url, ERROR_CORRECTION_M);
  const width = Math.sqrt(matrix.length);
  const size = width + QUIET_ZONE * 2;
  const runs = [];
  for (let y = 0; y < width; y++) {
    let x = 0;
    while (x < width) {
      if (!matrix[y * width + x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < width && matrix[y * width + x]) x++;
      runs.push([start + QUIET_ZONE, y + QUIET_ZONE, x - start]);
    }
  }
  const path = runs.map(([x, y, n]) => 'M' + x + ' ' + y + 'h' + n + 'v1h-' + n + 'z').join('');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + size + ' ' + size +
    '" width="' + size * 20 + '" height="' + size * 20 + '" shape-rendering="crispEdges">' +
    '<rect width="100%" height="100%" fill="white"/><path fill="black" d="' + path + '"/></svg>';
  return { size, runs, uri: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) };
}

export function drawInvitePng(art, canvas) {
  const scale = Math.ceil(1200 / art.size);
  canvas.width = canvas.height = scale * art.size;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  for (const [x, y, n] of art.runs) {
    context.fillRect(x * scale, y * scale, n * scale, scale);
  }
  return canvas.toDataURL('image/png');
}
