'use strict';

/**
 * VEXOR panel - hosted bridge
 *
 * Serves the original Vexor panel (public/) and the small JSON API it expects:
 *   /api/auth/session, /api/auth/login, /api/auth/register,
 *   /api/auth/logout, /api/auth/redeem, /api/snapshot,
 *   /api/refresh, /api/avatar, /api/health
 *
 * Accounts come from VEXOR_ACCOUNTS_B64 (the accounts.dat from the local PC)
 * or from data/accounts.dat. KeyAuth is used for account login and for
 * license keys. Nothing secret is committed to the repository.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const APP_NAME = 'vexor-panel';
const APP_VERSION = '1.0.0';
const STARTED_AT = Math.floor(Date.now() / 1000);
const SESSION_HOURS = Number(process.env.VEXOR_SESSION_HOURS) || 12;
const SESSION_SECONDS = SESSION_HOURS * 3600;

const KEYAUTH = {
  url: process.env.KEYAUTH_URL || 'https://keyauth.win/api/1.3/',
  name: process.env.KEYAUTH_NAME || "Terrinhacleyton's Application",
  ownerid: process.env.KEYAUTH_OWNER_ID || '4bq90Xhbn7',
  ver: process.env.KEYAUTH_VERSION || '1.0'
};

const OWNER_USERNAMES = new Set(
  String(process.env.VEXOR_OWNER_USERNAMES || 'dono,cleitin,cleyton31')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
);

const DATA_DIR = (() => {
  if (process.env.VEXOR_DATA_DIR) return process.env.VEXOR_DATA_DIR;
  try {
    if (fs.existsSync('/data') && fs.statSync('/data').isDirectory()) {
      return path.join('/data', 'vexor');
    }
  } catch (_) { /* ignore */ }
  return path.join(__dirname, 'data');
})();

const HWID = process.env.VEXOR_HWID
  || crypto.createHash('sha256')
    .update('keyauth-v1|' + (process.env.VEXOR_HWID_SECRET || 'vexor-services-online'))
    .digest('hex');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

const sessions = new Map();
const throttles = new Map();
const avatarCache = new Map();

let networkCache = null;
let networkPromise = null;

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function nowUnix() {
  return Math.floor(Date.now() / 1000);
}

function unixToIso(value) {
  const seconds = Number(value) || 0;
  return seconds > 0 ? new Date(seconds * 1000).toISOString() : null;
}

function toLong(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : 0;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

function maskKey(key) {
  if (!key) return null;
  const text = String(key).trim();
  if (text.length <= 12) return '********';
  return text.slice(0, 8) + '******' + text.slice(-4);
}

function sendJson(res, value, status) {
  const code = status || 200;
  const body = JSON.stringify(value);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function sendText(res, text, status) {
  res.writeHead(status || 200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) {
        req.destroy();
        resolve({});
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      const type = String(req.headers['content-type'] || '');
      if (type.includes('application/json')) {
        try { return resolve(JSON.parse(raw)); } catch (_) { return resolve({}); }
      }
      const result = {};
      for (const pair of raw.split('&')) {
        if (!pair) continue;
        const parts = pair.split('=');
        const name = decodeURIComponent((parts[0] || '').replace(/\+/g, ' '));
        const value = decodeURIComponent((parts[1] || '').replace(/\+/g, ' '));
        result[name] = value;
      }
      return resolve(result);
    });
    req.on('error', () => resolve({}));
  });
}

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) result[name] = decodeURIComponent(value);
  }
  return result;
}

function requestToken(req) {
  const header = String(req.headers['x-vexor-session'] || '').trim();
  if (header) return header;
  const auth = String(req.headers.authorization || '');
  const bearer = auth.match(/^Bearer\s+(.+)$/i);
  if (bearer) return bearer[1].trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies.vexor_session || null;
}

