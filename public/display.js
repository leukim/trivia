const screen = document.querySelector('#presentation');
const code = window.location.pathname.split('/').filter(Boolean)[1]?.toUpperCase();
const socket = io();
let sessionState = null;
let joinQr = null;

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function timeRemaining(deadline) {
  if (!deadline) return null;
  return Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000));
}

async function getJson(url) {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'No s’ha pogut carregar la sessió.');
  return body;
}

async function loadDisplay() {
  try {
    const [session, qr] = await Promise.all([
      getJson(`/api/sessions/${encodeURIComponent(code)}`),
      getJson(`/api/sessions/${encodeURIComponent(code)}/qr`),
    ]);
    sessionState = session.state;
    joinQr = qr;
    render();
  } catch (error) {
    screen.innerHTML = `<section class="display-error"><p class="display-eyebrow">PANTALLA DE PRESENTACIÓ</p><h1>No s’ha pogut carregar la sessió</h1><p>${escapeHtml(error.message)}</p></section>`;
  }
}

function render() {
  if (!sessionState) return;
  const { session, currentQuestion, results } = sessionState;
  if (session.status === 'ended') {
    renderResults(session, results);
  } else if (currentQuestion) {
    renderQuestion(session, currentQuestion);
  } else {
    renderJoin(session);
  }
}

function renderJoin(session) {
  screen.innerHTML = `
    <div class="presentation-shell idle-screen">
      <header class="presentation-header"><span class="presentation-brand"><span class="brand-mark">Q</span> Nit de trivial</span><span class="session-label">${escapeHtml(session.name)}</span></header>
      <main class="join-presentation">
        <div class="join-copy"><p class="display-eyebrow">PREPARATS PER JUGAR?</p><h1>Uneix-te al concurs</h1><p>${session.status === 'lobby' ? 'Escaneja el codi QR amb el mòbil per participar.' : 'La pregunta següent començarà aviat. Escaneja el codi QR per unir-t’hi.'}</p><div class="display-code"><span>CODI DE LA SESSIÓ</span><strong>${escapeHtml(session.code)}</strong></div></div>
        ${joinQr ? `<div class="join-qr-card"><img src="${joinQr.dataUrl}" alt="Codi QR per unir-se al concurs"><span>Escaneja per jugar</span></div>` : '<div class="join-qr-card qr-loading">S’està carregant el codi QR…</div>'}
      </main>
      <footer class="presentation-footer">Obre la càmera del mòbil i apunta al codi QR</footer>
    </div>`;
}

function renderQuestion(session, question) {
  const pendingBuzz = question.buzzes.find((buzz) => buzz.status === 'pending');
  const previousIncorrect = question.buzzes.some((buzz) => buzz.status === 'incorrect');
  screen.innerHTML = `
    <div class="presentation-shell question-screen">
      <header class="presentation-header"><span class="presentation-brand"><span class="brand-mark">Q</span> Nit de trivial</span><span class="session-label">${escapeHtml(session.name)}</span></header>
      <main class="question-presentation">
        <p class="display-eyebrow">PREGUNTA</p>
        <h1>${escapeHtml(question.text)}</h1>
        ${question.deadline ? `<div class="display-timer" data-deadline="${escapeHtml(question.deadline)}">${timeRemaining(question.deadline)} s</div>` : ''}
        <section class="answer-status ${pendingBuzz ? 'answer-ready' : ''}">
          ${pendingBuzz
            ? `<span>ARA RESPON</span><strong>${escapeHtml(pendingBuzz.participant_name)}</strong>`
            : `<span>${previousIncorrect ? 'RESPOSTA INCORRECTA' : 'QUI SERÀ EL PRIMER A RESPONDRE?'}</span><strong>${previousIncorrect ? 'La resta de participants ja pot prémer el botó' : 'Prem el botó al mòbil quan sàpigues la resposta'}</strong>`}
        </section>
      </main>
      <footer class="presentation-footer">${escapeHtml(session.code)} · Prem el botó de resposta al teu mòbil</footer>
    </div>`;
  updateTimer();
}

function renderResults(session, results) {
  const participants = results?.participants || [];
  screen.innerHTML = `
    <div class="presentation-shell results-screen">
      <header class="presentation-header"><span class="presentation-brand"><span class="brand-mark">Q</span> Nit de trivial</span><span class="session-label">${escapeHtml(session.name)}</span></header>
      <main class="final-presentation"><p class="display-eyebrow">CONCURS FINALITZAT</p><h1>Classificació final</h1>
        ${participants.length ? `<div class="final-leaderboard">${participants.map((participant, index) => `<div class="final-player"><span class="final-rank">${index + 1}</span><strong>${escapeHtml(participant.name)}</strong><b>${participant.score} punts</b></div>`).join('')}</div>` : '<p>La sessió ha acabat sense participants.</p>'}
      </main>
      <footer class="presentation-footer">${results?.stats.questionCount || 0} preguntes · Moltes gràcies per jugar!</footer>
    </div>`;
}

function updateTimer() {
  const timer = document.querySelector('[data-deadline]');
  if (!timer) return;
  const seconds = timeRemaining(timer.dataset.deadline);
  timer.textContent = `${seconds} s`;
  if (seconds > 0) setTimeout(updateTimer, 1000);
}

function watchSession() {
  if (code) socket.emit('watchSession', { code });
}

socket.on('connect', watchSession);
socket.on('session:state', (state) => {
  sessionState = state;
  render();
});
socket.on('session:error', (message) => {
  screen.innerHTML = `<section class="display-error"><p class="display-eyebrow">PANTALLA DE PRESENTACIÓ</p><h1>${escapeHtml(message)}</h1></section>`;
});

loadDisplay();
