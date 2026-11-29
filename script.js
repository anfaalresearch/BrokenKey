const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
const VaultAPI = (typeof window !== 'undefined' && window.KeyRushVault)
  ? window.KeyRushVault
  : (typeof require === 'function' && typeof module !== 'undefined' ? require('./vault-consistency.js') : null);
const vaultDB = VaultAPI ? VaultAPI.createVaultDB() : null;
// KeyRush — Modern Typing Speed Test & Performance Analytics.
const passages = [
  "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. How vexingly quick daft zebras jump!",
  "Programming is the art of telling another human what one wants the computer to do.\n\nGood code reads like a good story, and every bug you fix makes the next chapter easier to write.",
  "In the middle of difficulty lies opportunity. Stay curious, keep building, and never stop learning new things every single day.\n\nSmall experiments can reveal surprising answers. Take your time, observe the result, and try again.",
  "Technology is best when it brings people together.\n\nSimple things should be simple, complex things should be possible, and every mistake is just a lesson wearing a disguise."
];

const $ = (id) => (isBrowser ? document.getElementById(id) : null);
const passageEl = $('passage'),
  inputEl = $('typing-input'),
  timeEl = $('time'),
  timeStatLabelEl = $('time-stat-label'),
  wpmEl = $('wpm'),
  accuracyEl = $('accuracy'),
  mistakesEl = $('mistakes'),
  consistencyEl = $('consistency'),
  bestEl = $('best'),
  resultEl = $('result'),
  startBtn = $('start-btn'),
  stopBtn = $('stop-btn'),
  resetBtn = $('reset-btn'),
  nextBtn = $('next-btn'),
  replayBtn = $('replay-btn'),
  shareChallengeBtn = $('share-challenge-btn'),
  challengeBannerEl = $('challenge-banner'),
  challengeTargetTextEl = $('challenge-target-text'),
  challengeSplitEl = $('challenge-split'),
  exitChallengeBtn = $('exit-challenge-btn'),
  statusEl = $('status-label'),
  themeBtn = $('theme-btn'),
  ghostBtn = $('ghost-btn'),
  chartCanvas = $('wpm-chart'),
  keyboardEl = $('keyboard-layout');

const timeBtns = isBrowser ? document.querySelectorAll('.time-btn') : [];
let currentPassage = '',
  charIndex = 0,
  charStates = [],
  mistakes = 0,
  totalTyped = 0,
  correctTyped = 0,
  isTyping = false,
  timer = null,
  timeLeft = 30,
  timeLimit = 30,
  startTime = null;
let isLearningSession = false;
let learningSessionCompleteHandler = null;
let testState = 'READY';   // 'READY' | 'RUNNING' | 'COMPLETED'
let finishTimeout = null;

let lastResultSummary = '';

let bestWPM = (typeof localStorage !== 'undefined' && Number(localStorage.getItem('keyrush-best-wpm'))) || 0;
if (bestEl) bestEl.textContent = bestWPM;

// Live WPM Graph
let wpmHistory = [];
const chartCtx = chartCanvas && chartCanvas.getContext ? chartCanvas.getContext('2d') : null;

// Per-Key Keyboard Heatmap and Mistake Tracking
let keyMistakes = {};
let keySubstitutions = {};
let lastTrackedKeydownPos = -1;
let lastProcessedLength = 0;

// Vault, Consistency & Peer Challenge State (Issue #51)
let keystrokeTimestamps = [];
let challengeKeyframes = [];
let lastKeyframeElapsed = -250;
let activeChallenge = null;
let challengeGhostIndex = -1;
let challengeGhostTimer = null;
let lastCompletedChallengePayload = null;

function resolvePhysicalKey(code, key = '') {
  if (code) {
    if (code === 'Space') return 'SPACE';
    if (code === 'Enter') return 'ENTER';
    if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
    if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
    if (code === 'BracketLeft') return '[';
    if (code === 'BracketRight') return ']';
    if (code === 'Quote') return "'";
    if (code === 'Backquote') return '`';
    if (code === 'Backslash') return '\\';
    if (code === 'Slash') return '/';
    if (code === 'Semicolon') return ';';
    if (code === 'Comma') return ',';
    if (code === 'Period') return '.';
    if (code === 'Minus') return '-';
    if (code === 'Equal') return '=';
  }
  // Fallback for virtual / mobile keyboards without physical code
  if (key === ' ') return 'SPACE';
  if (key === '\n' || key === 'Enter') return 'ENTER';
  if (typeof key === 'string' && key.length === 1) return key.toUpperCase();
  return null;
}

function resolveExpectedKey(char) {
  if (!char) return null;
  if (char === ' ') return 'SPACE';
  if (char === '\n') return 'ENTER';
  return char.toUpperCase();
}

function recordSubstitution(expectedKey, pressedKey) {
  if (!expectedKey || !pressedKey || expectedKey === pressedKey) return;
  if (!keySubstitutions[expectedKey]) {
    keySubstitutions[expectedKey] = {};
  }
  keySubstitutions[expectedKey][pressedKey] = (keySubstitutions[expectedKey][pressedKey] || 0) + 1;
}

function getTopSubstitution(expectedKey) {
  const map = keySubstitutions[expectedKey];
  if (!map) return null;
  const entries = Object.entries(map);
  if (entries.length === 0) return null;
  entries.sort((a, b) => b[1] - a[1]);
  return { pressedKey: entries[0][0], count: entries[0][1] };
}

const KEYBOARD_ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M'],
  ['SPACE', 'ENTER']
];

function initKeyboard() {
  if (!keyboardEl) return;
  let html = '';
  KEYBOARD_ROWS.forEach((row) => {
    html += '<div class="kb-row">';
    row.forEach((key) => {
      const isSpace = key === 'SPACE';
      const isEnter = key === 'ENTER';
      let label = key;
      if (isSpace) label = 'Space';
      if (isEnter) label = 'Enter';
      const keyClass = isSpace ? 'kb-key kb-space' : (isEnter ? 'kb-key kb-enter' : 'kb-key');
      html += `<div class="${keyClass}" data-key="${key}"><span class="kb-char">${label}</span><span class="kb-err">0</span></div>`;
    });
    html += '</div>';
  });
  keyboardEl.innerHTML = html;
}

function getHeatmapIntensity(errCount) {
  if (!errCount || errCount <= 0) return 'intensity-0';
  if (errCount <= 2) return 'intensity-1';
  if (errCount <= 5) return 'intensity-2';
  if (errCount <= 9) return 'intensity-3';
  return 'intensity-4';
}

function updateHeatmap(reset = false) {
  if (!keyboardEl) return;
  const keyEls = keyboardEl.querySelectorAll('.kb-key');
  if (reset) {
    keyMistakes = {};
    keySubstitutions = {};
    lastTrackedKeydownPos = -1;
    lastProcessedLength = 0;
    keyEls.forEach((el) => {
      const isSpace = el.dataset.key === 'SPACE';
      const isEnter = el.dataset.key === 'ENTER';
      const baseClass = isSpace ? 'kb-key kb-space' : (isEnter ? 'kb-key kb-enter' : 'kb-key');
      el.className = baseClass + ' intensity-0';
      const errEl = el.querySelector('.kb-err');
      if (errEl) errEl.textContent = '0';
    });
    return;
  }

  keyEls.forEach((el) => {
    const rawKey = el.dataset.key;
    const count = keyMistakes[rawKey] || 0;
    const isSpace = rawKey === 'SPACE';
    const isEnter = rawKey === 'ENTER';
    const baseClass = isSpace ? 'kb-key kb-space ' : (isEnter ? 'kb-key kb-enter ' : 'kb-key ');
    const intensity = getHeatmapIntensity(count);
    el.className = baseClass + intensity;
    const errEl = el.querySelector('.kb-err');
    if (errEl) errEl.textContent = count;
  });
}

function initGraph() {
  drawGraph();
}

function drawGraph() {
  if (!chartCtx || !chartCanvas) return;
  const w = chartCanvas.width || 800;
  const h = chartCanvas.height || 200;
  const padLeft = 45;
  const padRight = 20;
  const padTop = 20;
  const padBottom = 30;
  const plotW = w - padLeft - padRight;
  const plotH = h - padTop - padBottom;

  chartCtx.clearRect(0, 0, w, h);

  // Background grid lines & WPM labels
  chartCtx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  chartCtx.lineWidth = 1;
  chartCtx.fillStyle = '#858d81';
  chartCtx.font = '10px ui-monospace, SFMono-Regular, monospace';
  chartCtx.textAlign = 'right';

  const maxWPM = 100;
  for (let wpm = 0; wpm <= maxWPM; wpm += 25) {
    const y = padTop + plotH - (wpm / maxWPM) * plotH;
    chartCtx.beginPath();
    chartCtx.moveTo(padLeft, y);
    chartCtx.lineTo(w - padRight, y);
    chartCtx.stroke();
    chartCtx.fillText(wpm, padLeft - 8, y + 3);
  }

  // Time axis markers
  chartCtx.textAlign = 'center';
  const graphLimit = timeLimit > 0 ? timeLimit : Math.max(15, Math.ceil((timeLeft || 1) / 5) * 5);
  const intervals = graphLimit <= 30 ? 5 : 10;
  for (let s = 0; s <= graphLimit; s += intervals) {
    const x = padLeft + (s / graphLimit) * plotW;
    chartCtx.fillText(s + 's', x, h - 10);
  }

  // Empty state rendering
  if (wpmHistory.length === 0) {
    chartCtx.fillStyle = '#858d81';
    chartCtx.font = '12px ui-monospace, SFMono-Regular, monospace';
    chartCtx.textAlign = 'center';
    chartCtx.fillText('Live WPM will be plotted as you type', padLeft + plotW / 2, padTop + plotH / 2);
    return;
  }

  // WPM curve
  chartCtx.beginPath();
  wpmHistory.forEach((pt, idx) => {
    const x = padLeft + (pt.time / graphLimit) * plotW;
    const clampedWPM = Math.min(Math.max(pt.wpm, 0), maxWPM);
    const y = padTop + plotH - (clampedWPM / maxWPM) * plotH;
    if (idx === 0) chartCtx.moveTo(x, y);
    else chartCtx.lineTo(x, y);
  });
  const choice = document.body.classList.contains('light-mode');
  if (choice) {
    chartCtx.strokeStyle = '#547600'; 
    
  } else {
   chartCtx.strokeStyle = '#d6ff35';  
  }
  chartCtx.lineWidth = 2.5;
  chartCtx.stroke();
  
  // Data point markers
  wpmHistory.forEach((pt) => {
    const x = padLeft + (pt.time / graphLimit) * plotW;
    const clampedWPM = Math.min(Math.max(pt.wpm, 0), maxWPM);
    const y = padTop + plotH - (clampedWPM / maxWPM) * plotH;
    chartCtx.beginPath();
    chartCtx.arc(x, y, 3.5, 0, Math.PI * 2);
    chartCtx.fillStyle = '#d6ff35';
    chartCtx.fill();
    chartCtx.strokeStyle = '#08090a';
    chartCtx.lineWidth = 1.5;
    chartCtx.stroke();
  });
}

