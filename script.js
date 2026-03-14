/**
 * XP GRIND — Study & Play Time Tracker
 * ======================================
 * Modules:
 *  - storage    : LocalStorage helpers
 *  - xpSystem   : XP state, leveling, display
 *  - timer      : Countdown/countup engine
 *  - manualPlay : Offline play time logging
 *  - chartMgr   : Chart.js weekly bar chart
 *  - streakMgr  : Daily streak tracking
 *  - noGooning  : Daily bonus checkbox
 *  - audio      : Web Audio API sound effects
 *  - init       : Bootstrap everything
 */

/* ════════════════════════════════════════
   MODULE: storage
   Thin wrappers around localStorage
════════════════════════════════════════ */
const storage = (() => {
  const PREFIX = 'xpgrind_';

  function get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      if (raw === null) return fallback;
      return JSON.parse(raw);
    } catch { return fallback; }
  }

  function set(key, value) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (e) { console.warn('Storage write failed', e); }
  }

  function remove(key) {
    localStorage.removeItem(PREFIX + key);
  }

  return { get, set, remove };
})();


/* ════════════════════════════════════════
   MODULE: audio
   Web Audio API for XP gain/loss sounds
════════════════════════════════════════ */
const audio = (() => {
  let ctx = null;

  function getCtx() {
    if (!ctx) {
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch { return null; }
    }
    return ctx;
  }

  function playTone(freq, type = 'sine', duration = 0.15, gain = 0.12) {
    const c = getCtx();
    if (!c) return;
    const osc = c.createOscillator();
    const vol = c.createGain();
    osc.connect(vol);
    vol.connect(c.destination);
    osc.type = type;
    osc.frequency.setValueAtTime(freq, c.currentTime);
    vol.gain.setValueAtTime(gain, c.currentTime);
    vol.gain.exponentialRampToValueAtTime(0.001, c.currentTime + duration);
    osc.start(c.currentTime);
    osc.stop(c.currentTime + duration);
  }

  function xpGain() {
    // Ascending chime: D5 → F#5
    playTone(587, 'sine', 0.12, 0.12);
    setTimeout(() => playTone(740, 'sine', 0.18, 0.1), 90);
  }

  function xpLoss() {
    // Descending blip
    playTone(280, 'triangle', 0.15, 0.08);
  }

  function bigGain() {
    // Three-note flourish
    playTone(523, 'sine', 0.1, 0.1);
    setTimeout(() => playTone(659, 'sine', 0.1, 0.1), 80);
    setTimeout(() => playTone(784, 'sine', 0.25, 0.12), 160);
  }

  return { xpGain, xpLoss, bigGain };
})();


/* ════════════════════════════════════════
   MODULE: xpSystem
   XP state, levels, display, animations
════════════════════════════════════════ */
const xpSystem = (() => {
  // Level thresholds (XP needed to be at that level)
  const LEVEL_THRESHOLDS = [0, 50, 120, 220, 360, 550, 800, 1100, 1500, 2000];

  const elValue  = document.getElementById('xpValue');
  const elBar    = document.getElementById('xpBarFill');
  const elLevel  = document.getElementById('xpLevel');
  const elFloat  = document.getElementById('xpFloater');

  let xp = 0;

  function load() {
    xp = storage.get('xp', 0);
    render();
  }

  function save() { storage.set('xp', xp); }

  function add(amount) {
    if (amount === 0) return;
    xp += amount;
    save();
    render();
    showFloater(amount);
    if (amount > 0) audio.xpGain();
    else            audio.xpLoss();
  }

  function addSilent(amount) {
    // Used for big grants (no floater / sound here, caller handles it)
    xp += amount;
    save();
    render();
  }

  function getXP() { return xp; }

  function getLevel(val) {
    let lvl = 1;
    for (let i = LEVEL_THRESHOLDS.length - 1; i >= 0; i--) {
      if (val >= LEVEL_THRESHOLDS[i]) { lvl = i + 1; break; }
    }
    return lvl;
  }

  function getBarProgress(val) {
    const lvl = getLevel(val);
    const current = LEVEL_THRESHOLDS[lvl - 1] || 0;
    const next    = LEVEL_THRESHOLDS[lvl]     || LEVEL_THRESHOLDS[LEVEL_THRESHOLDS.length - 1] + 500;
    return Math.min(((val - current) / (next - current)) * 100, 100);
  }

  function render() {
    // Bump animation
    elValue.classList.remove('xp-bump');
    void elValue.offsetWidth; // reflow
    elValue.classList.add('xp-bump');

    elValue.textContent = xp.toLocaleString();
    elLevel.textContent = `LVL ${getLevel(xp)}`;
    elBar.style.width   = `${getBarProgress(xp)}%`;
  }

  function showFloater(amount) {
    elFloat.textContent   = amount > 0 ? `+${amount} XP` : `${amount} XP`;
    elFloat.style.color   = amount > 0 ? 'var(--xp)' : 'var(--play)';
    elFloat.classList.remove('animate-up');
    void elFloat.offsetWidth;
    elFloat.classList.add('animate-up');
  }

  return { load, add, addSilent, getXP };
})();