function cookieHeader(req, token, clear) {
  const secure = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  const parts = [
    'vexor_session=' + (clear ? '' : token),
    'Max-Age=' + (clear ? 0 : SESSION_SECONDS),
    'Path=/',
    'HttpOnly',
    'SameSite=Strict'
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function getSession(req, touch) {
  const token = requestToken(req);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  const current = nowUnix();
  if (session.expiresAt <= current) {
    sessions.delete(token);
    return null;
  }
  if (touch) {
    session.lastSeenAt = current;
    session.expiresAt = current + SESSION_SECONDS;
  }
  return session;
}

function newSession(username, displayName, role, source) {
  const token = randomToken();
  const current = nowUnix();
  const session = {
    token,
    username: String(username || ''),
    displayName: String(displayName || username || ''),
    role: role === 'owner' ? 'owner' : 'client',
    authSource: String(source || 'local'),
    keyauthSession: null,
    license: null,
    accountLicense: null,
    createdAt: current,
    lastSeenAt: current,
    expiresAt: current + SESSION_SECONDS
  };
  sessions.set(token, session);
  return session;
}

function isOwnerName(username) {
  return OWNER_USERNAMES.has(String(username || '').trim().toLowerCase());
}

/* ------------------------------------------------------------------ */
/* Accounts                                                           */
/* ------------------------------------------------------------------ */

const accounts = [];

function parseAccounts(text) {
  const result = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line || line.startsWith('VEXORACCOUNTS')) continue;
    const parts = line.split('\t');
    if (parts.length >= 6) {
      result.push({
        username: parts[0],
        salt: parts[2],
        hash: parts[3],
        createdAt: toLong(parts[5])
      });
    } else if (parts.length >= 5) {
      result.push({
        username: parts[0],
        salt: parts[1],
        hash: parts[2],
        createdAt: toLong(parts[4])
      });
    }
  }
  return result;
}

function accountsFile() {
  return path.join(DATA_DIR, 'accounts.dat');
}

function loadAccounts() {
  let text = '';
  if (process.env.VEXOR_ACCOUNTS_B64) {
    try { text = Buffer.from(process.env.VEXOR_ACCOUNTS_B64, 'base64').toString('utf8'); } catch (_) { text = ''; }
  }
  if (!text && process.env.VEXOR_ACCOUNTS) text = process.env.VEXOR_ACCOUNTS;
  if (!text) {
    try { text = fs.readFileSync(accountsFile(), 'utf8'); } catch (_) { text = ''; }
  }
  const parsed = parseAccounts(text);
  accounts.length = 0;
  for (const record of parsed) accounts.push(record);
  if (accounts.length > 0) {
    console.log('[vexor] loaded ' + accounts.length + ' local account(s)');
  } else {
    console.log('[vexor] no local accounts loaded; use KeyAuth login or register');
  }
}

function findAccount(username) {
  const lower = String(username || '').toLowerCase();
  return accounts.find((record) => String(record.username).toLowerCase() === lower) || null;
}

function testPassword(record, password) {
  if (!record || !record.salt || !record.hash) return false;
  const candidate = sha256(record.salt + ':' + password);
  return candidate.toLowerCase() === String(record.hash).toLowerCase();
}

function persistAccount(record) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const file = accountsFile();
    const exists = fs.existsSync(file);
    const encoding = 'utf8';
    if (!exists) fs.writeFileSync(file, 'VEXORACCOUNTS2\r\n', encoding);
    const line = [record.username, '', record.salt, record.hash, '', record.createdAt].join('\t') + '\r\n';
    fs.appendFileSync(file, line, encoding);
    return true;
  } catch (error) {
    console.error('[vexor] could not persist account:', error.message);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* KeyAuth                                                            */
/* ------------------------------------------------------------------ */

function keyauthMessage(message) {
  const text = String(message || '').trim();
  const lower = text.toLowerCase();
  if (/invalid username|user not found|account not found|username not found|invalid password|password does not match|wrong password|password is incorrect|invalid username or password/.test(lower)) {
    return 'Usuário ou senha inválidos.';
  }
  if (/banned|blacklisted|disabled/.test(lower)) return 'Esta conta está bloqueada no serviço.';
  if (/hwid|hardware/.test(lower)) return 'Esta conta já está vinculada a outro computador.';
  if (/expired/.test(lower)) return 'Sua licença expirou. Renove para continuar.';
  if (/invalid license key|license key.*invalid|invalid.*license|key not found|invalid key|key is invalid/.test(lower)) {
    return 'Licença inválida. Confira a chave digitada.';
  }
  if (/already used|already activated|already in use/.test(lower)) {
    return 'Esta licença já foi usada em outra conta ou computador.';
  }
  if (/rate limit|too many|slow down/.test(lower)) {
    return 'Muitas tentativas. Aguarde um momento e tente novamente.';
  }
  return text || 'Não foi possível concluir a operação.';
}

async function keyauthApi(fields) {
  const body = new URLSearchParams({
    name: KEYAUTH.name,
    ownerid: KEYAUTH.ownerid,
    ver: KEYAUTH.ver,
    hwid: HWID,
    ...fields
  });
  try {
    const response = await fetch(KEYAUTH.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'VEXOR-Panel/1.1'
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15000)
    });
    return await response.json();
  } catch (_) {
    throw new Error('Não foi possível falar com o KeyAuth. Verifique sua internet e tente novamente.');
  }
}

