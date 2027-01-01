'use strict';
const $ = (id) => document.getElementById(id);
const { icon } = room;
const demo = clubService.preview;
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const two = (v) => String(v).padStart(2, '0');
const readable = (s) => s.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const label = (name) => (/^\d+$/.test(name) ? 'Table ' + two(name) : String(name));
const fallback = readable(parlorId);
let data = {
  parlor: { name: fallback, currency: 'INR' },
  role: 'player',
  tables: [],
  zones: [],
  sessions: [],
  sessionItems: [],
  menuItems: [],
  tournaments: [],
};
let page = '',
  filter = 'all',
  ready = false,
  offline = false,
  busy = false,
  generation = 0,
  polling = false;
let sheet = '',
  selected = '',
  returnTo = null,
  camera,
  scanEpoch = 0,
  pending,
  messageTimer;
const staff = () => ['owner', 'staff'].includes(data.role);
const features = () => data.parlor.features || {};
const tableBy = (id) => data.tables.find((t) => t.id === id);
const sessionAt = (id) => data.sessions.find((s) => s.tableId === id && s.status !== 'CLOSED_PAID');
const currency = () => data.parlor.currency || 'INR';
function money(amount) {
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: currency(),
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(+amount);
  } catch {
    return esc(currency()) + ' ' + Number(amount);
  }
}
function elapsed(s) {
  if (!s?.startedAt) return 0;
  return (
    Math.max(0, +new Date(s.endRequestedAt || s.endedAt || Date.now()) - Date.parse(s.startedAt)) || 0
  );
}
function clock(s) {
  const sec = Math.floor(elapsed(s) / 1000);
  return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60].map(two).join(':');
}
function fee(minutes, rate, min) {
  return minutes > 0 ? Math.round((Math.max(minutes, min || 0) / 60) * rate) : 0;
}
function tick() {
  for (const e of document.querySelectorAll('[data-time],[data-fee]')) {
    const s = data.sessions.find((v) => v.id === (e.dataset.time || e.dataset.fee));
    if (s)
      e.textContent = e.hasAttribute('data-time')
        ? clock(s)
        : money(fee(elapsed(s) / 60000, s.appliedHourlyRate, s.minMinutes));
  }
}
function toast(text) {
  clearTimeout(messageTimer);
  $('toast').hidden = false;
  $('toast').textContent = text;
  messageTimer = setTimeout(() => ($('toast').hidden = true), 3500);
}
function update(el, html) {
  if (el && el._render !== html) {
    el.innerHTML = html;
    el._render = html;
  }
}
function button(action, text, id = '', style = 'ghost') {
  return `<button class="btn ${style}" data-action="${action}" data-id="${esc(id)}">${text}</button>`;
}
function field(name, title, type = 'text', attrs = '') {
  return `<label>${title}<input type="${type}" name="${name}" ${attrs} required></label>`;
}
function dropdown(name, title, pairs) {
  return `<label>${title}<select name="${name}" required>${pairs.map(([k, v]) => `<option value="${esc(k)}">${esc(v)}</option>`).join('')}</select></label>`;
}
const submit = (title) => `<button class="btn primary" type="submit">${title}</button>`;
const empty = (text) => `<div class="panel empty">${text}</div>`;
const pill = (text, type = '') => `<span class="pill ${type}">${esc(text)}</span>`;
const states = {
  ACTIVE: 'In play',
  END_REQUESTED: 'Clock stopped',
  ENDED_UNPAID: 'Awaiting payment',
  PENDING_OWNER_START: 'Awaiting approval',
  CLOSED_PAID: 'Paid',
};
const badge = (s) =>
  offline
    ? pill('Offline', 'grey')
    : s
      ? pill(states[s.status] || s.status, s.status === 'CLOSED_PAID' ? 'grey' : 'amber')
      : pill('Available');
