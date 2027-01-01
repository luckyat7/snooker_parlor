// The QR route always runs in player mode, including when opened by a staff member.
const clubService = (() => {
  const base = 'https://snooker-parlor-api-v2.azurewebsites.net/api';
  const key = 'pin:' + parlorId;
  let pin = '';
  try {
    if (!qrPage) pin = sessionStorage.getItem(key) || '';
  } catch {
    /* Memory only. */
  }
  function setPin(value) {
    pin = value;
    try {
      if (pin) sessionStorage.setItem(key, pin);
      else sessionStorage.removeItem(key);
    } catch {}
  }
  async function request(route, body, credential = pin) {
    const query = body
      ? ''
      : '?action=' +
        (route === 'tenant' ? 'config' : 'list') +
        '&parlorId=' +
        encodeURIComponent(parlorId);
    const headers = { 'Content-Type': 'application/json' };
    if (credential) headers['x-pin'] = credential;
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(base + '/' + route + query, {
        method: body ? 'POST' : 'GET',
        headers,
        signal: controller.signal,
        cache: 'no-store',
        body: body ? JSON.stringify({ ...body, parlorId }) : undefined,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Server error ' + response.status);
      return data;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    preview: false,
    login: async (value) => {
      const config = await request('tenant', null, value);
      if (!['owner', 'staff'].includes(config.role))
        throw new Error('PIN not recognised. Please try again.');
      setPin(value);
    },
    lock: () => setPin(''),
    read: async (includeCup) => {
      const credential = pin;
      const cfg = await request('tenant', null, credential);
      if (!cfg.parlor || !Array.isArray(cfg.tables)) throw new Error('Missing club data');
      const canManage = credential && ['owner', 'staff'].includes(cfg.role);
      if (credential && !canManage && credential === pin) setPin('');
      const [sessions, cup] = await Promise.all([
        request('sessions', null, canManage ? credential : ''),
        includeCup && cfg.parlor.features?.tournamentsEnabled
          ? request('tournaments', null, canManage ? credential : '').catch(() => null)
          : {},
      ]);
      if (!Array.isArray(sessions.sessions)) throw new Error('Missing session data');
      return {
        ...cfg,
        zones: cfg.zones || [],
        menuItems: cfg.menuItems || [],
        role: canManage ? cfg.role : 'player',
        sessions: sessions.sessions,
        sessionItems: canManage ? sessions.sessionItems || [] : [],
        tournaments: cup?.tournaments || [],
        cupError: !cup,
      };
    },
    write: (route, body) => request(route, body),
  };
})();