function recordGraphSample() {
  const elapsedSec = timeLimit === 0
    ? (startTime ? Math.floor((Date.now() - startTime) / 1000) : timeLeft)
    : (timeLimit - timeLeft);
  if (elapsedSec <= 0 && wpmHistory.length === 0) {
    wpmHistory.push({ time: 0, wpm: 0 });
    drawGraph();
    return;
  }
  const elapsedMin = elapsedSec / 60;
  const currentWPM = elapsedMin > 0 ? Math.round((correctTyped / 5) / elapsedMin) : 0;
  wpmHistory.push({ time: elapsedSec, wpm: Math.max(0, currentWPM) });
  drawGraph();
}

let isCustomPassage = false;
let customPassageText = '';

function loadPassage() {
  if (activeChallenge && activeChallenge.resolvedPassage) {
    currentPassage = activeChallenge.resolvedPassage;
  } else if (isCustomPassage && customPassageText) {
    currentPassage = customPassageText;
  } else {
    currentPassage = passages[Math.floor(Math.random() * passages.length)];
  }
  charIndex = 0;
  charStates = new Array(currentPassage.length).fill('');
  challengeGhostIndex = activeChallenge ? 0 : -1;
  if (inputEl) {
    inputEl.value = '';
    inputEl.maxLength = currentPassage.length;
  }
  renderPassage();
}

function renderPassage() {
  let html = '';
  for (let i = 0; i < currentPassage.length; i++) {
    let cls = 'char';
    if (charStates[i] === 'correct') cls += ' correct';
    if (charStates[i] === 'wrong') cls += ' wrong';
    if (i === charIndex && isTyping) cls += ' current';
    if (activeChallenge && i === challengeGhostIndex) cls += ' challenge-ghost';
    html += `<span class="${cls}">${escapeHTML(currentPassage[i])}</span>`;
  }
  passageEl.innerHTML = html;
}

function escapeHTML(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

let isPasting = false;
let pasteResetTimeout = null;

function handlePaste() {
  isPasting = true;
  clearTimeout(pasteResetTimeout);
  pasteResetTimeout = setTimeout(() => {
    isPasting = false;
  }, 100);
}

function handleKeyDown(event) {
  // Allow default Backspace behavior so users can correct typos (coordinates with PR #36)
  if (event.key === 'Backspace') {
    return;
  }

  // Ignore modifier combinations (shortcuts like Ctrl+C, Cmd+V)
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  // Ignore non-printable keys (Shift, CapsLock, Tab, Arrow keys)
  if (event.key.length > 1 && event.key !== 'Enter') return;

  if (!isTyping || !currentPassage) return;
  if (!isLearningSession) {
    keystrokeTimestamps.push(Date.now());
  }
  const currentPos = (inputEl && typeof inputEl.selectionStart === 'number')
    ? inputEl.selectionStart
    : inputEl.value.length;
  if (currentPos >= currentPassage.length) return;

  const expectedChar = currentPassage[currentPos];
  const expectedKey = resolveExpectedKey(expectedChar);
  const pressedKey = resolvePhysicalKey(event.code, event.key);
  const typedChar = event.key === 'Enter' ? '\n' : event.key;

  if (typedChar !== expectedChar) {
    // Cumulative error count for this expected target key
    keyMistakes[expectedKey] = (keyMistakes[expectedKey] || 0) + 1;
    if (pressedKey) {
      recordSubstitution(expectedKey, pressedKey);
    }
    lastTrackedKeydownPos = currentPos;
    updateHeatmap();
  }
}

function handleInput(event) {
  const typed = inputEl.value;
  if (testState === 'READY' && !isTyping && typed.length > 0) startTest();
  const wasPasted = Boolean(
    isPasting ||
    (event && (event.inputType === 'insertFromPaste' || event.inputType === 'insertReplacementText')) ||
    (typed.length - lastProcessedLength > 1)
  );
  isPasting = false;
  clearTimeout(pasteResetTimeout);

  // Procedural mechanical sound feedback (Issue #42)
  if (typeof soundEngine !== 'undefined' && !wasPasted) {
    if (typed.length > lastProcessedLength) {
      const newlyTypedChar = typed[typed.length - 1];
      const targetPos = typed.length - 1;
      const isTypo = targetPos < currentPassage.length && newlyTypedChar !== currentPassage[targetPos];
      if (isTypo) {
        soundEngine.playError();
      } else {
        soundEngine.playKey(newlyTypedChar === ' ');
      }
    } else if (typed.length < lastProcessedLength) {
      soundEngine.playKey(false);
    }
  }

  totalTyped = 0;
  correctTyped = 0;
  mistakes = 0;
  charIndex = 0;
  charStates = new Array(currentPassage.length).fill('');

  while (charIndex < typed.length && charIndex < currentPassage.length) {
    totalTyped++;

    const typedChar = typed[charIndex];
    const targetChar = currentPassage[charIndex];

    if (typedChar === targetChar) {
      correctTyped++;
      charStates[charIndex] = 'correct';
    } else {
      mistakes++;
      charStates[charIndex] = 'wrong';

      // Fallback for virtual keyboards without keydown events
      // Pasted input is validated against the passage, but MUST NOT be recorded as physical keystrokes or substitutions
      if (!wasPasted && charIndex > lastTrackedKeydownPos && charIndex >= lastProcessedLength) {
        const targetKey = resolveExpectedKey(targetChar);
        const fallbackPressed = resolvePhysicalKey(null, typedChar);
        keyMistakes[targetKey] = (keyMistakes[targetKey] || 0) + 1;
        if (fallbackPressed) {
          recordSubstitution(targetKey, fallbackPressed);
        }
      }
    }

    charIndex++;
  }

  lastProcessedLength = typed.length;
  updateHeatmap();
  renderPassage();
  updateStats();

  if (isTyping && !isLearningSession && startTime) {
    const elapsedNow = Date.now() - startTime;
    if (!wasPasted && keystrokeTimestamps.length === 0) {
      keystrokeTimestamps.push(Date.now());
    }
    if (elapsedNow - lastKeyframeElapsed >= 200 || charIndex >= currentPassage.length) {
      challengeKeyframes.push([elapsedNow, charIndex]);
      lastKeyframeElapsed = elapsedNow;
    }
    if (typeof sessionReplayEvents !== 'undefined') {
      sessionReplayEvents.push({
        t: elapsedNow,
        val: typed,
        cursor: (inputEl && inputEl.selectionStart !== undefined) ? inputEl.selectionStart : typed.length,
        wpm: calculateWPM(),
        errors: mistakes
      });
    }
  }

  const isPassageComplete = charIndex === currentPassage.length && charStates[currentPassage.length - 1] === 'correct';
  if (isPassageComplete) finishTest();
}

if (inputEl) {
  inputEl.addEventListener('paste', handlePaste);
  inputEl.addEventListener('keydown', handleKeyDown);
  inputEl.addEventListener('input', handleInput);
  inputEl.addEventListener('focus', () => {
    if (typeof soundEngine !== 'undefined') soundEngine.ensureContext();
  });
  inputEl.addEventListener('pointerdown', () => {
    if (typeof soundEngine !== 'undefined') soundEngine.ensureContext();
  });
}

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('pointerdown', () => {
    if (typeof soundEngine !== 'undefined') soundEngine.ensureContext();
  }, { once: true });
}

function calculateWPM() {
  if (!startTime) return 0;
  const elapsedSec = (Date.now() - startTime) / 1000;
  if (elapsedSec < 1.0) return 0; // Warmup guard to prevent division-by-near-zero spike
  const elapsedMin = elapsedSec / 60;
  return Math.round(totalTyped / 5 / elapsedMin);
}

function calculateAccuracy() {
  if (totalTyped === 0) return 100;
  const rawAccuracy = Math.round(((totalTyped - mistakes) / totalTyped) * 100);
  return Math.max(0, Math.min(100, rawAccuracy));
}

function getCurrentConsistency() {
  if (!VaultAPI) {
    return { score: 100, meanIki: 0, stdDev: 0, cv: 0, sampleCount: 0, anomalous: false };
  }
  return VaultAPI.calculateConsistency(keystrokeTimestamps);
}

function stopChallengeGhostLoop() {
  if (challengeGhostTimer) {
    clearInterval(challengeGhostTimer);
    challengeGhostTimer = null;
  }
}

function updateChallengeGhost() {
  if (!activeChallenge || !VaultAPI || !isTyping || !startTime) return;
  const elapsedMs = Date.now() - startTime;
  const ghostState = VaultAPI.getGhostCursorAt(activeChallenge, elapsedMs);
  const maxIdx = Math.max(0, currentPassage.length - 1);
  const nextGhostIdx = Math.min(maxIdx, Math.max(0, ghostState.charPos));
  if (nextGhostIdx !== challengeGhostIndex) {
    challengeGhostIndex = nextGhostIdx;
    renderPassage();
  }

  if (challengeSplitEl) {
    const diffChars = charIndex - ghostState.charPos;
    const cps = Math.max(1, (activeChallenge.wpm * 5) / 60);
    const splitSec = diffChars / cps;
    if (Math.abs(splitSec) < 0.15) {
      challengeSplitEl.textContent = 'ON PACE';
      challengeSplitEl.className = 'challenge-split pace-even';
    } else if (splitSec > 0) {
      challengeSplitEl.textContent = `+${splitSec.toFixed(1)}s AHEAD`;
      challengeSplitEl.className = 'challenge-split pace-ahead';
    } else {
      challengeSplitEl.textContent = `${splitSec.toFixed(1)}s BEHIND`;
      challengeSplitEl.className = 'challenge-split pace-behind';
    }
  }
}