function roomName() {
  const name = data.parlor.name || fallback;
  const words = name.trim().split(/\s+/);
  update(
    $('brand'),
    words.length > 1
      ? `${esc(words.slice(0, -1).join(' '))}<small>${esc(words.at(-1))}</small>`
      : esc(name),
  );
  $('footer').textContent = name + (demo ? '  ·  Interactive preview  ·  Sample data only' : '');
  document.title = name + ' · ' + (page === 'home' ? 'Player lounge' : readable(page));
}
function pages() {
  const entries = staff()
    ? [
        ['tables', 'Live floor'],
        ['sessions', 'Sessions', 'clock'],
      ]
    : [
        ['home', 'Home'],
        ['tables', 'Tables'],
        ['score', 'Scorekeeper'],
      ];
  if (features().tournamentsEnabled) entries.push(['cup', 'Tournaments']);
  if (staff() && data.role === 'owner') entries.push(['gear', 'Setup']);
  if (!staff() && features().addonsEnabled && data.menuItems.length) entries.push(['menu', 'Menu']);
  return entries;
}
function nav() {
  const entries = pages();
  if (!entries.some(([key]) => key === page)) page = entries[0][0];
  update(
    $('nav'),
    entries
      .map(
        ([key, text, symbol]) =>
          `<button class="plain" data-go="${key}" ${page === key ? 'aria-current="page"' : ''}>${icon(symbol || key)}${text}</button>`,
      )
      .join(''),
  );
  $('account').dataset.action = staff() ? 'lock' : 'login';
  update($('account'), staff() ? icon('lock', 17) + 'Lock' : icon('person', 17) + 'Staff login');
  $('hero').hidden = page !== 'home';
  roomName();
}
function go(key, push = true) {
  dismiss();
  filter = 'all';
  const prev = page;
  page = key;
  nav();
  if (push && location.hash !== '#' + page) {
    const url = new URL(location.href);
    url.hash = page;
    url.searchParams.delete('table');
    if (qrPage && !demo) url.pathname = url.pathname.replace(/qr\.html$/, 'index.html');
    try {
      history.pushState(null, '', url);
    } catch {
      /* Embedded previews may disable history. */
    }
  }
  drawPage();
  if (prev !== page && !document.body.classList.contains('still')) {
    $('view').animate(
      [
        { opacity: 0.25, transform: 'translateY(14px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 360, easing: 'ease-out' },
    );
  }
  window.scrollTo(0, 0);
  $('main').focus({ preventScroll: true });
  if (page === 'cup' || page === 'tables') refresh(true);
}

// A scaled overhead table. Rails, the baulk D, pockets and balls are separate layers.
function cloth(active) {
  let balls = [
    [25, 46, 'ivory'],
    [30, 50, '#824423'],
    [30, 32, '#ffd65b'],
    [30, 68, '#0e8b54'],
    [50, 50, '#2383ff'],
    [65, 50, '#ff93ae'],
    [83, 50, '#161918'],
  ];
  for (let i = 0; i < 5; i++)
    for (let j = 0; j <= i; j++) balls.push([68 + i * 2.5, 50 + (j - i / 2) * 5.3, '#e43026']);
  if (active)
    balls = [
      [41, 34, 'ivory'],
      [20, 60, '#fed653'],
      [34, 77, '#258449'],
      [50, 50, '#237de2'],
      [82, 42, '#111'],
      [77, 68, 'pink'],
      ...[
        [37, 26],
        [60, 69],
        [72, 63],
        [70, 58],
        [63, 47],
        [23, 31],
        [80, 22],
        [55, 76],
        [32, 66],
      ].map((p) => [...p, '#f03727']),
    ];
  return `<span class="table-art" aria-hidden="true"><span class="felt">
    <svg viewBox="0 0 200 100"><path d="M60 0v100M60 32a18 18 0 0 0 0 36" fill="none" stroke="#f6f5d990" stroke-width=".9"/></svg>
    ${[0, 50, 100].map((x) => [0, 100].map((y) => `<i style="left:${x}%;top:${y}%"></i>`).join('')).join('')}
    ${balls.map(([x, y, c]) => `<b style="left:${x}%;top:${y}%;background-color:${c}"></b>`).join('')}
  </span></span>`;
}
function card(t) {
  const s = sessionAt(t.id);
  return `<button class="table-card panel" data-action="table" data-id="${esc(t.id)}">
    ${cloth(s)}
    <span class="stack">${badge(s)}<strong>${esc(label(t.name))}</strong>
    <span class="sub">${esc(t.gameType)} <span>·</span> ${money(t.hourlyRate)}/hr</span></span>
    <span class="circle">${icon('arrow')}</span></button>`;
}
const refreshButton = `<button class="circle" aria-label="Refresh" title="Refresh" data-action="refresh">${icon('refresh', 18)}</button>`;
function floor() {
  const visible = data.tables.filter((t) => t.active !== false);
  const count = visible.filter((t) => !sessionAt(t.id)).length;
  const filtered = visible.filter(
    (t) => filter === 'all' || (filter === 'open' ? !sessionAt(t.id) : sessionAt(t.id)),
  );
  const choices = [
    ['all', 'All tables'],
    ['open', 'Available'],
    ['busy', 'Occupied'],
  ];
  return `<section id="floor">
    <div class="line floor-title"><div class="row"><h2>${page === 'home' ? 'Live tables' : 'Table floor'}</h2>
      ${demo ? pill('Demo', 'grey') : offline ? pill('Offline', 'grey') : ready ? pill('Live', 'live') : ''}
    </div><div class="row filters"><div class="segment">${choices.map(([key, text]) => `<button class="plain" data-action="filter" data-id="${key}" aria-pressed="${key === filter}">${text}</button>`).join('')}</div>${refreshButton}</div></div>
    ${page !== 'home' && ready && !offline ? `<p>${count} of ${visible.length} available${staff() ? ' · ' + readable(data.role) + ' view' : ''}</p>` : ''}
    <div id="cards" class="grid">${
      !ready
        ? empty(offline ? 'Reconnect to see the floor.' : 'Checking the floor…')
        : filtered.map(card).join('') ||
          empty(visible.length ? 'No matching tables.' : 'No tables listed yet.')
    }</div>
    </section>
    <div class="tools">${button('estimate', icon('calc') + 'Estimate & split', '', 'link')}
    ${staff() ? button('sessions', icon('clock') + 'Manage sessions', '', 'link') : button(page === 'home' ? 'score' : 'scan', page === 'home' ? icon('score') + 'Keep score' : icon('scan') + 'Scan table QR', '', 'link')}</div>`;
}
function heading(title, subtitle = '') {
  return `<div class="line title"><div><div class="eyebrow">${staff() ? readable(data.role) + ' desk' : 'Player lounge'}</div><h2>${title}</h2>${subtitle ? '<p>' + subtitle + '</p>' : ''}</div>${refreshButton}</div>`;
}
function drawPage() {
  nav();
  const mode = $('view').dataset.mode;
  const warning = offline
    ? `<div class="warning" role="status">Couldn’t sync. ${ready ? 'Showing the last known floor.' : ''} ${button('refresh', 'Retry', '', 'link')}</div>`
    : '';
  if (mode !== page) {
    $('view').innerHTML = '<div id="notice"></div><div id="page"></div>';
    $('view').dataset.mode = page;
  }
  update($('notice'), warning);
  if (page === 'score') {
    if (mode !== page) renderScore();
  } else if (page === 'tables' || page === 'home') update($('page'), floor());
  else if (page === 'cup') update($('page'), tournaments());
  else if (page === 'gear') update($('page'), setup());
  else if (page === 'sessions') update($('page'), sessions());
  else if (page === 'menu') update($('page'), heading('Club menu', 'Order at the counter.') + menu());
  if (sheet === 'table') drawTable();
  tick();
}
let nextPoll;
function schedule() {
  clearTimeout(nextPoll);
  if (!document.hidden)
    nextPoll = setTimeout(() => refresh(), sheet === 'table' || staff() ? 3000 : 15000);
}
async function refresh(force = false) {
  if (busy || (polling && !force)) return;
  const token = ++generation;
  polling = true;
  document.body.classList.add('syncing');
  const route = page;
  try {
    const result = await clubService.read(route === 'cup');
    if (token !== generation) return;
    if (staff() && result.role !== data.role) dismiss();
    data = result;
    ready = true;
    offline = false;
  } catch {
    if (token !== generation) return;
    offline = true;
  } finally {
    if (token === generation) {
      polling = false;
      document.body.classList.remove('syncing');
      schedule();
    }
  }
  if (token === generation) {
    drawPage();
    if (route !== page && page === 'cup') refresh(true);
  }
}

// Modal forms are outside the polling region, so edits survive background syncs.
function dismiss() {
  if (sheet === 'scan') stopCamera();
  sheet = '';
  pending = null;
  $('sheet').close();
  $('content').replaceChildren();
  $('content')._render = null;
  if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
  returnTo = null;
}
function openSheet(kind, title, html) {
  if (sheet === 'scan') stopCamera();
  if (!$('sheet').open) returnTo = document.activeElement;
  sheet = kind;
  $('sheet-title').textContent = title;
  update($('content'), html);
  if (!$('sheet').open) $('sheet').showModal();
  $('sheet').scrollTop = 0;
  $('content').querySelector('input:not([type=range])')?.focus();
}
function alertUser(text) {
  if (!$('sheet').open) return toast(text);
  let err = $('content').querySelector('.error');
  if (!err) {
    err = document.createElement('p');
    err.className = 'error';
    err.setAttribute('role', 'alert');
    $('content').append(err);
  }
  err.textContent = text;
}
function ask(title, text, job, warning = false) {
  pending = job;
  openSheet(
    'confirm',
    title,
    `<p>${esc(text)}</p><div class="actions row">${button('cancel', 'Cancel')}${button('confirm', 'Confirm', '', warning ? 'danger' : 'primary')}</div>`,
  );
}
function shareUrl(id) {
  return new URL('qr.html?' + new URLSearchParams({ parlor: parlorId, table: id }), location.href).href;
}
function showTable(id) {
  selected = id;
  openSheet('table', 'Table', '');
  drawTable();
  tick();
  schedule();
}
function drawTable() {
  const t = tableBy(selected);
  if (!ready || !t || t.active === false) {
    $('sheet-title').textContent = 'Table';
    return update(
      $('content'),
      `<p>${!ready ? (offline ? 'Could not connect. Close and retry from the floor.' : 'Waiting for the floor…') : 'This table is unavailable. Check the code or choose a table from the floor.'}</p>${button('close', 'View floor')}`,
    );
  }
  const s = sessionAt(selected),
    zone = data.zones.find((z) => z.id === t.zoneId)?.name;
  $('sheet-title').textContent = label(t.name);
  const cost = s?.appliedHourlyRate ?? t.hourlyRate,
    min = s?.minMinutes ?? t.minMinutes;
  let actions = '';
  if (offline) actions = '<p>Reconnect to manage this session.</p>';
  else if (!s) {
    actions = staff()
      ? button('start', 'Start session', t.id, 'primary')
      : features().qrSelfStartEnabled !== false
        ? button('start', 'Request start', t.id, 'primary')
        : '<p>Ask the counter to start your session.</p>';
  } else {
    if (s.status === 'PENDING_OWNER_START')
      actions = staff()
        ? button('approve', 'Approve start', s.id, 'primary')
        : '<p>Waiting for the counter to approve your request.</p>';
    if (s.status === 'ACTIVE') actions = button('request_end', 'Request end', s.id);
    if (s.status === 'END_REQUESTED' && !staff())
      actions = '<p>The clock is frozen. Settle your bill at the counter.</p>';
    if (staff() && ['ACTIVE', 'END_REQUESTED'].includes(s.status)) {
      if (features().addonsEnabled && data.menuItems.length)
        actions += button('add_item', 'Add item', s.id);
      actions += button('end', 'End & bill', s.id, 'primary');
    }
    if (s.status === 'ENDED_UNPAID')
      actions =
        '<h3>Total ' +
        money(s.totalFee) +
        '</h3>' +
        (staff() ? button('mark_paid', 'Mark paid', s.id, 'primary') : '<p>Pay at the counter.</p>');
  }
  const items = s ? data.sessionItems.filter((i) => i.sessionId === s.id) : [];
  update(
    $('content'),
    `
    <div class="line sub">${esc([zone, t.gameType].filter(Boolean).join(' · '))} ${badge(s)}</div>
    <div class="stage">${cloth(s)}</div>
    <div class="line"><b>${money(cost)}/hour</b>${min ? esc(min) + ' min minimum' : ''}${refreshButton}</div>
    ${
      s?.startedAt
        ? `<div class="panel bill"><span class="timer" data-time="${esc(s.id)}"></span>
    ${
      s.status === 'ENDED_UNPAID'
        ? `<p>Table ${money(s.tableFee)} · Extras ${money(s.addonFee)}</p>`
        : `<p>Table estimate <b data-fee="${esc(s.id)}"></b> · Excludes extras</p>`
    }</div>`
        : ''
    }
    ${items.map((i) => `<p>${esc(i.quantity)} × ${esc(i.itemName)}</p>`).join('')}
    <div class="row controls">${actions}</div>
    <div class="tools">${button('estimate', icon('calc', 17) + 'Split cost', t.id, 'link')}
    ${!demo ? button('share', icon('share', 17) + 'Table link', t.id, 'link') : ''}
    ${!staff() ? button('score', icon('score', 17) + 'Keep score', '', 'link') : ''}</div>`,
  );
}
function estimate(id) {
  const list = data.tables.filter((t) => t.active !== false);
  if (!list.length) return toast('No rates available');
  const s = sessionAt(id);
  const current = s?.startedAt ? Math.min(1440, Math.max(1, Math.round(elapsed(s) / 60000))) : 60;
  openSheet(
    'estimate',
    'Estimate & split',
    `<div class="form" id="calculator">
    ${dropdown(
      'table',
      'Table',
      list.map((t) => [
        t.id,
        label(t.name) + ' · ' + money(sessionAt(t.id)?.appliedHourlyRate ?? t.hourlyRate) + '/hr',
      ]),
    )}
    <div class="pair">${field('minutes', 'Minutes', 'number', `min="1" max="1440" value="${current}"`)}
    ${field('people', 'Players', 'number', 'min="1" max="30" value="2"')}</div>
    ${field('extras', 'Extras (' + esc(currency()) + ')', 'number', 'min="0" value="0" step=".01"')}
    <div class="panel bill" aria-live="polite" id="total"></div>
    <small>Estimate only. The counter uses exact elapsed time and the session’s agreed rate.</small></div>`,
  );
  const box = $('calculator'),
    input = (name) => box.querySelector('[name="' + name + '"]');
  if (id) input('table').value = id;
  box.oninput = () => {
    const t = tableBy(input('table').value);
    if (!t || box.querySelector(':invalid'))
      return ($('total').textContent = 'Check the amounts above.');
    const live = sessionAt(t.id);
    const minimum = live?.minMinutes ?? t.minMinutes;
    const value =
      fee(+input('minutes').value, live?.appliedHourlyRate ?? t.hourlyRate, minimum) +
      Math.round(+input('extras').value);
    $('total').innerHTML =
      `<small>Per player</small><strong class="timer">${money(value / +input('people').value)}</strong>Total ${money(value)} · ${+minimum ? Number(minimum) + ' min minimum' : 'No minimum'}`;
  };
  box.oninput();
}

function stopCamera() {
  scanEpoch++;
  if (camera) {
    const old = camera;
    camera = null;
    try {
      old.stop().catch(() => {});
    } catch {}
  }
  document
    .querySelectorAll('#reader video')
    .forEach((el) => el.srcObject?.getTracks().forEach((t) => t.stop()));
}
let scannerLoad;
function scannerLibrary() {
  if (window.Html5Qrcode) return Promise.resolve();
  if (!scannerLoad)
    scannerLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
      s.integrity = 'sha384-c9d8RFSL+u3exBOJ4Yp3HUJXS4znl9f+z66d1y54ig+ea249SpqR+w1wyvXz/lk+';
      s.crossOrigin = 'anonymous';
      s.onload = resolve;
      s.onerror = () => {
        scannerLoad = null;
        reject(new Error());
      };
      document.head.append(s);
    });
  return scannerLoad;
}
async function scan() {
  const quick = data.tables
    .filter((t) => t.active !== false)
    .map((t) => button('table', esc(label(t.name)), t.id, 'ghost small'))
    .join('');
  openSheet(
    'scan',
    'Scan table QR',
    `<p>${demo ? 'Camera is off in this preview. Choose a sample table below.' : 'Centre the code on your table inside the frame.'}</p>
    <div id="reader">${demo ? icon('scan', 83) : 'Starting camera…'}</div>
    <p>Choose a table manually</p><div class="row">${quick || button('tables', 'View tables')}</div>`,
  );
  if (demo) return;
  const token = ++scanEpoch;
  try {
    await scannerLibrary();
    if (token !== scanEpoch) return;
    const reader = (camera = new Html5Qrcode('reader'));
    await reader.start(
      { facingMode: 'environment' },
      {
        fps: 10,
        qrbox: (w, h) => {
          const n = Math.floor(Math.min(w, h) * 0.7);
          return { width: n, height: n };
        },
      },
      (raw) => {
        if (token !== scanEpoch) return;
        let id = raw.trim();
        if (!id.startsWith('tbl-')) {
          try {
            const query = new URL(id).searchParams;
            id =
              (query.get('parlor') || parlorId).toLowerCase() === parlorId ? query.get('table') : null;
          } catch {
            id = null;
          }
        }
        if (!tableBy(id)) return alertUser('Scan a table code for this club.');
        room.strike(4);
        showTable(id);
      },
      () => {},
    );
    if (token !== scanEpoch) await reader.stop();
  } catch {
    if (token !== scanEpoch) return;
    stopCamera();
    $('reader').textContent = 'Camera unavailable. Choose your table below.';
  }
}
function login() {
  openSheet(
    'login',
    'Staff login',
    demo
      ? `<p>Explore the counter with sample data. No PIN or real transactions.</p>${button('demoOwner', 'Preview owner', '', 'primary')} ${button('demoStaff', 'Preview staff')}`
      : `<form id="loginForm">${field('pin', 'Owner or staff PIN', 'password', 'inputmode="numeric" autocomplete="current-password" maxlength="80"')}${submit('Unlock desk')}</form>`,
  );
}

