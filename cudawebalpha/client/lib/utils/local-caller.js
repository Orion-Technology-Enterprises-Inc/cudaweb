/**
 * Is this request from a process on THIS machine?
 *
 * The app's server on 1717 is reachable by peers (and now robots), so routes
 * that change this machine's configuration must refuse everyone else. Next
 * route handlers cannot see the socket; electron/modules/server.js stamps the
 * real address into x-cudaweb-remote-address, overwriting anything a client
 * sent. With no stamp we are under `next dev`, whose only client is the
 * developer's own browser.
 */

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function fromThisMachine(request) {
  const stamped = request.headers.get('x-cudaweb-remote-address');
  if (stamped === null) return process.env.NODE_ENV === 'development';
  return LOOPBACK.has(stamped);
}

/** The caller's address as the server saw it, for display. */
function callerAddress(request) {
  const stamped = request.headers.get('x-cudaweb-remote-address');
  if (!stamped) return null;
  return stamped.replace(/^::ffff:/, '');
}

function bearerToken(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

module.exports = { fromThisMachine, callerAddress, bearerToken };