function startChallengeGhostLoop() {
  stopChallengeGhostLoop();
  if (!activeChallenge) return;
  challengeGhostIndex = 0;
  renderPassage();
  challengeGhostTimer = setInterval(updateChallengeGhost, 100);
}

function updateStats() {
  if (wpmEl) wpmEl.textContent = calculateWPM();
  if (accuracyEl) accuracyEl.textContent = `${calculateAccuracy()}%`;
  if (mistakesEl) mistakesEl.textContent = mistakes;
  if (consistencyEl) consistencyEl.textContent = `${getCurrentConsistency().score}%`;
  if (timeEl) {
    if (isLearningSession) timeEl.textContent = 'UNTIMED';
    else timeEl.innerHTML = `${timeLeft}<span class="unit">s</span>`;
  }
  const timeLabel = $('time-stat-label');
  if (timeLabel) {
    timeLabel.textContent = isLearningSession ? 'Learning session' : (timeLimit === 0 ? 'Time elapsed' : 'Time left');
  }
}

function startTest() {
  if (testState !== 'READY') return;   // guarantees one start per test
  testState = 'RUNNING';
  inputEl.disabled = false;
  startBtn.disabled = true;
  startTimer();
}

function startTimer() {
  clearInterval(timer);
  stopChallengeGhostLoop();
  isTyping = true;
  startTime = Date.now();
  keystrokeTimestamps = [];
  challengeKeyframes = [[0, 0]];
  lastKeyframeElapsed = 0;
  lastCompletedChallengePayload = null;
  timeLeft = timeLimit === 0 ? 0 : timeLimit;
  sessionReplayEvents = isLearningSession ? [] : [{ t: 0, val: '', cursor: 0, wpm: 0, errors: 0 }];
  if (replayBtn) replayBtn.classList.add('hidden');
  if (shareChallengeBtn) shareChallengeBtn.classList.add('hidden');
  if (stopBtn) stopBtn.classList.add('hidden');
  if (!isLearningSession && stopBtn) stopBtn.classList.remove('hidden');
  statusEl.textContent = isLearningSession ? 'LEARNING IN PROGRESS' : (timeLimit === 0 ? 'FREE RUN (UNTIMED)' : 'TEST IN PROGRESS');
  wpmHistory = [{ time: 0, wpm: 0 }];
  drawGraph();
  if (!isLearningSession && activeChallenge) {
    startChallengeGhostLoop();
  }

  // Learn Mode reuses the input engine but intentionally has no countdown or replay capture.
  if (isLearningSession) {
    if (timeEl) timeEl.textContent = 'UNTIMED';
    if (timeStatLabelEl) timeStatLabelEl.textContent = 'Learning session';
    return;
  }

  timer = setInterval(() => {
    if (timeLimit === 0) {
      timeLeft++;
      timeEl.innerHTML = `${timeLeft}<span class="unit">s</span>`;
      wpmEl.textContent = calculateWPM();
      recordGraphSample();
    } else {
      timeLeft--;
      if (timeLeft <= 0) {
        timeLeft = 0;
        clearInterval(timer);
        finishTimeout = setTimeout(finishTest, 120);
      }
      timeEl.innerHTML = `${timeLeft}<span class="unit">s</span>`;
      wpmEl.textContent = calculateWPM();
      recordGraphSample();
    }
  }, 1000);
}


function finishTest() {
  if (testState === 'COMPLETED' || !isTyping) return;
  testState = 'COMPLETED';
  if (timer) clearInterval(timer);
  stopChallengeGhostLoop();
  clearTimeout(finishTimeout);
  finishTimeout = null;

  timer = null;
  isTyping = false;
  if (inputEl) inputEl.disabled = true;
  if (startBtn) startBtn.disabled = false;
  if (stopBtn) stopBtn.classList.add('hidden');
  if (replayBtn) replayBtn.classList.add('hidden');
  if (shareChallengeBtn) shareChallengeBtn.classList.add('hidden');
  if (typeof closeReplayModal === 'function') closeReplayModal();

  statusEl.textContent = isLearningSession ? 'LEARNING PASSAGE COMPLETE' : 'TEST COMPLETE';

  renderPassage();
  updateHeatmap();
  updateStats();

  const finalWPM = calculateWPM();
  const finalAccuracy = calculateAccuracy();

  if (isLearningSession) {
    if (resultEl) {
      resultEl.classList.remove('hidden');
      resultEl.textContent = `Learning passage complete · ${finalWPM} WPM · ${finalAccuracy}% accuracy`;
    }

    const completionHandler = learningSessionCompleteHandler;
    learningSessionCompleteHandler = null;
    keyMistakes = {};
    keySubstitutions = {};
    lastTrackedKeydownPos = -1;
    lastProcessedLength = 0;
    updateHeatmap(true);
    if (bestEl) bestEl.textContent = bestWPM;

    if (typeof completionHandler === 'function') {
      completionHandler({
        wpm: finalWPM,
        accuracy: finalAccuracy,
        mistakes,
        totalTyped,
        correctTyped,
        elapsedSeconds: startTime ? Math.max(0, (Date.now() - startTime) / 1000) : 0
      });
    }
    return;
  }

  if (finalWPM > bestWPM) {
    bestWPM = finalWPM;

    localStorage.setItem('keyrush-best-wpm', bestWPM);
    localStorage.setItem('keyrush-best-accuracy', finalAccuracy);
  }

  const worstKeys = Object.entries(keyMistakes)
    .filter(([k, cnt]) => cnt > 0 && k !== 'SPACE')
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  let breakdownStr = '';
  if (worstKeys.length > 0) {
    const details = worstKeys.map(([k, cnt]) => {
      const topSub = getTopSubstitution(k);
      return topSub ? `${k} (${cnt}x, confused with ${topSub.pressedKey})` : `${k} (${cnt}x)`;
    });
    breakdownStr = ` · Weak keys: ${details.join(', ')}`;
  }

  lastResultSummary = '';
  const elapsedMs = startTime ? Math.max(100, Date.now() - startTime) : Math.max(100, timeLimit * 1000);
  const elapsedSecStr = startTime ? (elapsedMs / 1000).toFixed(1) : timeLeft;
  const consistencyResult = getCurrentConsistency();
  const consistencyTag = ` · ${consistencyResult.score}% consistency`;
  const errorLabel = mistakes === 1 ? 'error' : 'errors';
  const cleanTag = mistakes === 0 ? ' (Clean run)' : '';
  let challengeOutcomeTag = '';
  if (activeChallenge) {
    const beatWpm = finalWPM >= activeChallenge.wpm;
    challengeOutcomeTag = beatWpm
      ? ` · BEAT CHALLENGE (${activeChallenge.wpm} WPM)`
      : ` · TARGET: ${activeChallenge.wpm} WPM`;
    if (challengeSplitEl) {
      challengeSplitEl.textContent = beatWpm ? 'CHALLENGE BEATEN' : 'CHALLENGE MISSED';
      challengeSplitEl.className = beatWpm ? 'challenge-split pace-ahead' : 'challenge-split pace-behind';
    }
  }

  if (timeLimit === 0) {
    lastResultSummary =
      `Completed in ${elapsedSecStr}s · ${finalWPM} WPM · ${mistakes} ${errorLabel}${cleanTag}${consistencyTag}${breakdownStr}${challengeOutcomeTag}`;
  } else {
    lastResultSummary =
      `Test complete · ${finalWPM} WPM · ${mistakes} ${errorLabel}${cleanTag}${consistencyTag}${breakdownStr}${challengeOutcomeTag}`;
  }

  if (resultEl) {
    resultEl.classList.remove('hidden');
    resultEl.textContent = lastResultSummary;
  }

  if (VaultAPI) {
    const passageHash = VaultAPI.hashPassage(currentPassage);
    if (vaultDB) {
      vaultDB.saveSession({
        timestamp: Date.now(),
        wpm: finalWPM,
        accuracy: finalAccuracy,
        consistency: consistencyResult.score,
        mistakes,
        totalTyped,
        correctTyped,
        durationSec: Number((elapsedMs / 1000).toFixed(2)),
        mode: activeChallenge ? 'challenge' : (timeLimit === 0 ? 'free-run' : `timed-${timeLimit}s`),
        passageHash
      }).catch(() => {});
    }

    const builtInIndex = passages.indexOf(currentPassage);
    const finalFrames = challengeKeyframes.slice();
    if (finalFrames.length === 0 || finalFrames[finalFrames.length - 1][0] < elapsedMs) {
      finalFrames.push([elapsedMs, charIndex]);
    }
    lastCompletedChallengePayload = {
      passageIndex: builtInIndex >= 0 ? builtInIndex : null,
      passageText: builtInIndex >= 0 ? null : currentPassage,
      passageHash,
      durationMs: elapsedMs,
      wpm: finalWPM,
      accuracy: finalAccuracy,
      consistency: consistencyResult.score,
      keyframes: finalFrames
    };
    if (shareChallengeBtn) {
      shareChallengeBtn.textContent = '⚡ Share Challenge';
      shareChallengeBtn.classList.remove('hidden');
    }
  }

  if (startTime) {
    sessionReplayEvents.push({
      t: Date.now() - startTime,
      val: inputEl ? inputEl.value : '',
      cursor: inputEl ? inputEl.value.length : 0,
      wpm: finalWPM,
      errors: mistakes
    });
  }
  if (bestEl) bestEl.textContent = bestWPM;
  if (replayBtn && sessionReplayEvents.length > 1) {
    replayBtn.classList.remove('hidden');
  }
}


