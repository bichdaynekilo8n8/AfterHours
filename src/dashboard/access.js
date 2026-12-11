const {isIP} = require('node:net');
const {randomBytes} = require('node:crypto');

const SESSION_TTL = 8 * 60 * 60 * 1000;
const OAUTH_TTL = 10 * 60 * 1000;
const random = () => randomBytes(32).toString('base64url');

function store({now, limit, ttl, remove = () => {}}) {
  const entries = new Map();
  function drop(key) {
    if (entries.delete(key)) remove(key);
  }
  function get(key) {
    const entry = entries.get(key);
    if (entry && entry.until > now()) return entry.value;
    drop(key);
  }
  function sweep() {
    const time = now();
    for (const [key, entry] of entries) if (entry.until <= time) drop(key);
  }
  return {
    get, drop, sweep,
    add(key, value) {
      if (entries.size >= limit) sweep();
      if (entries.size >= limit) return false;
      entries.set(key, {value, until: now() + ttl});
      return true;
    },
    clear() { for (const key of entries.keys()) drop(key); }
  };
}

function accessState({now = Date.now, closeSession, sessionLimit = 512, oauthLimit = 256, ipLimit = 4096} = {}) {
  const sessions = store({now, limit: sessionLimit, ttl: SESSION_TTL, remove: closeSession});
  const oauth = store({now, limit: oauthLimit, ttl: OAUTH_TTL});
  const rates = store({now, limit: ipLimit, ttl: 60000});
  const timer = setInterval(() => { sessions.sweep(); oauth.sweep(); rates.sweep(); }, 30000);
  timer.unref();
  return {
    sessions, oauth,
    allow(key, maximum) {
      const entry = rates.get(key);
      return entry ? ++entry.count <= maximum : rates.add(key, {count: 1});
    },
    close() { clearInterval(timer); sessions.clear(); oauth.clear(); rates.clear(); }
  };
}

function remoteAddress(req, trustLocalProxy) {
  const address = req.socket.remoteAddress || 'unknown';
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
  const real = req.headers['x-real-ip'];
  return trustLocalProxy && local && typeof real === 'string' && isIP(real) ? real : address;
}

function sameOrigin(req, origin) {
  return req.headers['sec-fetch-site'] !== 'cross-site' && (!req.headers.origin || req.headers.origin === origin);
}

module.exports = {accessState, remoteAddress, sameOrigin, random, SESSION_TTL, OAUTH_TTL};