function bestSubscription(info) {
  if (!info || !Array.isArray(info.subscriptions)) return null;
  let best = null;
  for (const subscription of info.subscriptions) {
    if (!subscription) continue;
    if (!best || toLong(subscription.expiry) > toLong(best.expiry)) best = subscription;
  }
  return best;
}

function licenseFromInfo(info, key, source) {
  const subscription = bestSubscription(info);
  const now = nowUnix();
  const expiresAt = subscription ? toLong(subscription.expiry) : 0;
  const activatedAt = info ? toLong(info.createdate) : 0;
  const secondsLeft = expiresAt > 0 ? Math.max(0, expiresAt - now) : 0;
  const total = activatedAt > 0 && expiresAt > activatedAt ? expiresAt - activatedAt : 30 * 24 * 60 * 60;
  const remainingRatio = total > 0 ? Math.max(0, Math.min(1, secondsLeft / total)) : 0;
  const status = expiresAt <= 0 ? 'unknown' : secondsLeft > 0 ? 'active' : 'expired';
  return {
    status,
    plan: subscription && subscription.subscription ? String(subscription.subscription) : 'default',
    keyMasked: key ? maskKey(key) : null,
    expiresAt,
    expiresAtIso: unixToIso(expiresAt),
    activatedAt,
    secondsLeft,
    totalSeconds: total,
    remainingRatio: Math.round(remainingRatio * 10000) / 10000,
    validatedAt: now,
    source: String(source || 'keyauth')
  };
}

function sessionLicenseSnapshot(license) {
  if (!license) return null;
  const now = nowUnix();
  const expiresAt = toLong(license.expiresAt);
  const secondsLeft = expiresAt > 0 ? Math.max(0, expiresAt - now) : 0;
  const status = expiresAt <= 0 ? String(license.status || 'unknown') : secondsLeft > 0 ? 'active' : 'expired';
  return {
    status,
    plan: String(license.plan || 'default'),
    keyMasked: license.keyMasked || null,
    expiresAt,
    expiresAtIso: unixToIso(expiresAt),
    activatedAt: toLong(license.activatedAt),
    secondsLeft,
    totalSeconds: toLong(license.totalSeconds),
    remainingRatio: Number(license.remainingRatio) || 0,
    validatedAt: toLong(license.validatedAt),
    source: String(license.source || 'keyauth')
  };
}

function ownerSeedLicense() {
  if (!process.env.VEXOR_OWNER_LICENSE) return null;
  try {
    const raw = JSON.parse(process.env.VEXOR_OWNER_LICENSE);
    const now = nowUnix();
    const expiresAt = toLong(raw.expiresAt);
    const activatedAt = toLong(raw.activatedAt);
    const secondsLeft = expiresAt > 0 ? Math.max(0, expiresAt - now) : 0;
    const total = activatedAt > 0 && expiresAt > activatedAt ? expiresAt - activatedAt : 30 * 24 * 60 * 60;
    const remainingRatio = total > 0 ? Math.max(0, Math.min(1, secondsLeft / total)) : 0;
    const status = expiresAt <= 0 ? 'unknown' : secondsLeft > 0 ? 'active' : 'expired';
    const updatedAt = toLong(raw.updatedAt) || now;
    return {
      ok: true,
      status,
      account: raw.account || 'dono',
      keyMasked: raw.keyMasked || null,
      tag: raw.tag || null,
      plan: raw.plan || 'default',
      expiresAt,
      expiresAtIso: unixToIso(expiresAt),
      activatedAt,
      activatedAtIso: unixToIso(activatedAt),
      secondsLeft,
      totalSeconds: total,
      remainingRatio: Math.round(remainingRatio * 10000) / 10000,
      progress: Math.round((1 - remainingRatio) * 10000) / 10000,
      lastLogin: toLong(raw.lastLogin) || 0,
      lastLoginIso: unixToIso(toLong(raw.lastLogin)),
      source: raw.source || 'keyauth',
      updatedAt,
      updatedAtIso: unixToIso(updatedAt),
      stale: false,
      error: null
    };
  } catch (error) {
    console.error('[vexor] VEXOR_OWNER_LICENSE is not valid JSON:', error.message);
    return null;
  }
}