function resetTest(options = {}) {
  if (!options || options.preserveLearningSession !== true) {
    isLearningSession = false;
    learningSessionCompleteHandler = null;
  }
  clearInterval(timer);
  stopChallengeGhostLoop();
  clearTimeout(finishTimeout);
finishTimeout = null;
testState = 'READY';
  timer = null;
  isTyping = false;
  isPasting = false;
  clearTimeout(pasteResetTimeout);
  startTime = null;
  lastResultSummary = '';
  keystrokeTimestamps = [];
  challengeKeyframes = [];
  lastKeyframeElapsed = -250;
  lastCompletedChallengePayload = null;
  challengeGhostIndex = activeChallenge ? 0 : -1;
  charIndex = 0;
  mistakes = 0;
  totalTyped = 0;
  correctTyped = 0;
  timeLeft = timeLimit === 0 ? 0 : timeLimit;
  if (inputEl) {
    inputEl.value = '';
    inputEl.disabled = false;
  }
  charStates = new Array(currentPassage.length).fill('');
  if (resultEl) resultEl.classList.add('hidden');
  if (statusEl) statusEl.textContent = 'READY WHEN YOU ARE';
  wpmHistory = [];
  drawGraph();
  updateHeatmap(true);
  renderPassage();
  updateStats();
  if (startBtn) startBtn.disabled = false;
  if (stopBtn) stopBtn.classList.add('hidden');
  if (replayBtn) replayBtn.classList.add('hidden');
  if (shareChallengeBtn) shareChallengeBtn.classList.add('hidden');
  if (typeof closeReplayModal === 'function') closeReplayModal();
}

function startLearningSession(passage, onComplete) {
  if (!inputEl || !passageEl || typeof passage !== 'string' || passage.trim().length === 0) return false;

  isLearningSession = true;
  learningSessionCompleteHandler = typeof onComplete === 'function' ? onComplete : null;
  keyMistakes = {};
  keySubstitutions = {};
  lastTrackedKeydownPos = -1;
  lastProcessedLength = 0;
  isCustomPassage = false;
  customPassageText = '';
  currentPassage = passage;

  resetTest({ preserveLearningSession: true });
  testState = 'RUNNING';
  inputEl.maxLength = passage.length;
  inputEl.disabled = false;
  if (startBtn) startBtn.disabled = true;
  startTimer();
  inputEl.focus();
  return true;
}

function cancelLearningSession() {
  if (!isLearningSession) return false;
  resetTest();
  if (timeEl) timeEl.innerHTML = `${timeLeft}<span class="unit">s</span>`;
  return true;
}

function getLearningMetrics() {
  return {
    wpm: calculateWPM(),
    accuracy: calculateAccuracy(),
    mistakes,
    totalTyped,
    correctTyped,
    elapsedSeconds: startTime ? Math.max(0, (Date.now() - startTime) / 1000) : 0
  };
}

if (startBtn) {
  startBtn.addEventListener('click', () => {
    if (testState === 'COMPLETED') resetTest();
    if (testState !== 'READY') return;
    startTest();
    if (inputEl) inputEl.focus();
  });
}

if (stopBtn) {
  stopBtn.addEventListener('click', () => {
    if (!isTyping) return;
    if (totalTyped === 0) {
      resetTest();
      return;
    }
    finishTest();
  });
}

if (resetBtn) resetBtn.addEventListener('click', resetTest);
if (nextBtn) {
  nextBtn.addEventListener('click', () => {
    resetTest();
    loadPassage();
  });
}

if (timeBtns && timeBtns.forEach) {
  timeBtns.forEach((btn) =>
    btn.addEventListener('click', () => {
      timeBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      timeLimit = Number(btn.dataset.time);
      resetTest();
    })
  );
}

if (themeBtn) {
  themeBtn.addEventListener('click', () => {
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('light-mode');
      themeBtn.innerHTML = document.body.classList.contains('light-mode')
        ? '☾ <span>Dark mode</span>'
        : '☼ <span>Light mode</span>';
    }
  });
}

if (ghostBtn) {
  ghostBtn.addEventListener('click', () => {
    if (typeof window !== 'undefined' && window.location) {
      window.location.href = 'ghost.html';
    }
  });
}

if (isBrowser) {
  initKeyboard();
  initGraph();
  loadPassage();
  updateStats();
}

// Decorative WASD interaction: hover and press feedback, separate from typing-test state.
const wasdTip = $('wasd-tip');
if (isBrowser && typeof document !== 'undefined' && document.querySelectorAll) {
  document.querySelectorAll('.wasd-key').forEach((key) => {
    key.addEventListener('mouseenter', () => { if (wasdTip) wasdTip.textContent = key.dataset.tip; });
    key.addEventListener('mouseleave', () => {
      if (wasdTip && !key.classList.contains('key-active')) wasdTip.textContent = 'HOVER / PRESS A KEY';
    });
    key.addEventListener('focus', () => { if (wasdTip) wasdTip.textContent = key.dataset.tip; });
    key.addEventListener('blur', () => {
      if (wasdTip && !key.classList.contains('key-active')) wasdTip.textContent = 'HOVER / PRESS A KEY';
    });
    key.addEventListener('click', () => {
      document.querySelectorAll('.wasd-key').forEach((other) => other.classList.remove('key-active'));
      key.classList.add('key-active');
      if (wasdTip) wasdTip.textContent = key.dataset.tip + ' ✓';
    });
  });
}


// Header-strip feature buttons jump to the new analytics cards.
[['wpm-graph-btn', 'wpm-card'], ['heatmap-btn', 'heatmap-card']].forEach(([btnId, cardId]) => {
  const btn = $(btnId), card = $(cardId);
  if (btn && card) btn.addEventListener('click', () => card.scrollIntoView({ behavior: 'smooth', block: 'center' }));
});

// =============================================================
// KEYRUSH SESSION REPLAY & TIMELINE SCRUBBER ENGINE (ISSUE #38)
// =============================================================

let sessionReplayEvents = [];
let replayPassageText = '';
let replayDuration = 0;
let replayCurrentTime = 0;
let replayIsPlaying = false;
let replaySpeed = 1;
let replayAnimFrame = null;
let replayLastFrameTime = null;

const replayModal = $('replay-modal');
const closeReplayBtn = $('close-replay-btn');
const replayPassageEl = $('replay-passage');
const replayScrubber = $('replay-scrubber');
const replayPlayBtn = $('replay-play-btn');
const replayRestartBtn = $('replay-restart-btn');
const replayTimeEl = $('replay-time');
const replayWpmEl = $('replay-wpm');
const replayErrorsEl = $('replay-errors');
const replayStatusEl = $('replay-status');
const scrubberTimestampEl = $('scrubber-timestamp');
const speedBtns = isBrowser ? document.querySelectorAll('.speed-btn') : [];

function initReplaySession() {
  if (!sessionReplayEvents.length || !replayModal) return;

  replayPassageText = currentPassage;
  const lastEvent = sessionReplayEvents[sessionReplayEvents.length - 1];
  replayDuration = Math.max(1000, lastEvent ? lastEvent.t : 1000);
  replayCurrentTime = 0;
  replayIsPlaying = false;
  replaySpeed = 1;

  if (replayScrubber) {
    replayScrubber.min = '0';
    replayScrubber.max = String(replayDuration);
    replayScrubber.value = '0';
  }

  speedBtns.forEach((b) => {
    b.classList.toggle('active', b.dataset.speed === '1');
  });

  if (replayPlayBtn) replayPlayBtn.textContent = '▶ Play';
  if (replayStatusEl) replayStatusEl.textContent = 'READY';

  renderReplayAt(0);

  replayModal.classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeReplayModal() {
  if (!replayModal || replayModal.classList.contains('hidden')) return;
  pauseReplay();
  replayModal.classList.add('hidden');
  document.body.style.overflow = '';
}

function getReplayEventAt(timeMs) {
  if (!sessionReplayEvents.length) return null;
  if (timeMs <= 0) return sessionReplayEvents[0];

  let low = 0, high = sessionReplayEvents.length - 1, best = 0;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (sessionReplayEvents[mid].t <= timeMs) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return sessionReplayEvents[best];
}

function renderReplayAt(timeMs) {
  if (!replayPassageEl) return;
  const clampedTime = Math.max(0, Math.min(timeMs, replayDuration));
  const ev = getReplayEventAt(clampedTime);

  const typedStr = ev ? ev.val : '';
  const cursorIdx = ev ? ev.cursor : 0;

  // Render passage character by character with retro caret
  let html = '';
  for (let i = 0; i < replayPassageText.length; i++) {
    let cls = 'char';
    if (i < typedStr.length) {
      if (typedStr[i] === replayPassageText[i]) {
        cls += ' correct';
      } else {
        cls += ' wrong';
      }
    }
    if (i === cursorIdx) {
      cls += ' current replay-cursor';
    }
    html += `<span class="${cls}">${escapeHTML(replayPassageText[i])}</span>`;
  }
  replayPassageEl.innerHTML = html;

  // Update HUD metrics
  if (replayTimeEl) replayTimeEl.textContent = `${(clampedTime / 1000).toFixed(1)}s`;
  if (replayWpmEl) replayWpmEl.innerHTML = `${ev ? ev.wpm : 0} <small class="unit">WPM</small>`;
  if (replayErrorsEl) replayErrorsEl.textContent = ev ? ev.errors : 0;
  if (scrubberTimestampEl) {
    scrubberTimestampEl.textContent = `${(clampedTime / 1000).toFixed(1)}s / ${(replayDuration / 1000).toFixed(1)}s`;
  }
  if (replayScrubber && document.activeElement !== replayScrubber) {
    replayScrubber.value = String(clampedTime);
  }
}

function replayLoop(now) {
  if (!replayIsPlaying) return;
  if (!replayLastFrameTime) replayLastFrameTime = now;
  const delta = (now - replayLastFrameTime) * replaySpeed;
  replayLastFrameTime = now;

  replayCurrentTime += delta;
  if (replayCurrentTime >= replayDuration) {
    replayCurrentTime = replayDuration;
    renderReplayAt(replayCurrentTime);
    pauseReplay();
    if (replayPlayBtn) replayPlayBtn.textContent = '↻ Replay';
    if (replayStatusEl) replayStatusEl.textContent = 'COMPLETE';
    return;
  }

  renderReplayAt(replayCurrentTime);
  replayAnimFrame = requestAnimationFrame(replayLoop);
}

function playReplay() {
  if (replayCurrentTime >= replayDuration) {
    replayCurrentTime = 0;
  }
  replayIsPlaying = true;
  replayLastFrameTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (replayPlayBtn) replayPlayBtn.textContent = '❚❚ Pause';
  if (replayStatusEl) replayStatusEl.textContent = 'PLAYING';
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(replayAnimFrame);
  if (typeof requestAnimationFrame === 'function') replayAnimFrame = requestAnimationFrame(replayLoop);
}

function pauseReplay() {
  replayIsPlaying = false;
  replayLastFrameTime = null;
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(replayAnimFrame);
  if (replayPlayBtn && replayCurrentTime < replayDuration) {
    replayPlayBtn.textContent = '▶ Play';
  }
  if (replayStatusEl && replayCurrentTime < replayDuration) {
    replayStatusEl.textContent = 'PAUSED';
  }
}

function toggleReplayPlayback() {
  if (replayIsPlaying) pauseReplay();
  else playReplay();
}

// Replay UI Event Listeners
if (replayBtn) {
  replayBtn.addEventListener('click', initReplaySession);
}

if (closeReplayBtn) {
  closeReplayBtn.addEventListener('click', closeReplayModal);
}

if (replayModal) {
  replayModal.addEventListener('click', (e) => {
    if (e.target === replayModal) closeReplayModal();
  });
}

if (replayPlayBtn) {
  replayPlayBtn.addEventListener('click', toggleReplayPlayback);
}

if (replayRestartBtn) {
  replayRestartBtn.addEventListener('click', () => {
    pauseReplay();
    replayCurrentTime = 0;
    renderReplayAt(0);
    playReplay();
  });
}

if (replayScrubber) {
  replayScrubber.addEventListener('input', () => {
    replayCurrentTime = Number(replayScrubber.value);
    renderReplayAt(replayCurrentTime);
  });
}

speedBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    speedBtns.forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    replaySpeed = Number(btn.dataset.speed) || 1;
  });
});

