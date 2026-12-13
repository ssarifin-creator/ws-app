(() => {
  const canvas = document.getElementById('arena');
  const context = canvas.getContext('2d');
  const scoreElement = document.getElementById('score');
  const timerElement = document.getElementById('timer');
  const bestElement = document.getElementById('best-score');
  const overlay = document.getElementById('game-overlay');
  const overlayEmoji = document.getElementById('overlay-emoji');
  const overlayTitle = document.getElementById('overlay-title');
  const overlayMessage = document.getElementById('overlay-message');
  const startButton = document.getElementById('start-button');
  const pauseButton = document.getElementById('pause-button');
  const restartButton = document.getElementById('restart-button');

  const width = canvas.width;
  const height = canvas.height;
  const keys = new Set();
  const cat = { x: width * .5, y: height * .53, radius: 25, speed: 280 };
  const mouse = { x: width * .76, y: height * .46, radius: 19, speed: 158, angle: Math.PI };
  const duration = 60;
  let state = 'ready';
  let score = 0;
  let remaining = duration;
  let best = loadBest();
  let lastFrame = 0;
  let mouseSteerAt = 0;
  let elapsed = 0;
  let pointerTarget = null;

  function loadBest() {
    try {
      return Number(localStorage.getItem('ws-game-cat-mouse-best')) || 0;
    } catch {
      return 0;
    }
  }

  function updateScoreboard() {
    scoreElement.textContent = String(score).padStart(2, '0');
    timerElement.textContent = String(Math.ceil(remaining)).padStart(2, '0');
    bestElement.textContent = String(best).padStart(2, '0');
  }

  function setOverlay(title, message, emoji, buttonText) {
    overlayTitle.textContent = title;
    overlayMessage.textContent = message;
    overlayEmoji.textContent = emoji;
    startButton.textContent = buttonText;
    overlay.hidden = false;
  }

  function placeMouse() {
    const minDistance = Math.min(width, height) * .38;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const x = 60 + Math.random() * (width - 120);
      const y = 60 + Math.random() * (height - 120);
      if (Math.hypot(x - cat.x, y - cat.y) >= minDistance) {
        mouse.x = x;
        mouse.y = y;
        return;
      }
    }
    mouse.x = cat.x < width / 2 ? width - 70 : 70;
    mouse.y = cat.y < height / 2 ? height - 70 : 70;
  }

  function resetGame() {
    score = 0;
    remaining = duration;
    elapsed = 0;
    mouseSteerAt = 0;
    cat.x = width * .5;
    cat.y = height * .55;
    mouse.speed = 158;
    mouse.angle = Math.random() * Math.PI * 2;
    pointerTarget = null;
    keys.clear();
    placeMouse();
    updateScoreboard();
    state = 'ready';
    pauseButton.disabled = true;
    pauseButton.textContent = 'Jeda';
    setOverlay('Siap mengejar?', 'Gunakan tombol panah atau WASD untuk menggerakkan kucing.', '🐱', 'Mulai main');
    draw();
  }

  function startGame() {
    if (state === 'paused') {
      state = 'running';
      overlay.hidden = true;
      pauseButton.disabled = false;
      pauseButton.textContent = 'Jeda';
      lastFrame = performance.now();
      requestAnimationFrame(loop);
      return;
    }
    if (state === 'over') resetGame();
    state = 'running';
    overlay.hidden = true;
    pauseButton.disabled = false;
    pauseButton.textContent = 'Jeda';
    lastFrame = performance.now();
    requestAnimationFrame(loop);
  }

  function finishGame() {
    state = 'over';
    pauseButton.disabled = true;
    if (score > best) {
      best = score;
      try {
        localStorage.setItem('ws-game-cat-mouse-best', String(best));
      } catch {
        // The game remains playable when browser storage is unavailable.
      }
    }
    updateScoreboard();
    setOverlay('Waktu habis!', `Kamu berhasil menangkap ${score} tikus. Coba pecahkan skor terbaikmu!`, '🏁', 'Main lagi');
  }

  function updateCat(delta) {
    let dx = 0;
    let dy = 0;
    if (keys.has('arrowleft') || keys.has('a')) dx -= 1;
    if (keys.has('arrowright') || keys.has('d')) dx += 1;
    if (keys.has('arrowup') || keys.has('w')) dy -= 1;
    if (keys.has('arrowdown') || keys.has('s')) dy += 1;

    if (dx || dy) {
      const length = Math.hypot(dx, dy);
      cat.x += (dx / length) * cat.speed * delta;
      cat.y += (dy / length) * cat.speed * delta;
      pointerTarget = null;
    } else if (pointerTarget) {
      const toX = pointerTarget.x - cat.x;
      const toY = pointerTarget.y - cat.y;
      const distance = Math.hypot(toX, toY);
      if (distance < cat.speed * delta) {
        cat.x = pointerTarget.x;
        cat.y = pointerTarget.y;
        pointerTarget = null;
      } else {
        cat.x += (toX / distance) * cat.speed * delta;
        cat.y += (toY / distance) * cat.speed * delta;
      }
    }
    cat.x = Math.max(cat.radius + 12, Math.min(width - cat.radius - 12, cat.x));
    cat.y = Math.max(cat.radius + 12, Math.min(height - cat.radius - 12, cat.y));
  }

  function updateMouse(delta) {
    if (elapsed >= mouseSteerAt) {
      const away = Math.atan2(mouse.y - cat.y, mouse.x - cat.x);
      const wiggle = Math.sin(elapsed * 2.4) * .48 + (Math.random() - .5) * .55;
      const directionX = Math.cos(away + wiggle) + (width / 2 - mouse.x) / width;
      const directionY = Math.sin(away + wiggle) + (height / 2 - mouse.y) / height;
      mouse.angle = Math.atan2(directionY, directionX);
      mouseSteerAt = elapsed + .45 + Math.random() * .28;
    }
    mouse.x += Math.cos(mouse.angle) * mouse.speed * delta;
    mouse.y += Math.sin(mouse.angle) * mouse.speed * delta;
    if (mouse.x < mouse.radius + 14 || mouse.x > width - mouse.radius - 14) {
      mouse.angle = Math.PI - mouse.angle;
      mouse.x = Math.max(mouse.radius + 14, Math.min(width - mouse.radius - 14, mouse.x));
    }
    if (mouse.y < mouse.radius + 14 || mouse.y > height - mouse.radius - 14) {
      mouse.angle = -mouse.angle;
      mouse.y = Math.max(mouse.radius + 14, Math.min(height - mouse.radius - 14, mouse.y));
    }

    if (Math.hypot(mouse.x - cat.x, mouse.y - cat.y) < cat.radius + mouse.radius - 3) {
      score += 1;
      mouse.speed = Math.min(290, mouse.speed + 11);
      placeMouse();
      updateScoreboard();
    }
  }

  function drawPawPrint(x, y, angle, alpha) {
    context.save();
    context.translate(x, y);
    context.rotate(angle);
    context.globalAlpha = alpha;
    context.fillStyle = '#527d59';
    context.beginPath();
    context.ellipse(0, 7, 7, 5.5, 0, 0, Math.PI * 2);
    context.fill();
    for (const [toeX, toeY] of [[-8, -1], [-3, -6], [4, -6], [9, -1]]) {
      context.beginPath();
      context.arc(toeX, toeY, 3.2, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  function drawArena() {
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#b8d99b');
    gradient.addColorStop(1, '#94c681');
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);

    context.fillStyle = 'rgba(255,255,255,.12)';
    for (let row = 0; row < 7; row += 1) {
      for (let column = 0; column < 11; column += 1) {
        if ((row + column) % 2 === 0) context.fillRect(column * 92, row * 84, 92, 84);
      }
    }

    context.fillStyle = '#e9b879';
    context.beginPath();
    context.roundRect(width * .32, height * .28, width * .36, height * .45, 24);
    context.fill();
    context.strokeStyle = 'rgba(143,91,46,.2)';
    context.lineWidth = 3;
    context.setLineDash([9, 10]);
    context.stroke();
    context.setLineDash([]);

    context.fillStyle = '#75ae72';
    for (const [x, y, radius] of [
      [75, 75, 20], [width - 78, 82, 25], [width - 72, height - 80, 19], [73, height - 70, 24],
      [width * .22, height * .16, 8], [width * .78, height * .84, 10]
    ]) {
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
    }
    context.strokeStyle = 'rgba(255,255,255,.7)';
    context.lineWidth = 5;
    context.strokeRect(12, 12, width - 24, height - 24);
  }

  function draw() {
    drawArena();
    drawPawPrint(cat.x - 42, cat.y + 22, elapsed * .4, .38);
    drawPawPrint(cat.x - 72, cat.y + 34, elapsed * .4, .25);
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '48px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    context.fillText('🐱', cat.x, cat.y + 2);
    context.font = '34px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    context.fillText('🐭', mouse.x, mouse.y);
    context.font = '19px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    context.fillText('🧀', width * .5, height * .5);
  }

  function loop(timestamp) {
    if (state !== 'running') return;
    const delta = Math.min((timestamp - lastFrame) / 1000, .05);
    lastFrame = timestamp;
    elapsed += delta;
    remaining = Math.max(0, remaining - delta);
    updateCat(delta);
    updateMouse(delta);
    updateScoreboard();
    draw();
    if (remaining <= 0) {
      finishGame();
      return;
    }
    requestAnimationFrame(loop);
  }

  function setPointerTarget(event) {
    const bounds = canvas.getBoundingClientRect();
    pointerTarget = {
      x: (event.clientX - bounds.left) * width / bounds.width,
      y: (event.clientY - bounds.top) * height / bounds.height
    };
  }

  function keyName(event) {
    return event.key.toLowerCase();
  }

  window.addEventListener('keydown', (event) => {
    const key = keyName(event);
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
    if (key === ' ' && state !== 'running') {
      startGame();
      return;
    }
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'w', 'a', 's', 'd'].includes(key)) keys.add(key);
  });
  window.addEventListener('keyup', (event) => keys.delete(keyName(event)));
  window.addEventListener('blur', () => keys.clear());
  canvas.addEventListener('pointerdown', (event) => {
    if (state === 'running') setPointerTarget(event);
  });
  startButton.addEventListener('click', startGame);
  pauseButton.addEventListener('click', () => {
    if (state === 'running') {
      state = 'paused';
      pauseButton.textContent = 'Lanjut';
      setOverlay('Permainan dijeda', 'Tarik napas dulu, tikusnya masih menunggu!', '⏸️', 'Lanjut');
    } else if (state === 'paused') {
      startGame();
    }
  });
  restartButton.addEventListener('click', resetGame);

  document.querySelectorAll('[data-direction]').forEach((button) => {
    const directionKeys = {
      up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright'
    };
    const key = directionKeys[button.dataset.direction];
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      keys.add(key);
    });
    for (const eventName of ['pointerup', 'pointercancel', 'pointerleave']) {
      button.addEventListener(eventName, () => keys.delete(key));
    }
  });

  updateScoreboard();
  draw();
})();