const OWNER_LICENSE = ownerSeedLicense();

function ownerProfile() {
  if (process.env.VEXOR_OWNER_PROFILE) {
    try {
      const raw = JSON.parse(process.env.VEXOR_OWNER_PROFILE);
      return {
        role: 'owner',
        name: raw.name || raw.username || 'Dono',
        username: raw.username || raw.name || 'dono',
        handle: raw.username ? '@' + raw.username : '@dono',
        id: raw.id || null,
        avatarUrl: raw.avatarUrl || null,
        source: 'owner-config',
        live: false,
        discord: !!raw.id,
        available: true,
        reasonCode: null
      };
    } catch (error) {
      console.error('[vexor] VEXOR_OWNER_PROFILE is not valid JSON:', error.message);
    }
  }
  return {
    role: 'owner',
    name: 'Dono',
    username: 'dono',
    handle: '@dono',
    id: null,
    avatarUrl: null,
    source: 'owner-config',
    live: false,
    discord: false,
    available: true,
    reasonCode: null
  };
}

/* ------------------------------------------------------------------ */
/* Auth payloads                                                      */
/* ------------------------------------------------------------------ */

function authPayload(session) {
  const license = sessionLicenseSnapshot(session.license);
  const unlocked = session.role === 'owner' || !!(license && license.status === 'active');
  const permissions = session.role === 'owner'
    ? ['dashboard', 'customize', 'config', 'keys', 'history', 'downloads', 'help', 'redeem']
    : ['dashboard', 'help', 'redeem'].concat(unlocked ? ['downloads'] : []);
  return {
    ok: true,
    authenticated: true,
    user: {
      username: session.username,
      displayName: session.displayName,
      role: session.role,
      isOwner: session.role === 'owner',
      source: session.authSource,
      license,
      accountLicense: session.accountLicense || null,
      downloads: { unlocked },
      permissions,
      sessionExpiresAt: session.expiresAt
    }
  };
}

function clientProfile(session) {
  const name = session && session.displayName ? session.displayName : 'Cliente Vexor';
  const username = session ? session.username : null;
  return {
    role: 'client',
    name,
    username,
    handle: username ? '@' + username : '@cliente',
    id: null,
    avatarUrl: null,
    source: 'keyauth',
    live: false,
    discord: false,
    available: true,
    reasonCode: 'discord_closed'
  };
}

/* ------------------------------------------------------------------ */
/* Network / snapshot                                                 */
/* ------------------------------------------------------------------ */

async function fetchNetwork() {
  const now = nowUnix();
  try {
    const response = await fetch('https://ipapi.co/json/', {
      headers: { 'User-Agent': 'VEXOR-Panel/1.1', Accept: 'application/json' },
      signal: AbortSignal.timeout(5000)
    });
    const data = await response.json();
    if (!data || !data.ip) throw new Error('sem IP');
    return {
      ok: true,
      ip: data.ip,
      city: data.city || null,
      region: data.region || null,
      country: data.country_name || data.country || null,
      isp: data.org || null,
      timezone: data.timezone || null,
      updatedAt: now,
      updatedAtIso: unixToIso(now),
      error: null
    };
  } catch (_) {
    try {
      const response = await fetch('https://api.ipify.org?format=json', {
        signal: AbortSignal.timeout(4000)
      });
      const data = await response.json();
      return {
        ok: !!(data && data.ip),
        ip: data.ip || null,
        city: null,
        region: null,
        country: null,
        isp: null,
        timezone: null,
        updatedAt: now,
        updatedAtIso: unixToIso(now),
        error: data && data.ip ? 'Localização indisponível.' : 'IP público indisponível.'
      };
    } catch (error) {
      return {
        ok: false,
        ip: null,
        city: null,
        region: null,
        country: null,
        isp: null,
        timezone: null,
        updatedAt: now,
        updatedAtIso: unixToIso(now),
        error: 'IP público indisponível.'
      };
    }
  }
}