// Keyboard Accessibility inside Replay Modal
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('keydown', (e) => {
    if (!replayModal || replayModal.classList.contains('hidden')) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      closeReplayModal();
    } else if (e.key === ' ' || e.code === 'Space') {
      // Prevent scrolling while inside replay modal
      e.preventDefault();
      toggleReplayPlayback();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      replayCurrentTime = Math.max(0, replayCurrentTime - 1000);
      renderReplayAt(replayCurrentTime);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      replayCurrentTime = Math.min(replayDuration, replayCurrentTime + 1000);
      renderReplayAt(replayCurrentTime);
    }
  });
}


// ==========================================================================
// ISSUE #42: PROCEDURAL MECHANICAL AUDIO SYNTHESIZER (WEB AUDIO API)
// ==========================================================================

class SoundEngine {
  constructor() {
    this.ctx = null;
    const storage = typeof localStorage !== 'undefined' ? localStorage : null;
    this.enabled = storage ? storage.getItem('keyrush_sound_enabled') !== 'false' : true;
    this.profile = storage ? (storage.getItem('keyrush_sound_profile') || 'blue') : 'blue';
    
    // Volume persistence fix: 0 is a valid volume and must not fall back to 0.6
    const savedVol = storage ? storage.getItem('keyrush_sound_volume') : null;
    this.volume = (savedVol !== null && !isNaN(Number(savedVol))) ? Math.max(0, Math.min(1, Number(savedVol))) : 0.6;
    
    this.typoBuzzer = storage ? storage.getItem('keyrush_sound_typo') !== 'false' : true;
    this.lastSoundTime = 0;
    this.lastErrorSoundTime = 0;
  }

  ensureContext() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
  }

  setProfile(profile) {
    this.profile = profile;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('keyrush_sound_profile', profile);
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol)));
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('keyrush_sound_volume', String(this.volume));
    }
  }

  setEnabled(val) {
    this.enabled = Boolean(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('keyrush_sound_enabled', String(this.enabled));
    }
  }

  setTypoBuzzer(val) {
    this.typoBuzzer = Boolean(val);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('keyrush_sound_typo', String(this.typoBuzzer));
    }
  }

  playKey(isSpace = false) {
    if (!this.enabled || this.volume <= 0) return;
    const now = Date.now();
    if (this.lastSoundTime && now - this.lastSoundTime < 28) return; // Audio throttle cooldown for key-repeat
    this.lastSoundTime = now;
    this.ensureContext();
    if (!this.ctx) return;

    if (this.profile === 'blue') {
      this.synthesizeSatisfyingMechanicalClick(isSpace);
    } else {
      this.synthesizeCherryBrown(isSpace);
    }
  }

  playError() {
    if (!this.enabled || !this.typoBuzzer || this.volume <= 0) return;
    const now = Date.now();
    if (this.lastErrorSoundTime && now - this.lastErrorSoundTime < 45) return; // Audio throttle cooldown for rapid error repeat
    this.lastErrorSoundTime = now;
    this.ensureContext();
    if (!this.ctx) return;

    this.synthesizeTypoBuzzer();
  }

  // Ultra-Satisfying Mechanical Switch Click (Cherry MX Blue / Box White style)
  // Combines: 1. Sharp leaf snap impulse, 2. Secondary metallic ping, 3. Solid chassis bottom-out thud
  synthesizeSatisfyingMechanicalClick(isSpace) {
    const t = this.ctx.currentTime;
    const masterGain = this.ctx.createGain();
    masterGain.gain.setValueAtTime(this.volume * 0.55, t);
    masterGain.connect(this.ctx.destination);

    if (isSpace) {
      // Spacebar: deep hollow body resonance (~125Hz) + metallic wire stabilizer clack (~880Hz)
      const osc1 = this.ctx.createOscillator();
      const gain1 = this.ctx.createGain();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(135, t);
      osc1.frequency.exponentialRampToValueAtTime(50, t + 0.045);
      gain1.gain.setValueAtTime(0.9, t);
      gain1.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
      osc1.connect(gain1);
      gain1.connect(masterGain);
      osc1.start(t);
      osc1.stop(t + 0.048);

      // Stabilizer bar clack
      const osc2 = this.ctx.createOscillator();
      const gain2 = this.ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(880, t);
      gain2.gain.setValueAtTime(0.4, t);
      gain2.gain.exponentialRampToValueAtTime(0.001, t + 0.012);
      osc2.connect(gain2);
      gain2.connect(masterGain);
      osc2.start(t);
      osc2.stop(t + 0.015);

      this.createNoiseTransient(masterGain, 900, 0.018, 0.4);
    } else {
      // 1. Primary leaf snap: high-frequency crisp impulse at 2600Hz
      const snapOsc1 = this.ctx.createOscillator();
      const snapGain1 = this.ctx.createGain();
      snapOsc1.type = 'sine';
      snapOsc1.frequency.setValueAtTime(2600, t);
      snapGain1.gain.setValueAtTime(0.8, t);
      snapGain1.gain.exponentialRampToValueAtTime(0.001, t + 0.006);
      snapOsc1.connect(snapGain1);
      snapGain1.connect(masterGain);
      snapOsc1.start(t);
      snapOsc1.stop(t + 0.008);

      // 2. Secondary rebound ping at 3400Hz (3ms later for acoustic realism)
      const snapOsc2 = this.ctx.createOscillator();
      const snapGain2 = this.ctx.createGain();
      snapOsc2.type = 'sine';
      snapOsc2.frequency.setValueAtTime(3400, t + 0.0025);
      snapGain2.gain.setValueAtTime(0, t);
      snapGain2.gain.setValueAtTime(0.65, t + 0.0025);
      snapGain2.gain.exponentialRampToValueAtTime(0.001, t + 0.014);
      snapOsc2.connect(snapGain2);
      snapGain2.connect(masterGain);
      snapOsc2.start(t + 0.0025);
      snapOsc2.stop(t + 0.016);

      // 3. Chassis bottom-out thud: punchy 320Hz body resonance
      const bodyOsc = this.ctx.createOscillator();
      const bodyGain = this.ctx.createGain();
      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(320, t);
      bodyOsc.frequency.exponentialRampToValueAtTime(140, t + 0.022);
      bodyGain.gain.setValueAtTime(0.5, t);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, t + 0.022);
      bodyOsc.connect(bodyGain);
      bodyGain.connect(masterGain);
      bodyOsc.start(t);
      bodyOsc.stop(t + 0.024);

      // 4. Keycap plastic collision texture
      this.createNoiseTransient(masterGain, 2400, 0.011, 0.45);
    }
  }

  // Cherry MX Brown tactile profile (gentle bump + soft mechanical thud)
  synthesizeCherryBrown(isSpace) {
    const t = this.ctx.currentTime;
    const masterGain = this.ctx.createGain();
    masterGain.gain.setValueAtTime(this.volume * 0.42, t);
    masterGain.connect(this.ctx.destination);

    const freq = isSpace ? 110 : 450;
    const decay = isSpace ? 0.045 : 0.018;

    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.35, t + decay);
    oscGain.gain.setValueAtTime(0.75, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + decay);
    osc.connect(oscGain);
    oscGain.connect(masterGain);
    osc.start(t);
    osc.stop(t + decay + 0.002);

    this.createNoiseTransient(masterGain, isSpace ? 650 : 1300, decay * 0.7, 0.28);
  }

  // Synthesize Typo Buzzer (discordant dyad: 140Hz & 165Hz sawtooth waves)
  synthesizeTypoBuzzer() {
    const t = this.ctx.currentTime;
    const masterGain = this.ctx.createGain();
    masterGain.gain.setValueAtTime(this.volume * 0.48, t);
    masterGain.connect(this.ctx.destination);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(650, t);
    filter.connect(masterGain);

    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();
    const gainNode = this.ctx.createGain();

    osc1.type = 'sawtooth';
    osc1.frequency.setValueAtTime(140, t);
    osc2.type = 'sawtooth';
    osc2.frequency.setValueAtTime(165, t);

    gainNode.gain.setValueAtTime(0.55, t);
    gainNode.gain.exponentialRampToValueAtTime(0.001, t + 0.08);

    osc1.connect(gainNode);
    osc2.connect(gainNode);
    gainNode.connect(filter);

    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.085);
    osc2.stop(t + 0.085);
  }

  createNoiseTransient(destination, filterFreq, duration, peakGain) {
    try {
      const bufferSize = Math.max(1, Math.floor(this.ctx.sampleRate * duration));
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(filterFreq, this.ctx.currentTime);
      filter.Q.setValueAtTime(1.6, this.ctx.currentTime);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(peakGain, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + duration);

      noise.connect(filter);
      filter.connect(gain);
      gain.connect(destination);

      noise.start();
    } catch (_) {}
  }
}

