// Billiard room ambience. No audio context until the visitor enables sound.
const room = (() => {
  const icons = {
    mute: 'M11 4 5 9H2v6h3l6 5zM16 9l6 6m0-6-6 6',
    audio: 'M11 4 5 9H2v6h3l6 5zM15 8q4 4 0 8m3-11q7 7 0 14',
    pause: 'M9 6v12m6-12v12',
    play: 'M7 4v16l12-8z',
    scan: 'M3 8V3h5m8 0h5v5m0 8v5h-5m-8 0H3v-5M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h1v3h2m0-3h.1',
    person: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4.5 21c0-8 15-8 15 0',
    lock: 'M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
    down: 'M12 4v16m-7-7 7 7 7-7',
    arrow: 'M4 12h16m-7-7 7 7-7 7',
    close: 'M6 6l12 12M6 18 18 6',
    refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
    home: 'M3 10l9-8 9 8v11h-6v-8H9v8H3z',
    tables: 'M3 5h18v14H3zM3 8h3V5m12 0v3h3M3 16h3v3m12 0v-3h3M12 5v2m0 10v2',
    score: 'M2 5h20v14H2zM12 5v14M6 10h2v4H6zM16 10h1v4',
    cup: 'M7 3h10v6a5 5 0 0 1-10 0zM7 5H3q0 7 5 7m9-7h4q0 7-5 7m-4 2v6m-4 1h8',
    menu: 'M3 5h17l-2 16H6L4 5m9 0 2-3h5M6 12q3-2 6 0t6 0',
    calc: 'M5 2h14v20H5zM9 6h6M9 11h.2m3 0h.2m3 0h.2M9 14h.2m3 0h.2m3 0h.2M9 17h.2m3 0h.2m3 0h.2',
    gear: 'M3 6h4m4 0h10M3 18h10m4 0h4M7 3v6h4V3zm6 12v6h4v-6z',
    share: 'M8 9H4v12h16V9h-4M12 14V2M8 6l4-4 4 4',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2',
  };
  function icon(name, size = 20) {
    return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="${name === 'pause' ? 3 : 1.8}"><path d="${icons[name]}"/></svg>`;
  }
  const get = (key) => {
    try {
      return localStorage.getItem('cue:' + key);
    } catch {
      return null;
    }
  };
  function save(key, value) {
    try {
      localStorage.setItem('cue:' + key, value);
      return true;
    } catch {
      return false;
    }
  }
  const sound = document.querySelector('#sound'),
    motion = document.querySelector('#motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let playing = !reduced.matches && get('motion') !== 'off';
  let audible = get('audio') === 'on',
    audio;
  function controls() {
    for (const [button, on, name, symbol] of [
      [motion, playing, 'Background motion', playing ? 'pause' : 'play'],
      [sound, audible, 'Sound effects', audible ? 'audio' : 'mute'],
    ]) {
      button.setAttribute('aria-pressed', String(on));
      button.setAttribute('aria-label', name);
      button.title = name + (on ? ' on' : ' off');
      button.innerHTML = icon(symbol);
    }
    document.body.classList.toggle('still', !playing);
  }
  function strike(semitones = 0) {
    if (!audible) return;
    try {
      audio ??= new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume().catch(() => {});
      const t = audio.currentTime;
      for (const [hz, amp, length, delay] of [
        [580, 0.055, 0.06, 0],
        [1640, 0.032, 0.034, 0],
        [3230, 0.021, 0.015, 0],
        [790, 0.017, 0.076, 0.036],
      ]) {
        const osc = audio.createOscillator(),
          env = audio.createGain();
        osc.frequency.value = hz * 2 ** (semitones / 12);
        env.gain.setValueAtTime(amp, t + delay);
        env.gain.exponentialRampToValueAtTime(0.0001, t + delay + length);
        osc.connect(env).connect(audio.destination);
        osc.start(t + delay);
        osc.stop(t + delay + length);
      }
    } catch {
      audible = false;
      controls();
    }
  }
  sound.onclick = () => {
    audible = !audible;
    save('audio', audible ? 'on' : 'off');
    controls();
  };
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button,a');
    if (btn) strike(btn.dataset.go ? -4 : btn.classList.contains('primary') ? 3 : 0);
  });

  // Two layers of drifting chalk dust, capped at 30 fps and suspended offscreen.
  const canvas = document.querySelector('#chalk'),
    ctx = canvas.getContext('2d');
  const hero = document.querySelector('#hero');
  const dust = Array.from({ length: 90 }, () => [Math.random(), Math.random(), Math.random() + 0.25]);
  let frame,
    last = 0,
    time = 0,
    shown = false;
  function draw(ms) {
    frame = requestAnimationFrame(draw);
    if (ms - last < 33) return;
    time += Math.min(ms - last, 60) / 1000;
    last = ms;
    const w = canvas.width,
      h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    for (const [u, v, s] of dust) {
      const x = (u + 0.025 * Math.sin(time * 0.32 + v * 22)) * w,
        y = ((((v - time * 0.023 * s) % 1) + 1) % 1) * h;
      ctx.fillStyle = `rgba(255,230,161,${(0.24 + 0.2 * Math.sin(time * 1.2 + u * 60)) * s * Math.sin((Math.PI * y) / h)})`;
      ctx.beginPath();
      ctx.arc(x, y, s * 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  function resume() {
    cancelAnimationFrame(frame);
    const active = playing && shown && !document.hidden;
    hero.classList.toggle('idle', !active);
    if (active && ctx) frame = requestAnimationFrame(draw);
  }
  new ResizeObserver(() => {
    canvas.width = hero.offsetWidth;
    canvas.height = hero.offsetHeight;
  }).observe(hero);
  new IntersectionObserver(([e]) => {
    shown = e.isIntersecting;
    resume();
  }).observe(hero);
  document.addEventListener('visibilitychange', resume);
  reduced.addEventListener('change', () => {
    playing = !reduced.matches && get('motion') !== 'off';
    controls();
    resume();
  });
  motion.onclick = () => {
    playing = !playing;
    save('motion', playing ? 'on' : 'off');
    controls();
    resume();
  };
  hero.onpointermove = (e) => {
    if (!playing || e.pointerType !== 'mouse') return;
    hero.style.setProperty('--px', (0.5 - e.clientX / innerWidth) * 14 + 'px');
    hero.style.setProperty('--py', (0.5 - e.clientY / innerHeight) * 10 + 'px');
  };
  controls();
  return { icon, get, save, strike };
})();