function getNetwork(force) {
  const now = nowUnix();
  if (!force && networkCache && now - networkCache.updatedAt < 600) return Promise.resolve(networkCache);
  if (!networkPromise) {
    networkPromise = fetchNetwork().then((data) => {
      networkCache = data;
      networkPromise = null;
      return data;
    }).catch(() => {
      networkPromise = null;
      return networkCache;
    });
  }
  return networkPromise;
}

function eventsFor(session, license) {
  const events = [];
  const startIso = unixToIso(STARTED_AT);
  events.push({
    id: 'bridge-online-' + STARTED_AT,
    time: STARTED_AT,
    timeIso: startIso,
    source: 'bridge',
    sourceLabel: 'Bridge Vexor',
    category: 'license',
    severity: 'success',
    title: 'Painel online',
    detail: 'O painel Vexor foi conectado ao serviço remoto.',
    code: null
  });
  if (license) {
    const stamp = license.updatedAt || STARTED_AT;
    events.push({
      id: 'license-' + (license.expiresAt || 0),
      time: stamp,
      timeIso: unixToIso(stamp),
      source: 'keyauth',
      sourceLabel: 'Licença KeyAuth',
      category: 'license',
      severity: license.status === 'active' ? 'success' : 'warning',
      title: license.status === 'active' ? 'Licença sincronizada' : 'Licença indisponível',
      detail: 'Plano ' + (license.plan || 'default') + ' — ' + (license.keyMasked || 'conta KeyAuth') + '.',
      code: null
    });
  }
  if (networkCache && networkCache.ok) {
    events.push({
      id: 'network-' + networkCache.updatedAt,
      time: networkCache.updatedAt,
      timeIso: networkCache.updatedAtIso,
      source: 'network',
      sourceLabel: 'Rede',
      category: 'network',
      severity: 'info',
      title: 'IP público atualizado',
      detail: [networkCache.city, networkCache.region, networkCache.country].filter(Boolean).join(' • ') || networkCache.ip,
      code: null
    });
  }
  events.push({
    id: 'security-session-' + session.createdAt,
    time: session.createdAt,
    timeIso: unixToIso(session.createdAt),
    source: 'security',
    sourceLabel: 'Segurança',
    category: 'security',
    severity: 'info',
    title: 'Sessão protegida',
    detail: 'Login validado e cookie de sessão emitido pelo servidor.',
    code: null
  });
  events.sort((a, b) => b.time - a.time);
  return events;
}

function fullSnapshot(session) {
  const license = session.license
    ? sessionLicenseSnapshot(session.license)
    : (session.role === 'owner' ? OWNER_LICENSE : null);
  const network = networkCache || {
    ok: false,
    ip: null,
    city: null,
    region: null,
    country: null,
    isp: null,
    timezone: null,
    updatedAt: 0,
    updatedAtIso: null,
    error: 'Consultando o IP público…'
  };
  const now = nowUnix();
  const profile = ownerProfile();
  return {
    ok: true,
    app: APP_NAME,
    version: APP_VERSION,
    generatedAt: now,
    generatedAtIso: unixToIso(now),
    bridge: {
      version: APP_VERSION,
      startedAt: STARTED_AT,
      startedAtIso: unixToIso(STARTED_AT),
      uptimeSec: Math.max(0, now - STARTED_AT),
      host: process.env.VEXOR_PUBLIC_HOST || 'vexor-services.fadehost.app',
      port: 443,
      readOnly: true
    },
    auth: authPayload(session),
    downloads: { unlocked: session.role === 'owner' || !!(license && license.status === 'active') },
    target: {
      running: false,
      injected: false,
      detection: 'none',
      process: 'HD-Player.exe',
      displayName: 'Free Fire',
      pid: null,
      startedAt: null,
      startedAtIso: null,
      moduleName: '0xVoid Internal.dll',
      module: '0xVoid Internal.dll',
      moduleLoaded: false,
      moduleAccess: 'denied',
      dllLocked: false
    },
    license,
    network,
    discord: { local: null },
    profiles: {
      client: clientProfile(session),
      owner: profile
    },
    build: {
      exists: false,
      name: '0xVoid Internal.dll',
      path: null,
      sizeMb: 0,
      modifiedAt: 0,
      modifiedAtIso: null,
      sha256: null,
      sha256Short: null,
      protection: null
    },
    local: {
      stats: { present: false },
      account: {
        username: session.username,
        createdAt: session.createdAt,
        createdAtIso: unixToIso(session.createdAt),
        maskedKey: license ? license.keyMasked : null,
        isOwner: session.role === 'owner'
      }
    },
    events: eventsFor(session, license),
    error: null
  };
}