const soundEngine = new SoundEngine();

// ==========================================================================
// ISSUE #42: MULTI-SOURCE CUSTOM PASSAGE STUDIO (WITH DIRECT EDITING)
// ==========================================================================

const CUSTOM_PRESETS = {
  code: 'async function fetchUserData(userId) { try { const response = await fetch(`/api/users/${userId}`); if (!response.ok) throw new Error("Failed to load user"); const user = await response.json(); return user; } catch (error) { console.error("Error fetching user data:", error); return null; } }',
  literature: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.',
  tech: 'This is the Unix philosophy: Write programs that do one thing and do it well. Write programs to work together. Write programs to handle text streams, because that is a universal interface. Simple algorithms and clean data structures yield robust software.'
};

function sanitizeCustomPassage(rawText) {
  if (!rawText || typeof rawText !== 'string') return '';
  return rawText
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function countWords(text) {
  if (!text || typeof text !== 'string') return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function validatePassage(text) {
  const sanitized = sanitizeCustomPassage(text);
  const words = countWords(sanitized);
  const chars = sanitized.length;

  if (chars === 0) {
    return { valid: false, words: 0, chars: 0, reason: 'Passage cannot be empty.' };
  }
  if (words < 10) {
    return { valid: false, words, chars, reason: `Enter at least 10 words (${words} entered)` };
  }
  if (chars > 3000) {
    return { valid: false, words, chars, reason: `Exceeds 3000 character limit (${chars} entered)` };
  }
  return { valid: true, words, chars, text: sanitized };
}

// Custom Passage UI Elements
const customPassageBtn = $('custom-passage-btn');
const customPassageModal = $('custom-passage-modal');
const closeCustomPassageBtn = $('close-custom-passage-btn');

// 3 Synchronized Text Inputs (Type, Upload, Voice)
const customPassageInput = $('custom-passage-input');
const customUploadInput = $('custom-upload-input');
const customVoiceInput = $('custom-voice-input');

const customWordCountEl = $('custom-word-count');
const customCharCountEl = $('custom-char-count');
const customValidationMsgEl = $('custom-validation-msg');
const applyCustomPassageBtn = $('apply-custom-passage-btn');
const clearCustomInputBtn = $('clear-custom-input-btn');
const customActiveTag = $('custom-active-tag');
const clearCustomPassageBtn = $('clear-custom-passage-btn');

const customTabBtns = isBrowser ? document.querySelectorAll('.custom-tab-btn') : [];
const customTabPanels = isBrowser ? document.querySelectorAll('.custom-tab-panel') : [];
const presetChips = isBrowser ? document.querySelectorAll('.preset-chip') : [];

// Dropzone & File Upload Elements
const customDropzone = $('custom-dropzone');
const customFileInput = $('custom-file-input');
const fileMetaEl = $('file-meta');
const fileNameEl = $('file-name');
const fileSizeEl = $('file-size');

// Voice Dictation Elements
const voiceRecordBtn = $('voice-record-btn');
const voiceStatusEl = $('voice-status');
const voiceMeterEl = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
  ? document.querySelector('.voice-activity-meter')
  : null;
let voiceRecognition = null;
let isVoiceRecording = false;
let shouldKeepVoiceListening = false;

// Synchronize all 3 text inputs seamlessly
function syncCustomText(sourceValue, senderInput = null) {
  if (customPassageInput && senderInput !== customPassageInput) {
    customPassageInput.value = sourceValue;
  }
  if (customUploadInput && senderInput !== customUploadInput) {
    customUploadInput.value = sourceValue;
  }
  if (customVoiceInput && senderInput !== customVoiceInput) {
    customVoiceInput.value = sourceValue;
  }
  updateCustomMetrics();
}

function updateCustomMetrics() {
  const raw = (customPassageInput ? customPassageInput.value : '') ||
              (customUploadInput ? customUploadInput.value : '') ||
              (customVoiceInput ? customVoiceInput.value : '');

  const sanitized = sanitizeCustomPassage(raw);
  const words = countWords(sanitized);
  const chars = sanitized.length;

  if (customWordCountEl) customWordCountEl.textContent = String(words);
  if (customCharCountEl) customCharCountEl.textContent = String(chars);

  const validation = validatePassage(raw);
  if (applyCustomPassageBtn) applyCustomPassageBtn.disabled = !validation.valid;

  if (customValidationMsgEl) {
    if (validation.valid) {
      customValidationMsgEl.textContent = `Ready (${words} words, ${chars} chars)`;
      customValidationMsgEl.classList.add('valid');
    } else {
      customValidationMsgEl.textContent = validation.reason;
      customValidationMsgEl.classList.remove('valid');
    }
  }
}

function openCustomPassageModal() {
  if (!customPassageModal) return;
  customPassageModal.classList.remove('hidden');
  updateCustomMetrics();
  if (customPassageInput) customPassageInput.focus();
}

function closeCustomPassageModal() {
  if (!customPassageModal) return;
  stopVoiceDictation();
  customPassageModal.classList.add('hidden');
}

function switchCustomTab(tabKey) {
  customTabBtns.forEach((btn) => {
    const isActive = btn.dataset.tab === tabKey;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  customTabPanels.forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `tab-panel-${tabKey}`);
    panel.classList.toggle('active', panel.id === `tab-panel-${tabKey}`);
  });

  // Focus the respective editor in the active tab
  if (tabKey === 'type' && customPassageInput) customPassageInput.focus();
  if (tabKey === 'upload' && customUploadInput) customUploadInput.focus();
  if (tabKey === 'voice' && customVoiceInput) customVoiceInput.focus();
}

function applyCustomPassage() {
  const currentText = (customPassageInput ? customPassageInput.value : '') ||
                      (customUploadInput ? customUploadInput.value : '') ||
                      (customVoiceInput ? customVoiceInput.value : '');

  const validation = validatePassage(currentText);
  if (!validation.valid) return;

  isCustomPassage = true;
  customPassageText = validation.text;
  if (customActiveTag) customActiveTag.classList.remove('hidden');

  closeCustomPassageModal();
  resetTest();
  loadPassage();
}

function clearCustomPassage() {
  isCustomPassage = false;
  customPassageText = '';
  if (customActiveTag) customActiveTag.classList.add('hidden');
  resetTest();
  loadPassage();
}

// File Drag & Drop Handlers with Direct Editing
function isValidTxtFile(file) {
  if (!file || !file.name) return false;
  return file.name.toLowerCase().endsWith('.txt');
}

function handleCustomFile(file) {
  if (!file) return;
  if (!isValidTxtFile(file)) {
    alert('Please upload a .txt file only.');
    return;
  }

  const reader = new FileReader();
  reader.onload = (e) => {
    const content = e.target.result;
    syncCustomText(content);

    if (fileMetaEl && fileNameEl && fileSizeEl) {
      fileNameEl.textContent = file.name;
      fileSizeEl.textContent = `(${(file.size / 1024).toFixed(1)} KB)`;
      fileMetaEl.classList.remove('hidden');
    }
  };
  reader.readAsText(file);
}

// Native Zero-Dependency Web Speech API Voice Dictation
function initVoiceDictation() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    if (voiceStatusEl) {
      voiceStatusEl.textContent = 'SpeechRecognition API is not supported in this browser. Please use Chrome/Edge or edit in the Type/Upload tabs.';
      voiceStatusEl.style.color = 'var(--wrong)';
    }
    if (voiceRecordBtn) voiceRecordBtn.disabled = true;
    return;
  }

  voiceRecognition = new SpeechRecognition();
  voiceRecognition.continuous = true;
  voiceRecognition.interimResults = true;
  voiceRecognition.lang = 'en-US';

  voiceRecognition.onstart = () => {
    isVoiceRecording = true;
    if (voiceRecordBtn) voiceRecordBtn.classList.add('recording');
    if (voiceMeterEl) voiceMeterEl.classList.add('active');
    if (voiceStatusEl) {
      voiceStatusEl.textContent = 'LISTENING... SPEAK CLEARLY (WORDS STREAM DIRECTLY INTO EDITOR)';
      voiceStatusEl.style.color = 'var(--accent)';
    }
  };

  voiceRecognition.onspeechstart = () => {
    if (voiceMeterEl) voiceMeterEl.classList.add('active');
  };

  voiceRecognition.onspeechend = () => {
    // Keep active visual rhythm while recording
  };

  voiceRecognition.onresult = (event) => {
    let interim = '';
    let finalChunk = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const transcript = event.results[i][0].transcript;
      if (event.results[i].isFinal) {
        finalChunk += transcript + ' ';
      } else {
        interim += transcript;
      }
    }

    // Real-time live status update while speaking
    if (interim && voiceStatusEl) {
      voiceStatusEl.textContent = `🗣️ Hearing: "${interim.trim()}..."`;
      voiceStatusEl.style.color = 'var(--accent)';
      if (voiceMeterEl) voiceMeterEl.classList.add('active');
    }

    // Direct streaming insertion into editable inputs
    if (finalChunk) {
      const existing = (customVoiceInput ? customVoiceInput.value : '').trim();
      const updated = existing ? `${existing} ${finalChunk.trim()}` : finalChunk.trim();
      syncCustomText(updated);
      if (voiceStatusEl) {
        voiceStatusEl.textContent = 'LISTENING... SPEAK CLEARLY (WORDS STREAM DIRECTLY INTO EDITOR)';
      }
    }
  };

  voiceRecognition.onerror = (e) => {
    if (e.error === 'no-speech') {
      // Normal pause in speech, don't break session
      return;
    }
    if (voiceStatusEl) {
      voiceStatusEl.textContent = `Microphone note: ${e.error || 'Check browser permissions'}`;
      voiceStatusEl.style.color = 'var(--wrong)';
    }
  };

  voiceRecognition.onend = () => {
    // If the user hasn't explicitly stopped dictation, auto-reconnect to prevent browser silence timeouts
    if (shouldKeepVoiceListening) {
      try {
        voiceRecognition.start();
        return;
      } catch (_) {}
    }
    stopVoiceDictation();
  };
}

