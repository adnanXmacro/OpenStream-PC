'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const idle = $('idle'), player = $('player'), video = $('video'), overlay = $('overlay');
  let hls = null;
  let active = false;
  let subtitleUrl = null;
  let hideTimer = null;
  let toastTimer = null;
  let netRetries = 0;

  // ---------------------------------------------------------------- helpers
  function toast(text, ms = 4000) {
    const t = $('toast');
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }

  function fmt(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }

  const duration = () => (Number.isFinite(video.duration) ? video.duration : 0);

  // ---------------------------------------------------------------- idle / pairing screen
  async function refreshPairing() {
    if (player.hidden === false) return;
    try {
      const info = await window.osp.getPairing();
      $('pin').textContent = info.pinFormatted;
      const lock = $('lock');
      lock.hidden = !info.locked;
      if (info.locked) lock.textContent = `Too many wrong tries. Wait ${info.lockSeconds} s.`;
      const addrs = $('addrs');
      addrs.textContent = '';
      if (info.addresses.length === 0) {
        addrs.textContent = 'No network connection found';
      } else {
        info.addresses.forEach((a) => {
          const line = document.createElement('div');
          line.textContent = `${a.address}:${info.port} `;
          const nm = document.createElement('span');
          nm.textContent = `(${a.name})`;
          line.appendChild(nm);
          addrs.appendChild(line);
        });
      }
      const qr = $('qr');
      if (info.qr) { qr.src = info.qr; qr.hidden = false; $('qr-none').hidden = true; } else { qr.hidden = true; $('qr-none').hidden = false; }
      $('devices').textContent = info.devices === 0 ? 'No phones paired yet' : `${info.devices} phone${info.devices === 1 ? '' : 's'} paired`;
      $('forget').hidden = info.devices === 0;
      $('version').textContent = `${info.name} · v${info.version}`;
    } catch { /* main process busy; try again on the next tick */ }
  }

  $('forget').addEventListener('click', async () => {
    await window.osp.forgetPhones();
    toast('All phones forgotten. Use the new PIN to pair again.');
    refreshPairing();
  });

  // ---------------------------------------------------------------- playback
  function destroyPlayer() {
    if (hls) { try { hls.destroy(); } catch { /* ignore */ } hls = null; }
    video.pause();
    video.removeAttribute('src');
    while (video.firstChild) video.removeChild(video.firstChild);
    video.load();
    if (subtitleUrl) { URL.revokeObjectURL(subtitleUrl); subtitleUrl = null; }
    $('cc').hidden = true;
    $('cc').classList.remove('active');
  }

  function showIdle() {
    player.hidden = true;
    idle.hidden = false;
    refreshPairing();
  }

  function stopPlayback(notify = true) {
    active = false;
    destroyPlayer();
    if (notify) window.osp.sendStopped();
    showIdle();
  }

  function startPlayback(p) {
    destroyPlayer();
    active = true;
    netRetries = 0;
    idle.hidden = true;
    player.hidden = false;
    $('title').textContent = p.title || '';
    const ep = [];
    if (p.seasonNumber != null && p.episodeNumber != null) ep.push(`S${p.seasonNumber} E${p.episodeNumber}`);
    if (p.episodeTitle) ep.push(p.episodeTitle);
    $('episode').textContent = ep.join(' · ');
    showOverlay();

    const startAt = (p.positionMs || 0) / 1000;
    video.addEventListener('loadedmetadata', () => {
      const d = duration();
      if (startAt > 1 && (d === 0 || startAt < d - 5)) video.currentTime = startAt;
    }, { once: true });

    if (p.subtitleVtt) {
      subtitleUrl = URL.createObjectURL(new Blob([p.subtitleVtt], { type: 'text/vtt' }));
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = p.subtitleLabel || 'Subtitles';
      track.srclang = 'en';
      track.src = subtitleUrl;
      track.default = true;
      video.appendChild(track);
      $('cc').hidden = false;
      $('cc').classList.add('active');
      track.addEventListener('load', () => { if (video.textTracks[0]) video.textTracks[0].mode = 'showing'; });
    }

    const isHls = p.isM3u8 || /\.m3u8(\?|$)/i.test(p.streamUrl);
    if (isHls) {
      if (window.Hls && window.Hls.isSupported()) {
        hls = new window.Hls({ maxBufferLength: 30 });
        hls.on(window.Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR && netRetries < 3) { netRetries += 1; hls.startLoad(); return; }
          if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
          toast(`Playback failed: ${data.details || 'stream error'}`, 8000);
        });
        hls.loadSource(p.streamUrl);
        hls.attachMedia(video);
      } else {
        toast('This stream needs HLS support, which is unavailable here.', 8000);
        return;
      }
    } else {
      video.src = p.streamUrl;
    }
    video.play().catch(() => { /* user can press play */ });
  }

  // ---------------------------------------------------------------- controls
  const togglePlay = () => { if (!active) return; if (video.paused) video.play().catch(() => {}); else video.pause(); };
  const seekTo = (sec) => { if (active && Number.isFinite(sec)) video.currentTime = Math.max(0, Math.min(sec, duration() || sec)); };
  const seekBy = (sec) => seekTo(video.currentTime + sec);
  const setVolume = (v) => { video.volume = Math.max(0, Math.min(1, v)); $('vol').value = Math.round(video.volume * 100); toast(`Volume ${Math.round(video.volume * 100)}%`, 900); };

  function handleKey(key) {
    switch (key) {
      case 'dpad_left': seekBy(-10); break;
      case 'dpad_right': seekBy(10); break;
      case 'dpad_up': setVolume(video.volume + 0.1); break;
      case 'dpad_down': setVolume(video.volume - 0.1); break;
      case 'dpad_center': togglePlay(); break;
      case 'back': case 'home': stopPlayback(); break;
      case 'menu': showOverlay(); break;
      default: break;
    }
  }

  function handleCommand(c) {
    if (!active) return;
    const cmd = String(c.command || '').toLowerCase();
    switch (cmd) {
      case 'play_pause': togglePlay(); break;
      case 'play': video.play().catch(() => {}); break;
      case 'pause': video.pause(); break;
      case 'stop': stopPlayback(); break;
      case 'seek': if (Number.isFinite(c.valueMs)) seekTo(c.valueMs / 1000); break;
      case 'seek_relative': if (Number.isFinite(c.valueMs)) seekBy(c.valueMs / 1000); break;
      case 'volume_up': setVolume(video.volume + 0.1); break;
      case 'volume_down': setVolume(video.volume - 0.1); break;
      case 'key': handleKey(String(c.key || '').toLowerCase()); break;
      case 'next_episode': case 'prev_episode': case 'text_input':
        toast('That button is not supported on OpenStream PC yet.'); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- overlay + status
  function showOverlay() {
    overlay.classList.remove('hidden');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (active && !video.paused) overlay.classList.add('hidden'); }, 3000);
  }
  player.addEventListener('mousemove', showOverlay);
  player.addEventListener('click', (e) => { if (e.target === video) togglePlay(); });
  video.addEventListener('dblclick', () => window.osp.toggleFullscreen());

  function updateUi() {
    $('play').textContent = video.paused ? 'Play' : 'Pause';
    const d = duration();
    $('time').textContent = `${fmt(video.currentTime)} / ${fmt(d)}`;
    if (d > 0 && document.activeElement !== $('seek')) $('seek').value = Math.round((video.currentTime / d) * 1000);
  }

  function report() {
    updateUi();
    if (!active) return;
    window.osp.sendStatus({
      isPlaying: !video.paused && !video.ended,
      positionMs: Math.round(video.currentTime * 1000),
      durationMs: Math.round(duration() * 1000),
    });
  }

  ['play', 'pause', 'seeked', 'ended'].forEach((ev) => video.addEventListener(ev, report));
  video.addEventListener('waiting', () => { $('buffering').hidden = false; });
  ['playing', 'canplay'].forEach((ev) => video.addEventListener(ev, () => { $('buffering').hidden = true; }));
  video.addEventListener('pause', showOverlay);
  video.addEventListener('error', () => {
    if (!active) return;
    const codes = { 1: 'aborted', 2: 'network error', 3: 'cannot decode this video', 4: 'format not supported' };
    toast(`Playback failed: ${codes[video.error && video.error.code] || 'unknown error'}. Some formats (MKV, HEVC, DTS) are not supported on PC yet.`, 9000);
  });
  setInterval(report, 1000);

  $('play').addEventListener('click', togglePlay);
  $('back10').addEventListener('click', () => seekBy(-10));
  $('fwd10').addEventListener('click', () => seekBy(10));
  $('stop').addEventListener('click', () => stopPlayback());
  $('full').addEventListener('click', () => window.osp.toggleFullscreen());
  $('seek').addEventListener('input', (e) => { const d = duration(); if (d > 0) seekTo((Number(e.target.value) / 1000) * d); });
  $('vol').addEventListener('input', (e) => { video.volume = Number(e.target.value) / 100; });
  $('cc').addEventListener('click', () => {
    const tt = video.textTracks[0];
    if (!tt) return;
    tt.mode = tt.mode === 'showing' ? 'hidden' : 'showing';
    $('cc').classList.toggle('active', tt.mode === 'showing');
  });

  window.addEventListener('keydown', (e) => {
    if (!active) return;
    if (e.key === ' ') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') seekBy(-10);
    else if (e.key === 'ArrowRight') seekBy(10);
    else if (e.key === 'ArrowUp') setVolume(video.volume + 0.1);
    else if (e.key === 'ArrowDown') setVolume(video.volume - 0.1);
    else if (e.key === 'f' || e.key === 'F') window.osp.toggleFullscreen();
    else if (e.key === 'Escape') window.osp.setFullscreen(false);
    showOverlay();
  });

  // ---------------------------------------------------------------- wiring
  window.osp.onLoad(startPlayback);
  window.osp.onCommand(handleCommand);
  window.osp.onToast((m) => toast(m, 7000));
  window.osp.onPaired(() => { toast('Phone paired.'); refreshPairing(); });
  refreshPairing();
  setInterval(refreshPairing, 3000);
})();