/* ════════════════════════════════════════
   MODULE: timer
   Handles Study / Play timer engine
════════════════════════════════════════ */
const timer = (() => {
  // State
  let mode          = 'study';   // 'study' | 'play'
  let running       = false;
  let startEpoch    = null;   // epoch ms when last started
  let elapsed       = 0;      // total seconds accumulated before last start
  let intervalId    = null;

  // XP tick tracking (separate per mode)
  let studyXPTick   = 0;  // seconds into current 3-min chunk
  let playXPTick    = 0;  // seconds into current 1-min chunk

  // Session XP counter
  let sessionXP     = 0;

  // DOM
  const elDisplay   = document.getElementById('timerDisplay');
  const elCard      = document.getElementById('timerCard');
  const elModeLabel = document.getElementById('timerModeLabel');
  const elSessionXP = document.getElementById('sessionXP');
  const elNextTick  = document.getElementById('nextXPTick');
  const btnStart    = document.getElementById('btnStart');
  const btnPause    = document.getElementById('btnPause');
  const btnReset    = document.getElementById('btnReset');
  const btnStudy    = document.getElementById('btnStudy');
  const btnPlay     = document.getElementById('btnPlay');

  // Study: +1 XP every 3 min (180 sec)
  const STUDY_XP_INTERVAL = 180;
  // Play:  -1 XP every 1 min (60 sec)
  const PLAY_XP_INTERVAL  = 60;

  function formatTime(secs) {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
  }

  function getElapsed() {
    if (!running || !startEpoch) return elapsed;
    return elapsed + Math.floor((Date.now() - startEpoch) / 1000);
  }

  function save() {
    storage.set('timer', {
      mode,
      running,
      startEpoch: running ? startEpoch : null,
      elapsed:    getElapsed(),
      studyXPTick,
      playXPTick,
      sessionXP
    });
  }

  function load() {
    const s = storage.get('timer', null);
    if (!s) return;
    mode        = s.mode        || 'study';
    elapsed     = s.elapsed     || 0;
    studyXPTick = s.studyXPTick || 0;
    playXPTick  = s.playXPTick  || 0;
    sessionXP   = s.sessionXP   || 0;

    // If it was running when page closed, calculate missed seconds
    if (s.running && s.startEpoch) {
      startEpoch = s.startEpoch;
      const missedSecs = Math.floor((Date.now() - startEpoch) / 1000);
      // Apply missed XP ticks silently
      processMissedTime(missedSecs);
      elapsed = s.elapsed + missedSecs;
      startEpoch = Date.now();
      start(true); // resume without resetting elapsed
    }

    applyMode(mode, false);
    renderDisplay(getElapsed());
    renderUI();
  }

  function processMissedTime(seconds) {
    // Calculate how many XP ticks occurred while away
    if (mode === 'study') {
      const totalStudyTick = studyXPTick + seconds;
      const ticks = Math.floor(totalStudyTick / STUDY_XP_INTERVAL);
      studyXPTick = totalStudyTick % STUDY_XP_INTERVAL;
      if (ticks > 0) {
        xpSystem.addSilent(ticks);
        sessionXP += ticks;
        // Add study time to today
        dailyData.addTime('study', Math.floor(seconds / 60));
      }
    } else {
      const totalPlayTick = playXPTick + seconds;
      const ticks = Math.floor(totalPlayTick / PLAY_XP_INTERVAL);
      playXPTick = totalPlayTick % PLAY_XP_INTERVAL;
      if (ticks > 0) {
        xpSystem.addSilent(-ticks);
        sessionXP -= ticks;
        dailyData.addTime('play', Math.floor(seconds / 60));
      }
    }
  }

  function tick() {
    const totalSecs = getElapsed();
    renderDisplay(totalSecs);

    // XP tick logic
    if (mode === 'study') {
      studyXPTick++;
      // Track daily minutes
      if (studyXPTick % 60 === 0) dailyData.addTime('study', 1);
      if (studyXPTick >= STUDY_XP_INTERVAL) {
        studyXPTick = 0;
        xpSystem.add(1);
        sessionXP++;
        renderSessionXP();
        triggerConfetti();
      }
      // Next XP tick countdown
      const remaining = STUDY_XP_INTERVAL - studyXPTick;
      const rm = Math.floor(remaining / 60);
      const rs = remaining % 60;
      elNextTick.textContent = `Next XP in: ${rm}:${String(rs).padStart(2, '0')}`;
    } else {
      playXPTick++;
      if (playXPTick % 60 === 0) dailyData.addTime('play', 1);
      if (playXPTick >= PLAY_XP_INTERVAL) {
        playXPTick = 0;
        xpSystem.add(-1);
        sessionXP--;
        renderSessionXP();
      }
      const remaining = PLAY_XP_INTERVAL - playXPTick;
      elNextTick.textContent = `XP loss in: 0:${String(remaining).padStart(2, '0')}`;
    }

    save();
  }

  function renderDisplay(secs) {
    elDisplay.textContent = formatTime(secs);
  }

  function renderSessionXP() {
    const sign = sessionXP >= 0 ? '+' : '';
    elSessionXP.textContent = `Session: ${sign}${sessionXP} XP`;
  }

  function renderUI() {
    // Update mode buttons
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    document.querySelector(`[data-mode="${mode}"]`).classList.add('active');
    // Update card class
    elCard.classList.toggle('mode-study', mode === 'study');
    elCard.classList.toggle('mode-play',  mode === 'play');
    elModeLabel.textContent = mode === 'study' ? 'STUDY MODE' : 'PLAY MODE';
    renderSessionXP();
  }

  function applyMode(newMode, resetTicks = true) {
    mode = newMode;
    if (resetTicks) {
      studyXPTick = 0;
      playXPTick  = 0;
    }
    renderUI();
  }

  function start(resume = false) {
    if (running) return;
    running    = true;
    startEpoch = Date.now();
    if (!resume) elapsed = getElapsed();
    intervalId = setInterval(tick, 1000);
    btnStart.disabled  = true;
    btnPause.disabled  = false;
    elCard.classList.add('running');
    save();
  }

  function pause() {
    if (!running) return;
    elapsed    = getElapsed();
    running    = false;
    startEpoch = null;
    clearInterval(intervalId);
    btnStart.disabled  = false;
    btnPause.disabled  = true;
    elCard.classList.remove('running');
    save();
  }

  function reset() {
    pause();
    elapsed     = 0;
    studyXPTick = 0;
    playXPTick  = 0;
    sessionXP   = 0;
    renderDisplay(0);
    renderSessionXP();
    elNextTick.textContent = mode === 'study' ? 'Next XP in: 3:00' : 'XP loss in: 1:00';
    save();
  }

  function switchMode(newMode) {
    if (newMode === mode) return;
    const wasRunning = running;
    if (wasRunning) pause();
    applyMode(newMode, true);
    if (wasRunning) start();
    save();
  }

  // Event listeners
  btnStart.addEventListener('click', () => start());
  btnPause.addEventListener('click', () => pause());
  btnReset.addEventListener('click', () => reset());
  btnStudy.addEventListener('click', () => switchMode('study'));
  btnPlay.addEventListener('click',  () => switchMode('play'));

  return { load, getMode: () => mode, isRunning: () => running };
})();