function startVoiceDictation() {
  if (!voiceRecognition) initVoiceDictation();
  if (voiceRecognition && !isVoiceRecording) {
    shouldKeepVoiceListening = true;
    try {
      voiceRecognition.start();
    } catch (_) {}
  }
}

function stopVoiceDictation() {
  shouldKeepVoiceListening = false;
  isVoiceRecording = false;
  if (voiceRecordBtn) voiceRecordBtn.classList.remove('recording');
  if (voiceMeterEl) voiceMeterEl.classList.remove('active');
  if (voiceStatusEl) {
    voiceStatusEl.textContent = 'Dictation paused. Click microphone to resume or edit text directly below.';
    voiceStatusEl.style.color = 'var(--muted)';
  }
  if (voiceRecognition) {
    try {
      voiceRecognition.stop();
    } catch (_) {}
  }
}

function toggleVoiceDictation() {
  if (isVoiceRecording) stopVoiceDictation();
  else startVoiceDictation();
}

// Custom Passage Event Listeners
if (customPassageBtn) customPassageBtn.addEventListener('click', openCustomPassageModal);
if (closeCustomPassageBtn) closeCustomPassageBtn.addEventListener('click', closeCustomPassageModal);
if (customPassageModal) {
  customPassageModal.addEventListener('click', (e) => {
    if (e.target === customPassageModal) closeCustomPassageModal();
  });
}

// Real-time bidirectional synchronization across all 3 textareas
if (customPassageInput) {
  customPassageInput.addEventListener('input', () => syncCustomText(customPassageInput.value, customPassageInput));
}
if (customUploadInput) {
  customUploadInput.addEventListener('input', () => syncCustomText(customUploadInput.value, customUploadInput));
}
if (customVoiceInput) {
  customVoiceInput.addEventListener('input', () => syncCustomText(customVoiceInput.value, customVoiceInput));
}

customTabBtns.forEach((btn) => {
  btn.addEventListener('click', () => switchCustomTab(btn.dataset.tab));
});

presetChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    const text = CUSTOM_PRESETS[chip.dataset.preset];
    if (text) syncCustomText(text);
  });
});

if (clearCustomInputBtn) {
  clearCustomInputBtn.addEventListener('click', () => {
    syncCustomText('');
    if (fileMetaEl) fileMetaEl.classList.add('hidden');
  });
}

if (applyCustomPassageBtn) applyCustomPassageBtn.addEventListener('click', applyCustomPassage);
if (clearCustomPassageBtn) clearCustomPassageBtn.addEventListener('click', clearCustomPassage);

// Dropzone Listeners
if (customDropzone && customFileInput) {
  customDropzone.addEventListener('click', () => customFileInput.click());
  customFileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) handleCustomFile(e.target.files[0]);
  });
  ['dragenter', 'dragover'].forEach((evName) => {
    customDropzone.addEventListener(evName, (e) => {
      e.preventDefault();
      customDropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evName) => {
    customDropzone.addEventListener(evName, (e) => {
      e.preventDefault();
      customDropzone.classList.remove('dragover');
    });
  });
  customDropzone.addEventListener('drop', (e) => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleCustomFile(e.dataTransfer.files[0]);
    }
  });
}

// Voice Record Button Listener
if (voiceRecordBtn) voiceRecordBtn.addEventListener('click', toggleVoiceDictation);

// ==========================================================================
// ISSUE #42: AUDIO FEEDBACK SETTINGS & HUD INTEGRATION
// ==========================================================================

const audioToggleBtn = $('audio-toggle-btn');
const audioSettingsBtn = $('audio-settings-btn');
const audioIconEl = $('audio-icon');
const audioLabelEl = $('audio-label');
const audioSettingsModal = $('audio-settings-modal');
const closeAudioSettingsBtn = $('close-audio-settings-btn');
const audioMasterSwitch = $('audio-master-switch');
const audioTypoSwitch = $('audio-typo-switch');
const audioVolumeSlider = $('audio-volume-slider');
const audioVolumeVal = $('audio-volume-val');
const profileCards = isBrowser ? document.querySelectorAll('.profile-card') : [];

const testAudioKeyBtn = $('test-audio-key-btn');
const testAudioSpaceBtn = $('test-audio-space-btn');
const testAudioErrorBtn = $('test-audio-error-btn');

function updateAudioUI() {
  const isEnabled = soundEngine.enabled;
  if (audioIconEl) audioIconEl.textContent = isEnabled ? '🔊' : '🔇';
  if (audioLabelEl) audioLabelEl.textContent = isEnabled ? 'Sound' : 'Muted';
  if (audioToggleBtn) {
    audioToggleBtn.title = isEnabled ? 'Audio feedback enabled (Ctrl+M to mute)' : 'Audio feedback muted (Ctrl+M to unmute)';
  }
  if (audioMasterSwitch) audioMasterSwitch.checked = isEnabled;
  if (audioTypoSwitch) audioTypoSwitch.checked = soundEngine.typoBuzzer;
  if (audioVolumeSlider) audioVolumeSlider.value = String(Math.round(soundEngine.volume * 100));
  if (audioVolumeVal) audioVolumeVal.textContent = `${Math.round(soundEngine.volume * 100)}%`;

  profileCards.forEach((card) => {
    card.classList.toggle('active', card.dataset.profile === soundEngine.profile);
  });
}

function openAudioSettings() {
  if (!audioSettingsModal) return;
  updateAudioUI();
  audioSettingsModal.classList.remove('hidden');
}

function closeAudioSettings() {
  if (!audioSettingsModal) return;
  audioSettingsModal.classList.add('hidden');
}

if (audioToggleBtn) {
  audioToggleBtn.addEventListener('click', () => {
    soundEngine.setEnabled(!soundEngine.enabled);
    updateAudioUI();
  });
}

if (audioSettingsBtn) audioSettingsBtn.addEventListener('click', openAudioSettings);
if (closeAudioSettingsBtn) closeAudioSettingsBtn.addEventListener('click', closeAudioSettings);
if (audioSettingsModal) {
  audioSettingsModal.addEventListener('click', (e) => {
    if (e.target === audioSettingsModal) closeAudioSettings();
  });
}

if (audioMasterSwitch) {
  audioMasterSwitch.addEventListener('change', (e) => {
    soundEngine.setEnabled(e.target.checked);
    updateAudioUI();
  });
}

if (audioTypoSwitch) {
  audioTypoSwitch.addEventListener('change', (e) => {
    soundEngine.setTypoBuzzer(e.target.checked);
    updateAudioUI();
  });
}

if (audioVolumeSlider) {
  audioVolumeSlider.addEventListener('input', (e) => {
    const val = Number(e.target.value) / 100;
    soundEngine.setVolume(val);
    updateAudioUI();
  });
}

profileCards.forEach((card) => {
  card.addEventListener('click', () => {
    soundEngine.setProfile(card.dataset.profile);
    updateAudioUI();
    soundEngine.playKey(false);
  });
});

if (testAudioKeyBtn) testAudioKeyBtn.addEventListener('click', () => soundEngine.playKey(false));
if (testAudioSpaceBtn) testAudioSpaceBtn.addEventListener('click', () => soundEngine.playKey(true));
if (testAudioErrorBtn) testAudioErrorBtn.addEventListener('click', () => soundEngine.playError());

// Global Hotkeys: Ctrl+M to toggle audio, Escape to close modals
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'm') {
    e.preventDefault();
    soundEngine.setEnabled(!soundEngine.enabled);
    updateAudioUI();
  } else if (e.key === 'Escape') {
    if (customPassageModal && !customPassageModal.classList.contains('hidden')) {
      closeCustomPassageModal();
    }
    if (audioSettingsModal && !audioSettingsModal.classList.contains('hidden')) {
      closeAudioSettings();
    }
    if (vaultModal && !vaultModal.classList.contains('hidden')) {
      closeVaultModal();
    }
  }
});

// Initialize Audio UI state on page load
updateAudioUI();

// --- Data Vault Modal & Peer Challenge Protocol (Issue #51) ---
const vaultBtn = $('vault-btn');
const vaultModal = $('vault-modal');
const closeVaultBtn = $('close-vault-btn');
const vaultEngineBadge = $('vault-engine-badge');
const vaultFallbackNotice = $('vault-fallback-notice');
const vaultTotalSessionsEl = $('vault-total-sessions');
const vaultAvgWpmEl = $('vault-avg-wpm');
const vaultAvgConsistencyEl = $('vault-avg-consistency');
const vaultExportBtn = $('vault-export-btn');
const vaultImportInput = $('vault-import-input');
const vaultPurgeBtn = $('vault-purge-btn');
const vaultPurgeConfirm = $('vault-purge-confirm');
const vaultConfirmPurgeBtn = $('vault-confirm-purge-btn');
const vaultCancelPurgeBtn = $('vault-cancel-purge-btn');
const vaultFeedbackEl = $('vault-feedback');
const vaultSessionsListEl = $('vault-sessions-list');

function setVaultFeedback(message, isError = false) {
  if (!vaultFeedbackEl) return;
  vaultFeedbackEl.textContent = message;
  vaultFeedbackEl.classList.remove('hidden', 'is-error', 'is-success');
  vaultFeedbackEl.classList.add(isError ? 'is-error' : 'is-success');
}