function clientSnapshot(session) {
  const now = nowUnix();
  const license = sessionLicenseSnapshot(session.license);
  return {
    ok: true,
    app: APP_NAME,
    version: APP_VERSION,
    generatedAt: now,
    generatedAtIso: unixToIso(now),
    bridge: {
      version: APP_VERSION,
      startedAt: STARTED_AT,
      startedAtIso: unixToIso(STARTED_AT),
      uptimeSec: Math.max(0, now - STARTED_AT),
      host: process.env.VEXOR_PUBLIC_HOST || 'vexor-services.fadehost.app',
      port: 443,
      readOnly: true
    },
    auth: authPayload(session),
    downloads: { unlocked: !!(license && license.status === 'active') },
    license,
    profiles: {
      client: clientProfile(session),
      owner: ownerProfile()
    },
    target: null,
    network: null,
    build: null,
    local: {
      stats: null,
      account: {
        username: session.username,
        createdAt: 0,
        createdAtIso: null,
        maskedKey: null,
        isOwner: false
      }
    },
    events: [],
    error: null
  };
}

/* ------------------------------------------------------------------ */
/* Throttle                                                           */
/* ------------------------------------------------------------------ */

function throttled(key) {
  const entry = throttles.get(key);
  if (!entry) return false;
  if (entry.until <= nowUnix()) {
    throttles.delete(key);
    return false;
  }
  return true;
}

function registerFailure(key) {
  const current = nowUnix();
  let entry = throttles.get(key);
  if (!entry) {
    entry = { count: 0, until: 0 };
    throttles.set(key, entry);
  }
  entry.count += 1;
  if (entry.count >= 5) {
    entry.count = 0;
    entry.until = current + 60;
  }
}

function clearFailures(key) {
  throttles.delete(key);
}

/* ------------------------------------------------------------------ */
/* Routes                                                             */
/* ------------------------------------------------------------------ */

async function handleLogin(req, res) {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) {
    return sendJson(res, { ok: false, error: 'Informe usuário e senha.' }, 400);
  }

  const throttleKey = username.toLowerCase();
  if (throttled(throttleKey)) {
    return sendJson(res, { ok: false, error: 'Muitas tentativas. Aguarde um minuto e tente novamente.' }, 429);
  }

  const local = findAccount(username);
  if (local && testPassword(local, password)) {
    clearFailures(throttleKey);
    const role = isOwnerName(local.username) ? 'owner' : 'client';
    const session = newSession(local.username, local.username, role, 'local');
    res.setHeader('Set-Cookie', cookieHeader(req, session.token, false));
    return sendJson(res, authPayload(session));
  }

  try {
    const init = await keyauthApi({ type: 'init' });
    if (init.success !== true) {
      registerFailure(throttleKey);
      return sendJson(res, { ok: false, error: keyauthMessage(init.message) }, 502);
    }
    const login = await keyauthApi({
      type: 'login',
      username,
      pass: password,
      sessionid: String(init.sessionid || '')
    });
    if (login.success !== true) {
      registerFailure(throttleKey);
      return sendJson(res, { ok: false, error: keyauthMessage(login.message) }, 401);
    }

    clearFailures(throttleKey);
    const info = login.info || {};
    const keyauthUsername = info.username ? String(info.username) : username;
    const role = isOwnerName(keyauthUsername) ? 'owner' : 'client';
    const session = newSession(keyauthUsername, keyauthUsername, role, 'keyauth');
    session.keyauthSession = String(login.sessionid || init.sessionid || '');
    const accountLicense = licenseFromInfo(info, null, 'keyauth-account');
    if (accountLicense.status === 'active') session.accountLicense = accountLicense;
    res.setHeader('Set-Cookie', cookieHeader(req, session.token, false));
    return sendJson(res, authPayload(session));
  } catch (error) {
    return sendJson(res, { ok: false, error: error.message || 'Falha ao falar com o KeyAuth.' }, 502);
  }
}

