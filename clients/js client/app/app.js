import { ServerLink, SimulatedLink } from './links.js';

const $ = (id) => document.getElementById(id);
const ERRORS = {
  unreachable: 'The server is not answering. You can still try it without a server.',
  timeout: 'The server took too long to answer. Try again.',
  credentials: 'Wrong username or password.',
  full: 'The server is full. Try again in a few minutes.',
  denied: 'Only administrators can do that.',
  rejected: 'The battery is empty. The vehicle recharges while parked.',
};
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const STALE_AFTER = 25000; // telemetry arrives at least every 10 s

let scene = null;
let link = null;
let session = null; // { username, password } while signed in, to reconnect
let state = null;
let lastSeen = 0;
let retry = 0;
let clock = 0;
let sending = false;

/* ---------- Scene ---------- */
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = matchMedia('(max-width: 860px)');

function arrange() {
  if (!scene) return;
  const signedIn = document.body.dataset.screen === 'panel';
  scene.follow(signedIn);
  if (signedIn) scene.clear(0, $('telemetry').offsetHeight);
  else if (narrow.matches) scene.clear(0, innerHeight * 0.56);
  else scene.clear($('loginForm').getBoundingClientRect().right, 0);
}

import('./scene.js')
  .then(({ createScene }) => createScene($('stage'), { reducedMotion }))
  .then((made) => {
    scene = made;
    if (state) scene.drive(state);
    arrange();
    $('stage').classList.add('ready');
  })
  .catch((e) => console.warn('The map could not be drawn:', e));
addEventListener('resize', arrange);

/* ---------- Sign in ---------- */
function loginMessage(text, error = false) {
  $('loginStatus').textContent = text;
  $('loginStatus').classList.toggle('error', error);
}

async function connect(next, credentials) {
  loginMessage(credentials ? 'Signing in' : '');
  $('loginForm').querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const role = await start(next, credentials);
    session = credentials;
    showPanel(credentials?.username || 'You', role);
    loginMessage('');
    $('loginForm').reset();
  } catch (e) {
    loginMessage(ERRORS[e.code] || ERRORS.unreachable, true);
  } finally {
    $('loginForm').querySelectorAll('button').forEach((b) => { b.disabled = false; });
  }
}

async function start(next, credentials) {
  next.onTelemetry = showTelemetry;
  next.onLost = reconnect;
  const role = await next.open(credentials?.username, credentials?.password);
  link = next;
  return role;
}

$('loginForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const username = $('username').value.trim(), password = $('password').value;
  if (!username || !password) {
    loginMessage('Enter your username and password.', true);
    $(username ? 'password' : 'username').focus();
    return;
  }
  connect(new ServerLink(), { username, password });
});
document.querySelectorAll('[data-demo]').forEach((b) => b.addEventListener('click', () => {
  const [username, password] = b.dataset.demo.split(' ');
  connect(new ServerLink(), { username, password });
}));
$('simulate').addEventListener('click', () => connect(new SimulatedLink(), null));

/* ---------- Connection ---------- */
function setLink(kind, text) {
  $('link').dataset.state = kind;
  if ($('linkText').textContent !== text) $('linkText').textContent = text;
  $('telemetry').classList.toggle('stale', kind === 'lost');
  refreshControls();
}

function checkLink() {
  if (!session) { setLink('simulated', 'Simulated vehicle'); return; }
  if (!link) return;
  const quiet = Date.now() - lastSeen;
  if (state && quiet > STALE_AFTER) setLink('lost', `No data for ${Math.round(quiet / 1000)} s`);
  else setLink('live', state ? 'Connected' : 'Waiting for data');
}

function reconnect() {
  link = null;
  const attempt = async (wait) => {
    setLink('lost', 'Reconnecting');
    try {
      await start(new ServerLink(), session);
      checkLink();
    } catch (e) {
      if (!session) return;
      if (e.code === 'credentials') { signOut(); loginMessage(ERRORS.credentials, true); return; }
      retry = setTimeout(() => attempt(Math.min(wait * 2, 15000)), wait);
    }
  };
  attempt(1000);
}