/* ════════════════════════════════════════
   MODULE: dailyData
   Per-day study/play time tracking
════════════════════════════════════════ */
const dailyData = (() => {
  function todayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function getToday() {
    const key = todayKey();
    return storage.get(`day_${key}`, { study: 0, play: 0 });
  }

  function setToday(data) {
    storage.set(`day_${todayKey()}`, data);
  }

  function addTime(type, minutes) {
    const d = getToday();
    d[type] = (d[type] || 0) + minutes;
    setToday(d);
    updateSummary();
    chartMgr.refresh();
  }

  function updateSummary() {
    const d = getToday();
    document.getElementById('todayStudy').textContent = d.study || 0;
    document.getElementById('todayPlay').textContent  = d.play  || 0;
    const ratio = d.play > 0 ? (d.study / d.play).toFixed(1) : d.study > 0 ? '∞' : '—';
    document.getElementById('todayRatio').textContent = ratio;
  }

  function getLast7Days() {
    const result = [];
    for (let i = 6; i >= 0; i--) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      const key = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      const dayName = date.toLocaleDateString('en', { weekday: 'short' });
      const data = storage.get(`day_${key}`, { study: 0, play: 0 });
      result.push({ label: dayName, study: data.study || 0, play: data.play || 0 });
    }
    return result;
  }

  return { addTime, updateSummary, getLast7Days, getToday };
})();