function sessions() {
  return (
    heading('Sessions', 'Open and recently settled tables.') +
    `<div class="grid">${
      data.sessions
        .map(
          (s) =>
            `<article class="panel"><div class="line"><h3>${esc(label(s.tableLabel))}</h3>${badge(s)}</div>
    <div class="row"><strong class="numbers" data-time="${esc(s.id)}"></strong>${esc(s.zoneName)} · ${money(s.appliedHourlyRate)}/hr</div>
    ${['CLOSED_PAID', 'ENDED_UNPAID'].includes(s.status) ? '<p>Total ' + money(s.totalFee) + '</p>' : ''}
    ${s.status !== 'CLOSED_PAID' ? button('table', 'Manage', s.tableId, 'ghost small') : ''}</article>`,
        )
        .join('') || empty('No sessions yet.')
    }</div>`
  );
}
function menu() {
  return `<div class="grid">${data.menuItems.map((m) => `<div class="panel line"><div><small>${esc(m.category)}</small><h3>${esc(m.name)}</h3></div><strong>${money(m.price)}</strong></div>`).join('')}</div>`;
}
function setup() {
  const groups = [
    ['zone', 'Zones', data.zones],
    ['table', 'Tables', data.tables],
  ];
  if (features().addonsEnabled) groups.push(['menu_item', 'Menu', data.menuItems]);
  return (
    heading('Club setup') +
    '<div class="grid">' +
    groups
      .map(
        ([kind, name, list]) =>
          `<article class="panel"><div class="line"><h3>${name}</h3>${button('create', '+ Add', kind, 'ghost small')}</div>
    ${list.map((v) => `<div class="line divide"><span>${esc(kind === 'table' ? label(v.name) : v.name)} · ${kind === 'table' ? money(v.hourlyRate) + '/hr' : kind === 'zone' ? esc(v.environment) : money(v.price)}</span>${button('delete_' + kind, 'Remove', v.id, 'link')}</div>`).join('')}</article>`,
      )
      .join('') +
    '</div>'
  );
}
function newItem(kind) {
  if (kind === 'table' && !data.zones.length) return toast('Add a zone first.');
  let more = '';
  if (kind === 'zone')
    more = dropdown(
      'environment',
      'Environment',
      ['Non-AC', 'AC', 'VIP'].map((x) => [x, x]),
    );
  if (kind === 'menu_item')
    more =
      field('category', 'Category', 'text', 'value="Drinks"') +
      field('price', 'Price', 'number', 'min="0" step=".01"');
  if (kind === 'table')
    more =
      dropdown(
        'zoneId',
        'Zone',
        data.zones.map((z) => [z.id, z.name]),
      ) +
      field('gameType', 'Game', 'text', 'value="Snooker"') +
      field('hourlyRate', 'Hourly rate', 'number', 'min=".01" step=".01"') +
      field('minMinutes', 'Minimum minutes', 'number', 'min="0" value="15"');
  openSheet(
    'create',
    'Add ' + kind.replace('_', ' '),
    `<form data-route="manage" data-command="upsert_${kind}">${field('name', 'Name')}${more}${submit('Save')}</form>`,
  );
}
function tournaments() {
  const top = heading('Tournaments', 'Round robin · Standings and matches');
  if (data.cupError) return top + empty('Couldn’t load matches. Refresh to try again.');
  return (
    top +
    (staff() ? button('newCup', 'New tournament', '', 'primary') : '') +
    (data.tournaments
      .map(
        (t) => `<article class="panel tournament">
    <div class="line"><h3>${esc(t.name)}</h3><small>Best of ${+t.bestOf} · Prize pool ${money(t.prizePool)}</small></div>
    <div class="scroll"><table><thead><tr><th>Player</th><th>Played</th><th>Won</th><th>Lost</th><th>+/−</th><th>Pts</th></tr></thead><tbody>
    ${(t.standings || []).map((r) => `<tr><td>${esc(r.player)}</td><td>${+r.played}</td><td>${+r.wins}</td><td>${+r.losses}</td><td>${+r.frameDiff}</td><td>${+r.points}</td></tr>`).join('')}
    </tbody></table></div>
    <h3>Matches</h3>${(t.matches || []).map((m) => `<div class="line divide"><span>${esc(m.playerA)} vs ${esc(m.playerB)}</span>${m.status === 'COMPLETED' ? pill(m.framesA + ' – ' + m.framesB + ' · ' + m.winner) : staff() ? button('result', 'Log result', m.id, 'ghost small') : 'Pending'}</div>`).join('')}</article>`,
      )
      .join('') || empty('No tournaments scheduled.'))
  );
}
function newCup() {
  openSheet(
    'newCup',
    'New tournament',
    `<form data-route="tournaments" data-command="create">
    ${field('name', 'Tournament name')}${dropdown(
      'bestOf',
      'Format',
      [1, 3, 5].map((n) => [n, 'Best of ' + n]),
    )}
    <div class="pair">${field('entryFee', 'Entry fee', 'number', 'min="0" value="0"')}${field('topUpPool', 'Pool top-up', 'number', 'min="0" value="0"')}</div>
    ${field('players', 'Player names, separated by commas')}${submit('Create tournament')}</form>`,
  );
}
function result(id) {
  const t = data.tournaments.find((t) => t.matches.some((m) => m.id === id));
  const m = t.matches.find((m) => m.id === id);
  const attrs = `min="0" max="${Math.ceil(t.bestOf / 2)}" value="0"`;
  openSheet(
    'result',
    'Match result',
    `<form data-route="tournaments" data-command="log_result">
    <input type="hidden" name="matchId" value="${esc(id)}"><div class="pair">${field('framesA', esc(m.playerA), 'number', attrs)}${field('framesB', esc(m.playerB), 'number', attrs)}</div>${submit('Save result')}</form>`,
  );
}