function signOut() {
  clearTimeout(retry);
  clearInterval(clock);
  link?.close();
  link = session = state = null;
  toggleUsers(false);
  document.body.dataset.screen = 'login';
  $('panel').hidden = true;
  $('login').hidden = false;
  $('username').focus();
  arrange();
}
$('logout').addEventListener('click', signOut);

/* ---------- Panel ---------- */
/** What the account can do, instead of the role name: "admin Administrator" reads as a repetition. */
function showRole(tag, role) {
  tag.textContent = role === 'ADMIN' ? 'Can drive' : 'View only';
  tag.classList.toggle('drives', role === 'ADMIN');
}

function showPanel(name, role) {
  const admin = role === 'ADMIN';
  document.body.dataset.screen = 'panel';
  $('login').hidden = true;
  $('panel').hidden = false;
  $('who').textContent = name;
  showRole($('role'), role);
  $('usersBtn').hidden = !admin || !session;
  $('controls').hidden = !admin;
  if (!state) ['speed', 'heading', 'battery', 'temperature'].forEach((id) => { $(id).textContent = '-'; });
  $('panel').focus({ preventScroll: true });
  $('notice').hidden = true;
  checkLink();
  clock = setInterval(checkLink, 1000);
  arrange();
}

function showTelemetry(next) {
  state = next;
  lastSeen = Date.now();
  $('speed').textContent = state.speed;
  $('heading').textContent = POINTS[Math.round(state.heading / 45) % 8];
  $('degrees').textContent = `${state.heading}°`;
  $('battery').textContent = state.battery;
  $('temperature').textContent = state.temperature.toFixed(1);
  $('level').style.transform = `scaleX(${state.battery / 100})`;
  $('batteryBox').classList.toggle('low', state.battery <= 15);
  scene?.drive(state);
  if (link) checkLink();
}

/* ---------- Commands ---------- */
const buttons = [...document.querySelectorAll('[data-command]')];

function refreshControls() {
  buttons.forEach((b) => {
    const c = b.dataset.command;
    b.disabled = !link || !state || (c === 'SPEED UP' && (state.speed >= 120 || state.battery === 0)) || (c === 'SLOW DOWN' && state.speed === 0);
  });
}

let noticeTimer = 0;
function notice(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
}

async function command(button) {
  if (sending || button.disabled || !link) return;
  sending = true;
  button.classList.add('sending');
  try { await link.command(button.dataset.command); } catch (e) { notice(ERRORS[e.code] || ERRORS.unreachable); }
  sending = false;
  button.classList.remove('sending');
}
buttons.forEach((b) => b.addEventListener('click', () => command(b)));

const KEYS = { ArrowUp: 'SPEED UP', ArrowDown: 'SLOW DOWN', ArrowLeft: 'TURN LEFT', ArrowRight: 'TURN RIGHT' };
addEventListener('keydown', (e) => {
  if ($('panel').hidden) return;
  if (e.key === 'Escape' && !$('users').hidden) { toggleUsers(false); $('usersBtn').focus(); return; }
  if (!KEYS[e.key] || e.repeat || e.ctrlKey || e.metaKey || e.altKey || $('controls').hidden) return;
  e.preventDefault();
  command(buttons.find((b) => b.dataset.command === KEYS[e.key]));
});

/* ---------- Users ---------- */
let usersTimer = 0;
function toggleUsers(open) {
  clearInterval(usersTimer);
  $('users').hidden = !open;
  $('usersBtn').setAttribute('aria-expanded', open);
  if (open) { loadUsers(); usersTimer = setInterval(loadUsers, 5000); }
}
$('usersBtn').addEventListener('click', () => toggleUsers($('users').hidden));

async function loadUsers() {
  try {
    const users = await link.users();
    $('userList').replaceChildren(...users.map(({ name, role, address }) => {
      const li = document.createElement('li');
      const who = document.createElement('b'), what = document.createElement('span'), where = document.createElement('span');
      const mine = name === session?.username && users.filter((u) => u.name === name).length === 1;
      who.textContent = mine ? `${name} (you)` : name;
      what.className = 'tag';
      showRole(what, role);
      where.textContent = address;
      li.append(who, what, where);
      return li;
    }));
  } catch {
    if (!$('userList').children.length) $('userList').textContent = 'The list is not available right now.';
  }
}