async function refreshVaultModal() {
  if (!vaultDB) return;
  await vaultDB.init();
  const status = vaultDB.getStatus();
  const sessions = await vaultDB.getAllSessions();

  if (vaultEngineBadge) {
    vaultEngineBadge.textContent = status.usingFallback ? 'MEMORY FALLBACK' : 'INDEXEDDB';
  }
  if (vaultFallbackNotice) {
    if (status.usingFallback) {
      vaultFallbackNotice.textContent = `Non-blocking fallback active: ${status.fallbackReason} Sessions are kept for this tab only.`;
      vaultFallbackNotice.classList.remove('hidden');
    } else {
      vaultFallbackNotice.classList.add('hidden');
    }
  }

  const count = sessions.length;
  const avgWpm = count > 0 ? Math.round(sessions.reduce((s, r) => s + r.wpm, 0) / count) : 0;
  const avgConsistency = count > 0 ? Math.round(sessions.reduce((s, r) => s + r.consistency, 0) / count) : 100;

  if (vaultTotalSessionsEl) vaultTotalSessionsEl.textContent = String(count);
  if (vaultAvgWpmEl) vaultAvgWpmEl.textContent = String(avgWpm);
  if (vaultAvgConsistencyEl) vaultAvgConsistencyEl.textContent = `${avgConsistency}%`;

  if (vaultSessionsListEl) {
    if (count === 0) {
      vaultSessionsListEl.innerHTML = '<div class="vault-empty">No sessions recorded yet. Complete a typing test to save telemetry.</div>';
    } else {
      vaultSessionsListEl.innerHTML = sessions.slice(0, 15).map((s) => {
        const dt = new Date(s.timestamp);
        const dateLabel = Number.isNaN(dt.getTime()) ? 'Unknown' : dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return `<div class="vault-session-row">
          <span class="vault-session-mode">${escapeHTML(String(s.mode || 'timed').toUpperCase())}</span>
          <span class="vault-session-stat"><strong>${s.wpm}</strong> WPM</span>
          <span class="vault-session-stat">${s.accuracy}% ACC</span>
          <span class="vault-session-stat">${s.consistency}% CONS</span>
          <span class="vault-session-date">${escapeHTML(dateLabel)}</span>
        </div>`;
      }).join('');
    }
  }
}

function openVaultModal() {
  if (!vaultModal) return;
  vaultModal.classList.remove('hidden');
  if (vaultPurgeConfirm) vaultPurgeConfirm.classList.add('hidden');
  if (vaultFeedbackEl) vaultFeedbackEl.classList.add('hidden');
  refreshVaultModal().catch(() => {});
}

function closeVaultModal() {
  if (!vaultModal) return;
  vaultModal.classList.add('hidden');
  if (vaultPurgeConfirm) vaultPurgeConfirm.classList.add('hidden');
}

if (vaultBtn) vaultBtn.addEventListener('click', openVaultModal);
if (closeVaultBtn) closeVaultBtn.addEventListener('click', closeVaultModal);
if (vaultModal) {
  vaultModal.addEventListener('click', (e) => {
    if (e.target === vaultModal) closeVaultModal();
  });
}

if (vaultExportBtn && VaultAPI && vaultDB) {
  vaultExportBtn.addEventListener('click', async () => {
    const sessions = await vaultDB.getAllSessions();
    const jsonText = VaultAPI.exportVaultJSON(sessions);
    const blob = new Blob([jsonText], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `keyrush-vault-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setVaultFeedback(`Exported ${sessions.length} session(s) to JSON.`);
  });
}

if (vaultImportInput && VaultAPI && vaultDB) {
  vaultImportInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const validation = VaultAPI.validateImportJSON(text);
      if (!validation.valid) {
        setVaultFeedback(`Import rejected: ${validation.error}`, true);
      } else {
        const added = await vaultDB.importSessions(validation.sessions);
        await refreshVaultModal();
        setVaultFeedback(`Imported ${added} new session(s) (${validation.sessions.length} validated).`);
      }
    } catch (_err) {
      setVaultFeedback('Failed to read import file.', true);
    } finally {
      vaultImportInput.value = '';
    }
  });
}

if (vaultPurgeBtn && vaultPurgeConfirm) {
  vaultPurgeBtn.addEventListener('click', () => {
    vaultPurgeConfirm.classList.remove('hidden');
  });
}
if (vaultCancelPurgeBtn && vaultPurgeConfirm) {
  vaultPurgeConfirm.classList.add('hidden');
  vaultCancelPurgeBtn.addEventListener('click', () => {
    vaultPurgeConfirm.classList.add('hidden');
  });
}
if (vaultConfirmPurgeBtn && vaultDB) {
  vaultConfirmPurgeBtn.addEventListener('click', async () => {
    await vaultDB.clearSessions();
    if (vaultPurgeConfirm) vaultPurgeConfirm.classList.add('hidden');
    await refreshVaultModal();
    setVaultFeedback('Vault cleared.');
  });
}

function resolveChallengePassage(challenge) {
  if (!challenge || !VaultAPI) return null;
  if (typeof challenge.passageText === 'string' && challenge.passageText.length > 0) {
    if (VaultAPI.hashPassage(challenge.passageText) === challenge.passageHash) {
      return challenge.passageText;
    }
  }
  if (Number.isInteger(challenge.passageIndex) && passages[challenge.passageIndex]) {
    const candidate = passages[challenge.passageIndex];
    if (VaultAPI.hashPassage(candidate) === challenge.passageHash) {
      return candidate;
    }
  }
  return null;
}

function exitChallengeMode() {
  activeChallenge = null;
  challengeGhostIndex = -1;
  stopChallengeGhostLoop();
  if (challengeBannerEl) {
    challengeBannerEl.classList.add('hidden');
    challengeBannerEl.classList.remove('is-error');
  }
  if (isBrowser && window.location.hash.startsWith('#challenge=')) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  loadPassage();
  resetTest();
}

function applyChallengeFromHash(hashStr) {
  if (!VaultAPI || typeof hashStr !== 'string' || !hashStr.startsWith('#challenge=')) {
    return false;
  }
  const decoded = VaultAPI.decodeChallengePayload(hashStr);
  if (!decoded.valid) {
    activeChallenge = null;
    if (challengeBannerEl && challengeTargetTextEl && challengeSplitEl) {
      challengeBannerEl.classList.remove('hidden');
      challengeBannerEl.classList.add('is-error');
      challengeTargetTextEl.textContent = `Invalid challenge link (${decoded.error}). Falling back to standard mode.`;
      challengeSplitEl.textContent = 'FALLBACK';
      challengeSplitEl.className = 'challenge-split pace-behind';
    }
    return false;
  }

  const resolvedPassage = resolveChallengePassage(decoded.challenge);
  if (!resolvedPassage) {
    activeChallenge = null;
    if (challengeBannerEl && challengeTargetTextEl && challengeSplitEl) {
      challengeBannerEl.classList.remove('hidden');
      challengeBannerEl.classList.add('is-error');
      challengeTargetTextEl.textContent = 'Challenge passage mismatch or corrupted payload. Falling back to standard mode.';
      challengeSplitEl.textContent = 'FALLBACK';
      challengeSplitEl.className = 'challenge-split pace-behind';
    }
    return false;
  }

  activeChallenge = Object.assign({}, decoded.challenge, { resolvedPassage });
  if (challengeBannerEl && challengeTargetTextEl && challengeSplitEl) {
    challengeBannerEl.classList.remove('hidden', 'is-error');
    const targetSec = (activeChallenge.durationMs / 1000).toFixed(1);
    challengeTargetTextEl.textContent = `Target: ${activeChallenge.wpm} WPM · ${targetSec}s · ${activeChallenge.accuracy}% acc`;
    challengeSplitEl.textContent = 'READY TO RACE';
    challengeSplitEl.className = 'challenge-split';
  }
  loadPassage();
  resetTest();
  return true;
}

if (exitChallengeBtn) {
  exitChallengeBtn.addEventListener('click', exitChallengeMode);
}

if (shareChallengeBtn && VaultAPI) {
  shareChallengeBtn.addEventListener('click', async () => {
    if (!lastCompletedChallengePayload) return;
    const hash = VaultAPI.encodeChallengePayload(lastCompletedChallengePayload);
    if (!hash) return;
    const shareUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${hash}`;
    history.replaceState(null, '', hash);
    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(shareUrl);
        copied = true;
      } catch (_err) {
        copied = false;
      }
    }
    shareChallengeBtn.textContent = copied ? '✓ Challenge URL Copied' : '✓ Challenge Hash Ready';
  });
}

if (isBrowser) {
  if (vaultDB) {
    vaultDB.init().catch(() => {});
  }
  if (window.location.hash && window.location.hash.startsWith('#challenge=')) {
    applyChallengeFromHash(window.location.hash);
  }
  window.addEventListener('hashchange', () => {
    if (window.location.hash.startsWith('#challenge=')) {
      applyChallengeFromHash(window.location.hash);
    }
  });
}

if (isBrowser) {
  window.BrokenKeyTyping = Object.freeze({
    startLearningSession,
    cancelLearningSession,
    getMetrics: getLearningMetrics
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    passages,
    resolvePhysicalKey,
    resolveExpectedKey,
    recordSubstitution,
    getTopSubstitution,
    getHeatmapIntensity,
    calculateWPM,
    calculateAccuracy,
    updateHeatmap,
    resetTest,
    finishTest,
    startTimer,
    getTimeLimit: () => timeLimit,
    setTimeLimit: (v) => { timeLimit = v; },
    getTimeLeft: () => timeLeft,
    setTimeLeft: (v) => { timeLeft = v; },
    getTimer: () => timer,
    getSessionReplayEvents: () => sessionReplayEvents,
    getStartTime: () => startTime,
    setStartTime: (v) => { startTime = v; },
    handleKeyDown,
    handleInput,
    handlePaste,
    startTest,
    getTestState: () => ({
      keyMistakes,
      keySubstitutions,
      charStates,
      charIndex,
      mistakes,
      correctTyped,
      totalTyped,
      isTyping,
      testState,
      currentPassage,
      inputEl
    }),
    setTestPassage: (p) => { currentPassage = p; },
    setTestTyping: (v) => { isTyping = v; },
    setTestTotalTyped: (v) => { totalTyped = v; },
    setTestCorrectTyped: (v) => { correctTyped = v; },
    setTestMistakes: (v) => { mistakes = v; },
    startLearningSession,
    cancelLearningSession,
    getLearningMetrics,
    getLastResultSummary: () => lastResultSummary,
    SoundEngine,
    soundEngine,
    sanitizeCustomPassage,
    countWords,
    validatePassage,
    CUSTOM_PRESETS,
    isValidTxtFile,
    getCurrentConsistency,
    vaultDB,
    applyChallengeFromHash,
    exitChallengeMode
  };
}