async function handleRegister(req, res) {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const confirm = String(body.confirm || '');

  if (!username || !password) {
    return sendJson(res, { ok: false, error: 'Informe usuário e senha para criar a conta.' }, 400);
  }
  if (!/^[A-Za-z0-9._-]{3,24}$/.test(username)) {
    return sendJson(res, { ok: false, error: 'Use de 3 a 24 caracteres: letras, números, ponto, hífen ou sublinhado.' }, 400);
  }
  if (password.length < 6) {
    return sendJson(res, { ok: false, error: 'A senha deve ter pelo menos 6 caracteres.' }, 400);
  }
  if (password.length > 128) {
    return sendJson(res, { ok: false, error: 'A senha deve ter no máximo 128 caracteres.' }, 400);
  }
  if (confirm && confirm !== password) {
    return sendJson(res, { ok: false, error: 'As senhas não conferem.' }, 400);
  }
  if (isOwnerName(username) || username.toLowerCase() === 'dono') {
    return sendJson(res, { ok: false, error: 'Esse nome de usuário é reservado. Escolha outro.' }, 403);
  }
  if (findAccount(username)) {
    return sendJson(res, { ok: false, error: 'Esse usuário já está cadastrado. Entre com sua senha.' }, 409);
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const hash = sha256(salt + ':' + password);
  const record = { username, salt, hash, createdAt: nowUnix() };
  accounts.push(record);
  persistAccount(record);

  const session = newSession(username, username, 'client', 'local');
  res.setHeader('Set-Cookie', cookieHeader(req, session.token, false));
  const payload = authPayload(session);
  payload.registered = true;
  return sendJson(res, payload);
}

async function handleRedeem(req, res) {
  const session = getSession(req, true);
  if (!session) {
    return sendJson(res, { ok: false, authRequired: true, error: 'Sua sessão expirou. Entre novamente.' }, 401);
  }
  const body = await readBody(req);
  const key = String(body.key || '').trim();
  if (!key) {
    return sendJson(res, { ok: false, error: 'Cole sua licença KeyAuth para continuar.' }, 400);
  }

  try {
    if (!session.keyauthSession) {
      const init = await keyauthApi({ type: 'init' });
      if (init.success !== true) {
        return sendJson(res, { ok: false, error: keyauthMessage(init.message) }, 502);
      }
      session.keyauthSession = String(init.sessionid || '');
    }

    let license = await keyauthApi({
      type: 'license',
      key,
      sessionid: String(session.keyauthSession || '')
    });

    if (license.success !== true) {
      const init = await keyauthApi({ type: 'init' });
      if (init.success === true) {
        session.keyauthSession = String(init.sessionid || '');
        license = await keyauthApi({
          type: 'license',
          key,
          sessionid: String(session.keyauthSession || '')
        });
      }
    }

    if (license.success !== true) {
      return sendJson(res, { ok: false, error: keyauthMessage(license.message) }, 400);
    }

    if (license.sessionid) session.keyauthSession = String(license.sessionid);
    session.license = licenseFromInfo(license.info, key, 'keyauth-key');
    return sendJson(res, authPayload(session));
  } catch (error) {
    return sendJson(res, { ok: false, error: error.message || 'Falha ao validar a licença.' }, 502);
  }
}

async function handleSnapshot(req, res) {
  const session = getSession(req, true);
  if (!session) {
    return sendJson(res, { ok: false, authRequired: true, error: 'Faça login para carregar os dados do painel.' }, 401);
  }
  if (session.role === 'owner' && !networkCache) {
    try { await getNetwork(false); } catch (_) { /* ignore */ }
  }
  const snapshot = session.role === 'owner' ? fullSnapshot(session) : clientSnapshot(session);
  return sendJson(res, snapshot);
}

async function handleRefresh(req, res) {
  const session = getSession(req, true);
  if (!session) {
    return sendJson(res, { ok: false, authRequired: true, error: 'Faça login para atualizar o painel.' }, 401);
  }
  if (session.role !== 'owner') {
    return sendJson(res, { ok: false, error: 'Acesso restrito ao dono.' }, 403);
  }
  try { await getNetwork(true); } catch (_) { /* ignore */ }
  return sendJson(res, fullSnapshot(session));
}

async function handleAvatar(req, res, url) {
  const session = getSession(req, true);
  if (!session) {
    return sendJson(res, { ok: false, authRequired: true, error: 'Sessão necessária.' }, 401);
  }
  const target = url.searchParams.get('u') || '';
  if (!/^https:\/\/cdn\.discordapp\.com\//i.test(target)) {
    return sendText(res, 'Not found', 404);
  }
  const cached = avatarCache.get(target);
  if (cached && Date.now() - cached.at < 3600 * 1000) {
    res.writeHead(200, {
      'Content-Type': cached.type,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(cached.bytes);
  }
  try {
    const response = await fetch(target, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return sendText(res, 'Not found', 404);
    const type = response.headers.get('content-type') || 'image/png';
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024) return sendText(res, 'Too large', 413);
    avatarCache.set(target, { at: Date.now(), type, bytes });
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff'
    });
    return res.end(bytes);
  } catch (_) {
    return sendText(res, 'Not found', 404);
  }
}

function serveStatic(req, res, pathname) {
  let relative = decodeURIComponent(pathname.replace(/^\/+/, ''));
  if (!relative) relative = 'index.html';
  if (relative.includes('..')) return sendText(res, 'Not found', 404);

  let file = path.join(PUBLIC_DIR, relative);
  if (!file.startsWith(PUBLIC_DIR)) return sendText(res, 'Not found', 404);

  let stat = null;
  try { stat = fs.statSync(file); } catch (_) { stat = null; }
  if (!stat || !stat.isFile()) {
    if (!path.extname(relative)) {
      file = path.join(PUBLIC_DIR, 'index.html');
      try { stat = fs.statSync(file); } catch (_) { stat = null; }
    }
  }
  if (!stat || !stat.isFile()) return sendText(res, 'Not found', 404);

  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': path.basename(file) === 'index.html' ? 'no-store' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

/* ------------------------------------------------------------------ */
/* Server                                                             */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    if (pathname === '/api/health') {
      return sendJson(res, {
        ok: true,
        app: APP_NAME,
        version: APP_VERSION,
        pid: process.pid,
        startedAt: STARTED_AT
      });
    }

    if (method === 'POST' && pathname === '/api/auth/login') return handleLogin(req, res);
    if (method === 'POST' && pathname === '/api/auth/register') return handleRegister(req, res);

    if (method === 'GET' && pathname === '/api/auth/session') {
      const session = getSession(req, true);
      if (!session) return sendJson(res, { ok: true, authenticated: false, user: null });
      return sendJson(res, authPayload(session));
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      const session = getSession(req, false);
      if (session) {
        if (session.keyauthSession) {
          try { await keyauthApi({ type: 'logout', sessionid: String(session.keyauthSession) }); } catch (_) { /* ignore */ }
        }
        sessions.delete(session.token);
      }
      res.setHeader('Set-Cookie', cookieHeader(req, '', true));
      return sendJson(res, { ok: true, authenticated: false, user: null });
    }

    if (method === 'POST' && pathname === '/api/auth/redeem') return handleRedeem(req, res);
    if (method === 'GET' && pathname === '/api/snapshot') return handleSnapshot(req, res);
    if ((method === 'GET' || method === 'POST') && pathname === '/api/refresh') return handleRefresh(req, res);
    if (method === 'GET' && pathname === '/api/avatar') return handleAvatar(req, res, url);

    if (pathname.startsWith('/api/')) {
      return sendJson(res, { ok: false, error: 'Rota não encontrada.' }, 404);
    }

    if (method !== 'GET' && method !== 'HEAD') {
      return sendText(res, 'Method not allowed', 405);
    }

    return serveStatic(req, res, pathname);
  } catch (error) {
    console.error('[vexor] request error:', error && error.stack ? error.stack : error);
    try { return sendJson(res, { ok: false, error: 'Erro interno do painel.' }, 500); } catch (_) { /* ignore */ }
  }
});

function cleanup() {
  const current = nowUnix();
  for (const [key, session] of sessions.entries()) {
    if (session.expiresAt <= current) sessions.delete(key);
  }
  for (const [key, entry] of throttles.entries()) {
    if (entry.until && entry.until <= current) throttles.delete(key);
  }
  if (avatarCache.size > 200) {
    const first = avatarCache.keys().next().value;
    if (first) avatarCache.delete(first);
  }
}
setInterval(cleanup, 10 * 60 * 1000).unref();

loadAccounts();
getNetwork(false).catch(() => null);

server.listen(PORT, HOST, () => {
  console.log('[vexor] listening on http://' + HOST + ':' + PORT);
  console.log('[vexor] data dir: ' + DATA_DIR);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