// Device-local practice scoreboard. It never posts results to a tournament.
const scoreKey = 'score:' + parlorId;
const initialScore = () => ({
  names: ['Player 1', 'Player 2'],
  scores: [0, 0],
  frames: [0, 0],
  turn: 0,
  undo: [],
});
let score = initialScore();
try {
  const saved = JSON.parse(room.get(scoreKey));
  if (saved?.names?.length === 2 && saved.scores?.length === 2 && Array.isArray(saved.undo))
    score = saved;
} catch {}
function renderScore() {
  const palette = ['#cf3832', '#f6d24f', '#248455', '#825035', '#2470c1', '#ef9abb', '#141618'];
  update(
    $('page'),
    `<div class="title"><div class="eyebrow">Practice · This device</div><h2>Scorekeeper</h2>
    <p>Choose the striker, then tap a ball to add its value.</p></div>
    <div class="panel scoreboard">
      <div class="pair">${[0, 1]
        .map(
          (
            i,
          ) => `<button class="plain player" data-action="turn" data-id="${i}" aria-pressed="${i === score.turn}">
        ${esc(score.names[i])}<strong>${+score.scores[i]}</strong>${+score.frames[i]} ${score.frames[i] === 1 ? 'frame' : 'frames'}</button>`,
        )
        .join('')}</div>
      <div class="balls">${palette.map((color, i) => `<button class="plain ball" aria-label="Add ${i + 1}" style="--ball:${color}" data-action="point" data-id="${i + 1}"><span>${i + 1}</span></button>`).join('')}</div>
      <div class="row score-actions">${button('undo', 'Undo', '', 'ghost small')}${button('names', 'Edit names', '', 'ghost small')}
      ${button('frame', 'Finish frame', '', 'primary small')}</div></div><div class="tools">${button('reset', 'Reset match', '', 'link')}</div>`,
  );
}
function storeScore() {
  if (!room.save(scoreKey, JSON.stringify(score))) toast('Score kept until this page closes.');
  renderScore();
}
function changeScore(action, n) {
  if (action === 'undo') {
    if (!score.undo.length) return toast('No previous shot');
    Object.assign(score, score.undo.pop());
  } else {
    const { scores, frames, turn } = score;
    score.undo.push({ scores: [...scores], frames: [...frames], turn });
    if (score.undo.length > 100) score.undo.shift();
    if (action === 'turn') score.turn = n;
    if (action === 'point') score.scores[turn] += n;
    if (action === 'frame') {
      score.frames[n]++;
      score.scores = [0, 0];
      score.turn = 1 - n;
    }
  }
  storeScore();
}