/* ════════════════════════════════════════
   MODULE: manualPlay
   Log offline play time → deduct XP
════════════════════════════════════════ */
const manualPlay = (() => {
  const elInput    = document.getElementById('manualMinutes');
  const elBtn      = document.getElementById('btnManualLog');
  const elFeedback = document.getElementById('manualFeedback');

  function showFeedback(msg, type = 'ok') {
    elFeedback.textContent = msg;
    elFeedback.className   = `manual-feedback feedback-${type}`;
    setTimeout(() => { elFeedback.textContent = ''; elFeedback.className = 'manual-feedback'; }, 4000);
  }

  function logPlay() {
    const raw = elInput.value.trim();
    const mins = parseFloat(raw);

    // ── VALIDATION: Only accept positive integers ──
    if (!raw || isNaN(mins) || mins <= 0 || !Number.isFinite(mins)) {
      showFeedback('⚠ Please enter a valid positive number of minutes.', 'err');
      return;
    }
    if (mins > 1440) {
      showFeedback('⚠ More than 24 hours? Come on...', 'err');
      return;
    }

    const roundedMins = Math.floor(mins);
    const xpToDeduct  = roundedMins; // 1 min = -1 XP

    // Deduct XP
    xpSystem.add(-xpToDeduct);

    // Add to today's play time
    dailyData.addTime('play', roundedMins);

    showFeedback(`✓ Logged ${roundedMins} min offline play → −${xpToDeduct} XP`, 'ok');
    elInput.value = '';
  }

  elBtn.addEventListener('click', logPlay);
  elInput.addEventListener('keydown', e => { if (e.key === 'Enter') logPlay(); });

  return {};
})();


/* ════════════════════════════════════════
   MODULE: noGooning
   Daily +20 XP bonus checkbox
════════════════════════════════════════ */
const noGooning = (() => {
  const elCheck  = document.getElementById('noGooningCheck');
  const elLabel  = document.getElementById('gooningLabel');
  const elDone   = document.getElementById('gooningDone');

  function todayKey() {
    const d = new Date();
    return `ng_${d.getFullYear()}_${d.getMonth()}_${d.getDate()}`;
  }

  function load() {
    const done = storage.get(todayKey(), false);
    if (done) markDone(false);
  }

  function markDone(addXP = true) {
    elCheck.checked  = true;
    elCheck.disabled = true;
    elLabel.style.display = 'none';
    elDone.style.display  = 'block';
    if (addXP) {
      storage.set(todayKey(), true);
      xpSystem.addSilent(20);
      xpSystem['add'] && xpSystem.add(20); // triggers animation
      audio.bigGain();
      triggerConfetti(true);
    }
  }

  elCheck.addEventListener('change', () => {
    if (elCheck.checked) {
      const done = storage.get(todayKey(), false);
      if (!done) markDone(true);
    }
  });

  return { load };
})();