async function transaction(job, notice) {
  if (busy) return;
  ++generation;
  polling = false;
  busy = true;
  clearTimeout(nextPoll);
  $('sheet').setAttribute('aria-busy', 'true');
  let ok = false;
  try {
    await job();
    ok = true;
    dismiss();
    if (notice) toast(notice);
  } catch (e) {
    alertUser(
      e instanceof TypeError || e.name === 'AbortError'
        ? 'Connection interrupted. Check the floor before retrying.'
        : e.message,
    );
  } finally {
    busy = false;
    $('sheet').removeAttribute('aria-busy');
    await refresh(true);
  }
  return ok;
}
async function write(route, body) {
  const id = selected;
  if (offline) return alertUser('Reconnect and refresh before making changes.');
  const ok = await transaction(() => clubService.write(route, body), demo ? 'Preview updated' : 'Saved');
  if (ok && !sheet && route === 'sessions' && tableBy(id) && body.action !== 'mark_paid') showTable(id);
}
async function authenticate(value) {
  if (await transaction(() => clubService.login(value))) go('tables');
}
function lock() {
  generation++;
  polling = false;
  clubService.lock();
  dismiss();
  data = { ...data, role: 'player', sessions: [], sessionItems: [], tournaments: [] };
  ready = false;
  go('home');
  refresh(true);
}
$('content').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target,
    fields = Object.fromEntries(new FormData(form));
  for (const input of form.elements) {
    if (!input.name) continue;
    fields[input.name] = input.type === 'number' ? Number(input.value) : input.value.trim();
    if (fields[input.name] === '') return alertUser('Fill in each field.');
  }
  if (form.id === 'loginForm') return authenticate(fields.pin);
  if (form.id === 'names') {
    score.names = [fields.a, fields.b];
    dismiss();
    return storeScore();
  }
  const action = form.dataset.command;
  if (action === 'create') {
    fields.players = fields.players
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (
      fields.players.length < 2 ||
      new Set(fields.players.map((x) => x.toLowerCase())).size !== fields.players.length
    )
      return alertUser('Enter at least two distinct names.');
  }
  if (
    action === 'log_result' &&
    (fields.framesA === fields.framesB ||
      Math.max(fields.framesA, fields.framesB) !== Number(form.elements.framesA.max))
  )
    return alertUser('Enter a winning score for this format.');
  write(form.dataset.route, { action, ...fields });
});
const messages = {
  start: ['Start session?', 'Start the clock now.'],
  approve: ['Approve start?', 'Start the table clock.'],
  request_end: ['Stop the clock?', 'Request settlement at the counter. This freezes the session timer.'],
  end: ['End and bill?', 'Close this session and calculate the bill, including any extras.'],
  mark_paid: ['Payment received?', 'Only confirm after collecting the full amount.'],
};
function sessionAction(action, id) {
  const session = data.sessions.find((s) => s.id === id);
  const table = action === 'start' ? tableBy(id) : tableBy(session?.tableId);
  if (!table || table.id !== selected) return alertUser('Refresh and select this table again.');
  const body =
    action === 'start'
      ? { action, tableId: id, ...(staff() ? { directStart: true } : {}) }
      : { action, id };
  const [title, text] =
    action === 'start' && !staff()
      ? ['Request start?', 'The counter will approve your session.']
      : messages[action];
  const cost =
    action === 'mark_paid'
      ? money(session.totalFee)
      : money(session?.appliedHourlyRate ?? table.hourlyRate) + '/hr';
  ask(
    title,
    label(table.name) + ' · ' + cost + '. ' + text,
    () => write('sessions', body),
    action === 'end',
  );
}
async function act(action, id) {
  if (busy && action !== 'lock') return;
  if (Object.hasOwn(messages, action)) return sessionAction(action, id);
  if (action.startsWith('delete_') && data.role === 'owner') {
    const item = [...data.tables, ...data.zones, ...data.menuItems].find((x) => x.id === id);
    return ask(
      'Remove ' + item.name + '?',
      'This will remove the item from the club.',
      () => write('manage', { action, id }),
      true,
    );
  }
  switch (action) {
    case 'close':
    case 'cancel':
      return dismiss();
    case 'confirm':
      return pending?.();
    case 'scan':
      return scan();
    case 'login':
      return login();
    case 'demoOwner':
    case 'demoStaff':
      if (demo) return authenticate(action === 'demoOwner' ? 'owner' : 'staff');
      break;
    case 'lock':
      return lock();
    case 'table':
      return showTable(id);
    case 'filter':
      filter = id;
      drawPage();
      document
        .querySelector('[data-action="filter"][data-id="' + id + '"]')
        ?.focus({ preventScroll: true });
      break;
    case 'browse':
      $('floor').scrollIntoView({
        behavior: document.body.classList.contains('still') ? 'instant' : 'smooth',
      });
      break;
    case 'top':
      window.scrollTo({
        top: 0,
        behavior: document.body.classList.contains('still') ? 'instant' : 'smooth',
      });
      break;
    case 'refresh':
      await refresh(true);
      return offline ? alertUser('Still offline. Try again shortly.') : toast('Floor refreshed');
    case 'sessions':
    case 'tables':
    case 'score':
      return go(action);
    case 'share': {
      const url = shareUrl(id);
      try {
        if (navigator.share) await navigator.share({ title: label(tableBy(id).name), url });
        else {
          await navigator.clipboard.writeText(url);
          $('content').querySelector('[data-action="share"]').textContent = 'Copied';
        }
      } catch (e) {
        if (e.name !== 'AbortError')
          openSheet(
            'link',
            'Table link',
            field('url', 'Copy link', 'text', `readonly value="${esc(url)}"`),
          );
      }
      break;
    }
    case 'estimate':
      return estimate(id);
    case 'create':
      return newItem(id);
    case 'newCup':
      return newCup();
    case 'result':
      return result(id);
    case 'add_item':
      return openSheet(
        'item',
        'Add an item',
        `<form data-route="sessions" data-command="add_item">
      <input type="hidden" name="sessionId" value="${esc(id)}">
      ${dropdown(
        'menuItemId',
        'Menu',
        data.menuItems.map((m) => [m.id, m.name + ' · ' + money(m.price)]),
      )}${submit('Add to bill')}</form>`,
      );
    case 'names':
      return openSheet(
        'names',
        'Edit names',
        `<form id="names">${score.names.map((n, i) => field(i ? 'b' : 'a', 'Player ' + (i + 1), 'text', `maxlength="28" value="${esc(n)}"`)).join('')}${submit('Save')}</form>`,
      );
    case 'reset':
      return ask(
        'Reset match?',
        'Clear all frames and scores on this device.',
        () => {
          score = initialScore();
          dismiss();
          storeScore();
        },
        true,
      );
    case 'frame': {
      if (score.scores[0] === score.scores[1]) return toast('Break the tie before ending the frame.');
      const n = score.scores[0] > score.scores[1] ? 0 : 1;
      return ask(
        'Finish frame?',
        score.names[n] + ' wins ' + score.scores[n] + ' to ' + score.scores[1 - n] + '.',
        () => {
          dismiss();
          changeScore('frame', n);
        },
      );
    }
    case 'undo':
    case 'point':
    case 'turn':
      return changeScore(action, +id);
  }
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn || (busy && btn.dataset.action !== 'lock')) return;
  if (btn.dataset.go) go(btn.dataset.go);
  if (btn.dataset.action) act(btn.dataset.action, btn.dataset.id);
});
$('sheet').addEventListener('cancel', (e) => {
  e.preventDefault();
  if (!busy) dismiss();
});
$('sheet').addEventListener('click', (e) => {
  if (e.target !== $('sheet') || busy) return;
  const r = e.target.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
});
window.addEventListener('popstate', () => {
  if (!busy) {
    go(location.hash.slice(1) || 'home', false);
    const id = new URLSearchParams(location.search).get('table');
    if (id) showTable(id);
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(nextPoll);
    if (sheet === 'scan') dismiss();
  } else refresh(true);
});
window.addEventListener('pagehide', stopCamera);
$('scan').insertAdjacentHTML('afterbegin', icon('scan', 22));
$('browse').insertAdjacentHTML('beforeend', icon('down', 18));
$('close').innerHTML = icon('close');
page = location.hash.slice(1) || 'home';
const requested = page;
drawPage();
setInterval(tick, 1000);
refresh().then(() => {
  if (
    location.hash.slice(1) === requested &&
    requested !== page &&
    pages().some(([p]) => p === requested)
  )
    go(requested, false);
  if (qrPage && !sheet && !location.hash && !demo) showTable(initialTable);
});