/* ════════════════════════════════════════
   MODULE: streakMgr
   Daily activity streak
════════════════════════════════════════ */
const streakMgr = (() => {
  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  }

  function load() {
    const data = storage.get('streak', { count: 0, lastDay: null });
    const today = todayStr();
    const yesterday = (() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    })();

    if (data.lastDay === today) {
      render(data.count);
      return;
    }
    if (data.lastDay === yesterday) {
      // Still active
      render(data.count);
      return;
    }
    // Streak broken or first day
    if (!data.lastDay) {
      render(0);
      return;
    }
    // Reset streak
    storage.set('streak', { count: 0, lastDay: null });
    render(0);
  }

  function markActive() {
    const today = todayStr();
    const data  = storage.get('streak', { count: 0, lastDay: null });
    if (data.lastDay === today) return;

    const yesterday = (() => {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    })();

    const newCount = (data.lastDay === yesterday) ? data.count + 1 : 1;
    storage.set('streak', { count: newCount, lastDay: today });
    render(newCount);
  }

  function render(count) {
    document.getElementById('streakCount').textContent = count;
  }

  return { load, markActive };
})();


/* ════════════════════════════════════════
   MODULE: chartMgr
   Chart.js weekly bar chart
════════════════════════════════════════ */
const chartMgr = (() => {
  let chart = null;

  function init() {
    const ctx = document.getElementById('activityChart').getContext('2d');
    const data = dailyData.getLast7Days();

    chart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.map(d => d.label),
        datasets: [
          {
            label: 'Study (min)',
            data:  data.map(d => d.study),
            backgroundColor: 'rgba(0, 212, 170, 0.3)',
            borderColor:     'rgba(0, 212, 170, 0.9)',
            borderWidth: 2,
            borderRadius: 4,
            borderSkipped: false,
          },
          {
            label: 'Play (min)',
            data:  data.map(d => d.play),
            backgroundColor: 'rgba(255, 77, 109, 0.25)',
            borderColor:     'rgba(255, 77, 109, 0.8)',
            borderWidth: 2,
            borderRadius: 4,
            borderSkipped: false,
          }
        ]
      },
      options: {
        responsive:          true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0d1117',
            borderColor:     '#1e2d3d',
            borderWidth:     1,
            titleColor:      '#e8eaf0',
            bodyColor:       '#8a9ab0',
            padding:         10,
            callbacks: {
              label: ctx => ` ${ctx.dataset.label}: ${ctx.parsed.y} min`
            }
          }
        },
        scales: {
          x: {
            grid: { color: '#1e2d3d' },
            ticks: { color: '#5a6a7a', font: { family: 'Space Mono', size: 11 } }
          },
          y: {
            grid: { color: '#1e2d3d' },
            ticks: {
              color: '#5a6a7a',
              font: { family: 'Space Mono', size: 11 },
              callback: v => `${v}m`
            },
            beginAtZero: true
          }
        }
      }
    });
  }

  function refresh() {
    if (!chart) return;
    const data = dailyData.getLast7Days();
    chart.data.labels           = data.map(d => d.label);
    chart.data.datasets[0].data = data.map(d => d.study);
    chart.data.datasets[1].data = data.map(d => d.play);
    chart.update();
  }

  return { init, refresh };
})();


/* ════════════════════════════════════════
   Confetti helper
════════════════════════════════════════ */
function triggerConfetti(big = false) {
  if (typeof confetti === 'undefined') return;
  if (big) {
    confetti({ particleCount: 120, spread: 80, origin: { y: 0.55 }, colors: ['#ffd700', '#00d4aa', '#fff'] });
  } else {
    confetti({ particleCount: 40, spread: 60, origin: { y: 0.4 }, colors: ['#ffd700', '#00d4aa'], scalar: 0.8 });
  }
}


/* ════════════════════════════════════════
   INIT — Bootstrap everything
════════════════════════════════════════ */
document.addEventListener('DOMContentLoaded', () => {
  // Load persistent state
  xpSystem.load();
  timer.load();
  dailyData.updateSummary();
  noGooning.load();
  streakMgr.load();

  // Mark streak active if user opens app
  streakMgr.markActive();

  // Initialize chart
  chartMgr.init();

  // Mode switch from header buttons (also handled in timer module,
  // but we also need the card class to update immediately on click)
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });

  console.log('%cXP GRIND loaded 🚀', 'color:#ffd700;font-family:monospace;font-size:1.2em;font-weight:bold;');
  console.log('%cStudy hard. Stack XP. No gooning.', 'color:#00d4aa;font-family:monospace;');
});
