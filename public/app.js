const app = document.querySelector('#app');
const pathParts = window.location.pathname.split('/').filter(Boolean);
const joinCode = pathParts[0] === 'join' ? pathParts[1]?.toUpperCase() : null;
const socket = io();
let sessions = [];
let selectedId = null;
let adminState = null;
let adminQr = null;
let activeAdminTab = 'configuration';
let participant = null;
let participantState = null;
let joinError = '';
let adminError = '';
let adminNotice = '';
const statusLabels = {
  lobby: 'En espera',
  running: 'En curs',
  ended: 'Finalitzada',
  open: 'Activa',
  resolved: 'Resolta',
  skipped: 'Omesa',
  exhausted: 'Ningú no l’ha encertada',
  timed_out: 'Temps esgotat',
  pending: 'Pendent',
  incorrect: 'Incorrecta',
  correct: 'Correcta',
};

function statusLabel(status) {
  return statusLabels[status] || status;
}

function ordinalPlace(index) {
  return ['1r', '2n', '3r'][index] || `${index + 1}è`;
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (response.status === 204) return null;
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'La sol·licitud no s’ha pogut completar.');
  return body;
}

function timeRemaining(deadline) {
  if (!deadline) return null;
  return Math.max(0, Math.ceil((new Date(deadline).getTime() - Date.now()) / 1000));
}

function loginView(error = '') {
  app.innerHTML = `
    <section class="login-card">
      <div class="brand-mark">Q</div>
      <p class="eyebrow">PANELL DE CONTROL</p>
      <h1>Nit de trivial</h1>
      <p class="muted">Inicia la sessió per gestionar els teus concursos.</p>
      ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
      <form id="login-form" class="stack">
        <label>Contrasenya d’administració<input name="password" type="password" autocomplete="current-password" required autofocus></label>
        <button class="button primary" type="submit">Inicia la sessió</button>
      </form>
    </section>`;
  document.querySelector('#login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get('password');
    try {
      await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password }) });
      socket.disconnect();
      socket.connect();
      await loadAdmin();
    } catch (requestError) {
      loginView(requestError.message);
    }
  });
}

function checked(value) {
  return value ? 'checked' : '';
}

function sessionOptions(session = {}) {
  return `
    <label class="field">Nom de la sessió
      <input name="name" maxlength="100" required value="${escapeHtml(session.name || '')}" placeholder="Trivial de divendres">
    </label>
    <div class="option-grid">
      <label class="check-row"><input type="checkbox" name="timerEnabled" ${checked(session.timer_enabled)}> Activa el temporitzador de preguntes</label>
      <label class="field">Durada del temporitzador (segons)
        <input name="timerSeconds" type="number" min="5" max="600" value="${session.timer_seconds || 30}">
      </label>
      <label class="check-row"><input type="checkbox" name="showPoints" ${checked(session.show_points ?? true)}><span class="check-copy"><strong>Mostra els punts mentre hi ha una pregunta</strong><small>Cada participant veu la seva puntuació mentre la pregunta és activa.</small></span></label>
      <label class="check-row"><input type="checkbox" name="showPointsBetweenQuestions" ${checked(session.show_points_between_questions)}><span class="check-copy"><strong>Mostra també els punts entre preguntes</strong><small>Mantén les puntuacions visibles entre preguntes. Cal activar l’opció anterior.</small></span></label>
    </div>`;
}

function sessionFormValues(form) {
  const data = new FormData(form);
  return {
    name: data.get('name'),
    timerEnabled: data.has('timerEnabled'),
    timerSeconds: Number(data.get('timerSeconds')),
    showPoints: data.has('showPoints'),
    showPointsBetweenQuestions: data.has('showPointsBetweenQuestions'),
  };
}

async function loadAdmin() {
  const status = await api('/api/admin/status');
  if (!status.authenticated) return loginView();
  try {
    const result = await api('/api/admin/sessions');
    sessions = result.sessions;
    renderAdmin();
    if (selectedId) await selectSession(selectedId);
  } catch (error) {
    adminError = error.message;
    renderAdmin();
  }
}

function renderAdmin() {
  app.innerHTML = `
    <div class="admin-shell">
      <header class="topbar">
        <a class="brand" href="/"><span class="brand-mark small">Q</span> Nit de trivial</a>
        <div class="top-actions"><span class="host-label">PANELL DE CONTROL</span><button id="logout" class="button quiet">Tanca la sessió</button></div>
      </header>
      <div class="admin-layout">
        <aside class="sidebar">
          <div class="sidebar-heading"><div><p class="eyebrow">ELS TEUS CONCURSOS</p><h2>Sessions</h2></div><span class="count-pill">${sessions.length}</span></div>
          <div class="session-list">
            ${sessions.length ? sessions.map((session) => `
              <button class="session-item ${session.id === selectedId ? 'selected' : ''}" data-session="${escapeHtml(session.id)}">
                <span class="session-dot ${session.status === 'ended' ? 'ended' : ''}"></span>
                <span class="session-item-copy"><strong>${escapeHtml(session.name)}</strong><small>${escapeHtml(statusLabel(session.status))} · ${session.participant_count} ${session.participant_count === 1 ? 'participant' : 'participants'}</small></span>
                <span class="item-code">${escapeHtml(session.code)}</span>
              </button>`).join('') : '<p class="empty-note">Encara no tens cap sessió. Crea el teu primer concurs.</p>'}
          </div>
          <section class="create-card">
            <p class="eyebrow">SESSIÓ NOVA</p>
            <form id="create-form" class="stack compact">
              ${sessionOptions()}
              <button class="button primary" type="submit">Crea la sessió</button>
            </form>
          </section>
        </aside>
        <section class="workspace">
          ${adminError ? `<p class="error banner">${escapeHtml(adminError)}</p>` : ''}
          ${adminNotice ? `<p class="success-note">${escapeHtml(adminNotice)}</p>` : ''}
          ${adminState ? renderAdminSession(adminState, adminQr) : `
            <div class="welcome-card"><div class="welcome-illustration">✦</div><p class="eyebrow">COMENCEM</p><h1>Prepara el teu proper trivial.</h1><p class="muted">Crea una sessió, comparteix-ne el codi QR i deixa que el polsador decideixi qui respon.</p></div>`}
        </section>
      </div>
    </div>`;

  document.querySelector('#logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' });
    socket.disconnect();
    socket.connect();
    selectedId = null;
    adminState = null;
    loginView();
  });
  document.querySelectorAll('[data-session]').forEach((button) => {
    button.addEventListener('click', () => selectSession(button.dataset.session));
  });
  document.querySelector('#create-form').addEventListener('submit', createSession);
  bindAdminSession();
}

function renderAdminSession(state, qr) {
  const session = state.session;
  const ended = session.status === 'ended';
  return `
    <div class="session-header">
      <div><p class="eyebrow">${ended ? 'SESSIÓ FINALITZADA' : 'SESSIÓ EN DIRECTE'}</p><h1>${escapeHtml(session.name)}</h1>
        <div class="session-meta"><span class="status-chip ${ended ? 'ended' : ''}">${escapeHtml(statusLabel(session.status))}</span><span>Codi per entrar-hi <strong>${escapeHtml(session.code)}</strong></span></div>
      </div>
    </div>
    <nav class="session-tabs" role="tablist" aria-label="Seccions de la sessió">
      ${[
        ['configuration', 'Configuració'],
        ['questions', 'Preguntes'],
        ['results', 'Resultats'],
      ].map(([tab, label]) => `<button type="button" class="session-tab ${activeAdminTab === tab ? 'active' : ''}" role="tab" aria-selected="${activeAdminTab === tab}" data-admin-tab="${tab}">${label}</button>`).join('')}
    </nav>
    <div class="tab-content" role="tabpanel" aria-label="${activeAdminTab === 'configuration' ? 'Configuració' : activeAdminTab === 'questions' ? 'Preguntes' : 'Resultats'}">
      ${activeAdminTab === 'configuration' ? renderConfigurationTab(state, qr) : ''}
      ${activeAdminTab === 'questions' ? renderQuestionsTab(state) : ''}
      ${activeAdminTab === 'results' ? renderResultsTab(state) : ''}
    </div>`;
}

function renderConfigurationTab(state, qr) {
  const session = state.session;
  const ended = session.status === 'ended';
  return `<div class="dashboard-grid configuration-grid">
    <div class="main-column">
      ${!ended ? `<section class="panel">
        <div class="panel-title"><div><p class="eyebrow">CONFIGURACIÓ DE LA SESSIÓ</p><h2>Opcions</h2></div></div>
        <form id="edit-form" class="settings-form">
          ${sessionOptions(session)}
          <button class="button secondary" type="submit">Desa les opcions</button>
        </form>
      </section>` : ''}
      <section class="panel edit-danger"><div><strong>Elimina la sessió</strong><p>S’eliminaran la sessió i totes les dades. Aquesta acció no es pot desfer.</p></div><button id="delete-session" class="button danger-outline">Elimina</button></section>
    </div>
    <aside class="side-column">
      <section class="panel qr-panel">
        <p class="eyebrow">UNEIX-TE A LA SESSIÓ</p><h2>Escaneja per jugar</h2>
        ${qr ? `<img class="qr-code" src="${qr.dataUrl}" alt="Codi QR per unir-se a ${escapeHtml(session.name)}"><a class="join-link" href="${escapeHtml(qr.joinUrl)}" target="_blank" rel="noreferrer">${escapeHtml(qr.joinUrl)}</a>` : '<div class="qr-placeholder">S’està carregant el codi QR…</div>'}
        <div class="code-box"><span>CODI DE LA SESSIÓ</span><strong>${escapeHtml(session.code)}</strong></div>
        <a class="button primary display-link" href="/display/${encodeURIComponent(session.code)}" target="_blank" rel="noopener">Obre la pantalla de presentació</a>
      </section>
      ${!ended ? `<section class="panel session-actions"><p class="eyebrow">ACCIONS DE LA SESSIÓ</p><p class="muted">Quan hagis acabat el concurs, finalitza’l per mostrar els resultats als participants.</p><button id="end-session" class="button danger-outline">Finalitza la sessió</button></section>` : ''}
    </aside>
  </div>`;
}

function renderQuestionsTab(state) {
  return `<div class="questions-tab">
    ${renderQuestionBank(state)}
    ${state.session.status === 'ended'
      ? '<section class="panel"><p class="eyebrow">SESSIÓ FINALITZADA</p><h2>Les preguntes ja no es poden iniciar.</h2><p class="muted">Consulta les respostes i els punts atorgats a la pestanya de resultats.</p></section>'
      : renderQuestionControl(state)}
  </div>`;
}

function renderQuestionBank(state) {
  const question = state.currentQuestion;
  const ended = state.session.status === 'ended';
  return `<section class="panel">
    <div class="panel-title"><div><p class="eyebrow">BANC DE PREGUNTES</p><h2>Importa preguntes d’un fitxer</h2></div><span class="count-pill">${state.queuedQuestions.length}</span></div>
    ${!ended ? `<p class="muted import-help">Selecciona un CSV amb les capçaleres «question» i «points» (també s’accepten «pregunta» i «punts»). Si omets els punts, se n’assignaran 10. Màxim 200 preguntes per fitxer.</p>
    <form id="import-form" class="import-form">
      <label class="field">Fitxer CSV<input name="file" type="file" accept=".csv,text/csv,application/vnd.ms-excel" required></label>
      <div class="import-actions"><button class="button secondary" type="submit">Importa preguntes</button><a class="text-button template-link" href="/questions-template.csv" download>Descarrega una plantilla</a><a class="text-button template-link" href="/example-questions.csv" download>Descarrega un CSV d’exemple</a></div>
    </form>` : ''}
    ${state.queuedQuestions.length ? `<div class="question-queue">${state.queuedQuestions.map((queued) => `
      <div class="queued-question"><div><strong>${escapeHtml(queued.text)}</strong><small>${queued.points} ${queued.points === 1 ? 'punt' : 'punts'}</small></div><button class="button primary" data-queued="${escapeHtml(queued.id)}" ${question || ended ? 'disabled' : ''}>Inicia</button></div>`).join('')}</div>` : '<p class="muted queue-empty">Encara no hi ha preguntes a la cua.</p>'}
  </section>`;
}

function renderQuestionControl(state) {
  const question = state.currentQuestion;
  const activeBuzz = question?.buzzes.find((buzz) => buzz.status === 'pending');
  return `<section class="panel">
    <div class="panel-title"><div><p class="eyebrow">CONTROL DE LA PREGUNTA</p><h2>${question ? 'Pregunta en curs' : 'Inicia una pregunta'}</h2></div>
      ${question ? `<span class="timer-chip" data-deadline="${escapeHtml(question.deadline || '')}">${question.deadline ? `${timeRemaining(question.deadline)} s` : 'ACTIVA'}</span>` : ''}
    </div>
    ${question ? `
      <div class="current-question"><p>${escapeHtml(question.text)}</p><span>${question.points} ${question.points === 1 ? 'punt' : 'punts'} · ${question.buzzes.length} ${question.buzzes.length === 1 ? 'intent de resposta' : 'intents de resposta'}</span></div>
      ${activeBuzz ? `<div class="buzz-callout"><span class="buzz-position">#${activeBuzz.position}</span><div><small>PRIMER A RESPONDRE</small><strong>${escapeHtml(activeBuzz.participant_name)}</strong></div>
        <div class="buzz-actions"><button class="button success" data-action="correct" data-participant="${escapeHtml(activeBuzz.participant_id)}">Correcte +${question.points}</button><button class="button danger-outline" data-action="incorrect" data-participant="${escapeHtml(activeBuzz.participant_id)}">Incorrecte</button></div></div>` : '<p class="muted inline-note">Esperant que algú premi el botó…</p>'}
      ${!question.buzzes.length ? `<button class="text-button" data-action="skip">Omet la pregunta</button>` : ''}
    ` : `
      <form id="question-form" class="question-form">
        <label class="field">Enunciat de la pregunta<input name="text" maxlength="300" required placeholder="Escriu la pregunta d’aquesta ronda"></label>
        <label class="field points-field">Punts<input name="points" type="number" min="1" max="1000" value="10" required></label>
        <button class="button primary" type="submit">Comença la pregunta</button>
      </form>
    `}
  </section>`;
}

function renderResultsTab(state) {
  return `<div class="results-tab">
    ${state.session.status === 'ended'
      ? renderResults(state)
      : `<section class="panel results-panel"><div class="panel-title"><div><p class="eyebrow">RESULTATS EN DIRECTE</p><h2>Resum del concurs</h2></div></div>
        ${renderQuestionHistory(state.questions)}</section>`}
    <div class="dashboard-grid results-layout">
      <div class="main-column">${renderLeaderboard(state)}</div>
      <aside class="side-column">${renderStats(state)}</aside>
    </div>
  </div>`;
}

function renderLeaderboard(state) {
  return `<section class="panel">
    <div class="panel-title"><div><p class="eyebrow">CLASSIFICACIÓ</p><h2>Participants <span class="subtle-count">${state.stats.participantCount}</span></h2></div></div>
    ${state.participants.length ? `<div class="table-wrap"><table><thead><tr><th>Posició</th><th>Participant</th><th>Punts</th></tr></thead><tbody>${state.participants.map((player, index) => `
      <tr><td><span class="rank ${index === 0 ? 'top-rank' : ''}">${index + 1}</span></td><td>${escapeHtml(player.name)}</td><td class="points-cell">${player.score}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted inline-note">Les persones que s’hi uneixin apareixeran aquí.</p>'}
  </section>`;
}

function renderStats(state) {
  return `<section class="panel stats-panel"><p class="eyebrow">ESTADÍSTIQUES</p><div class="stat"><strong>${state.stats.questionCount}</strong><span>${state.stats.questionCount === 1 ? 'pregunta' : 'preguntes'}</span></div><div class="stat"><strong>${state.stats.totalBuzzes}</strong><span>${state.stats.totalBuzzes === 1 ? 'intent de resposta' : 'intents de resposta'}</span></div><div class="stat"><strong>${state.stats.correctCount}</strong><span>${state.stats.correctCount === 1 ? 'resposta correcta' : 'respostes correctes'}</span></div><div class="stat"><strong>${state.stats.averageScore}</strong><span>mitjana de punts</span></div></section>`;
}

function renderResults(state) {
  return `<section class="panel results-panel"><div class="panel-title"><div><p class="eyebrow">RESULTATS FINALS</p><h2>Resum del concurs</h2></div></div>
    ${state.participants.length ? `<div class="podium">${state.participants.slice(0, 3).map((player, index) => `<div class="podium-player place-${index + 1}"><span>${ordinalPlace(index)} lloc</span><strong>${escapeHtml(player.name)}</strong><b>${player.score} punts</b></div>`).join('')}</div>` : '<p class="muted">No s’hi ha unit cap participant.</p>'}
    <div class="history-wrap"><p class="eyebrow">HISTORIAL DE PREGUNTES</p>${renderQuestionHistory(state.questions)}</div>
  </section>`;
}

function renderQuestionHistory(questions) {
  const completedQuestions = questions.filter((question) => question.status !== 'open').slice().reverse();
  if (!completedQuestions.length) return '<p class="muted inline-note">Les preguntes completades apareixeran aquí.</p>';
  return `<div class="question-history-list">${completedQuestions.map((question) => {
    const winner = question.buzzes.find((buzz) => buzz.status === 'correct');
    let outcome = 'No s’han atorgat punts';
    if (winner) {
      outcome = `Encertada per ${escapeHtml(winner.participant_name)}`;
    } else if (question.status === 'skipped' || (question.status === 'timed_out' && !question.buzzes.length)) {
      outcome = 'No s’ha respost';
    } else if (question.status === 'exhausted' || question.status === 'timed_out') {
      outcome = 'Ningú no l’ha encertada';
    }
    return `<article class="question-history-entry">
      <div class="history-entry-heading"><span class="history-status ${escapeHtml(question.status)}">${escapeHtml(statusLabel(question.status))}</span><strong>${escapeHtml(question.text)}</strong></div>
      <div class="history-outcome ${winner ? 'awarded' : ''}"><span>${outcome}</span><b>${winner ? `+${question.points}` : '0'} ${winner && question.points === 1 ? 'punt' : 'punts'}</b></div>
      ${question.buzzes.length ? `<p class="history-attempts"><strong>Respostes intentades:</strong> ${question.buzzes.map((buzz) => `${escapeHtml(buzz.participant_name)} (${escapeHtml(statusLabel(buzz.status).toLowerCase())})`).join(', ')}</p>` : ''}
    </article>`;
  }).join('')}</div>`;
}

async function createSession(event) {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    const result = await api('/api/admin/sessions', {
      method: 'POST',
      body: JSON.stringify(sessionFormValues(form)),
    });
    form.reset();
    await refreshSessions();
    await selectSession(result.session.id);
  } catch (error) {
    adminError = error.message;
    renderAdmin();
  }
}

async function refreshSessions() {
  const result = await api('/api/admin/sessions');
  sessions = result.sessions;
}

async function selectSession(id) {
  if (selectedId !== id) activeAdminTab = 'configuration';
  selectedId = id;
  adminNotice = '';
  try {
    const [result, qr] = await Promise.all([
      api(`/api/admin/sessions/${encodeURIComponent(id)}`),
      api(`/api/admin/sessions/${encodeURIComponent(id)}/qr`),
    ]);
    adminState = result.state;
    adminQr = qr;
    adminError = '';
  } catch (error) {
    adminError = error.message;
  }
  renderAdmin();
}

async function refreshSelected() {
  const result = await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}`);
  adminState = result.state;
  await refreshSessions();
  renderAdmin();
}

function bindAdminSession() {
  if (!adminState) return;
  document.querySelectorAll('[data-admin-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      activeAdminTab = button.dataset.adminTab;
      renderAdmin();
    });
  });
  const editForm = document.querySelector('#edit-form');
  if (editForm) editForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}`, {
        method: 'PUT',
        body: JSON.stringify(sessionFormValues(editForm)),
      });
      await refreshSessions();
      await selectSession(selectedId);
    } catch (error) {
      adminError = error.message;
      renderAdmin();
    }
  });
  const questionForm = document.querySelector('#question-form');
  if (questionForm) questionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = new FormData(questionForm);
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}/questions`, {
        method: 'POST',
        body: JSON.stringify({ text: data.get('text'), points: Number(data.get('points')) }),
      });
      await refreshSelected();
    } catch (error) {
      adminError = error.message;
      renderAdmin();
    }
  });
  const importForm = document.querySelector('#import-form');
  if (importForm) importForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = new FormData(importForm).get('file');
    if (!(file instanceof File) || !file.size) {
      adminError = 'Selecciona un fitxer CSV que contingui preguntes.';
      renderAdmin();
      return;
    }
    try {
      const result = await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}/questions/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/csv' },
        body: await file.text(),
      });
      adminError = '';
      adminNotice = `S’han importat ${result.importedCount} preguntes a la cua.`;
      await refreshSelected();
    } catch (error) {
      adminError = error.message;
      renderAdmin();
    }
  });
  document.querySelectorAll('[data-queued]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}/queued-questions/${encodeURIComponent(button.dataset.queued)}/start`, {
          method: 'POST',
        });
        await refreshSelected();
      } catch (error) {
        adminError = error.message;
        renderAdmin();
      }
    });
  });
  document.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', async () => {
      const questionId = adminState.currentQuestion.id;
      try {
        const result = await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}/questions/${encodeURIComponent(questionId)}/resolve`, {
          method: 'POST',
          body: JSON.stringify({
            action: button.dataset.action,
            participantId: button.dataset.participant,
          }),
        });
        adminState = result.state;
        await refreshSessions();
        renderAdmin();
      } catch (error) {
        adminError = error.message;
        renderAdmin();
      }
    });
  });
  const endButton = document.querySelector('#end-session');
  if (endButton) endButton.addEventListener('click', async () => {
    if (!window.confirm('Vols finalitzar la sessió i mostrar els resultats finals als participants?')) return;
    try {
      const result = await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}/end`, { method: 'POST' });
      adminState = result.state;
      await refreshSessions();
      renderAdmin();
    } catch (error) {
      adminError = error.message;
      renderAdmin();
    }
  });
  const deleteButton = document.querySelector('#delete-session');
  if (deleteButton) deleteButton.addEventListener('click', async () => {
    if (!window.confirm('Vols eliminar aquesta sessió i totes les seves dades? Aquesta acció no es pot desfer.')) return;
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(selectedId)}`, { method: 'DELETE' });
      selectedId = null;
      adminState = null;
      adminNotice = '';
      await refreshSessions();
      renderAdmin();
    } catch (error) {
      adminError = error.message;
      renderAdmin();
    }
  });
  updateCountdown();
}

async function loadParticipantPage() {
  if (!joinCode) return loginOrAdmin();
  try {
    const result = await api(`/api/sessions/${encodeURIComponent(joinCode)}`);
    const participantId = localStorage.getItem(`trivia:${joinCode}:participant`);
    if (participantId) {
      const state = await api(`/api/sessions/${encodeURIComponent(joinCode)}?participantId=${encodeURIComponent(participantId)}`);
      participant = { id: participantId, name: localStorage.getItem(`trivia:${joinCode}:name`) || '' };
      participantState = state.state;
      watchParticipant();
      renderParticipant();
    } else if (result.session.status === 'ended') {
      participant = { id: null, name: '' };
      participantState = result.state;
      renderParticipant();
    } else {
      participantState = result.session;
      renderParticipantJoin(false);
    }
  } catch (error) {
    app.innerHTML = `<section class="login-card"><div class="brand-mark">Q</div><p class="eyebrow">UNEIX-TE AL CONCURS</p><h1>No s’ha trobat la sessió</h1><p class="muted">${escapeHtml(error.message)}</p><a class="button secondary link-button" href="/">Torna al panell de control</a></section>`;
  }
}

async function loginOrAdmin() {
  try {
    const status = await api('/api/admin/status');
    if (status.authenticated) await loadAdmin();
    else loginView();
  } catch (error) {
    loginView(error.message);
  }
}

function renderParticipantJoin(joined) {
  if (joined) {
    watchParticipant();
    return renderParticipant();
  }
  const ended = participantState.status === 'ended';
  app.innerHTML = `
    <section class="join-card">
      <div class="brand-mark">Q</div>
      <p class="eyebrow">T’HAN CONVIDAT</p>
      <h1>${escapeHtml(participantState.name)}</h1>
      <p class="muted">${ended ? 'Aquest concurs ja ha finalitzat.' : 'Escriu el teu nom per unir-te al concurs.'}</p>
      ${joinError ? `<p class="error">${escapeHtml(joinError)}</p>` : ''}
      ${ended ? '<p class="muted">Demana els resultats finals a qui organitza el concurs.</p>' : `<form id="join-form" class="stack"><label>El teu nom<input name="name" maxlength="40" autocomplete="name" required autofocus placeholder="Com et dius?"></label><button class="button primary" type="submit">Uneix-m’hi</button></form>`}
      <p class="join-code">CODI DE LA SESSIÓ · ${escapeHtml(participantState.code)}</p>
    </section>`;
  const form = document.querySelector('#join-form');
  if (form) form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = new FormData(form).get('name');
    try {
      const result = await api(`/api/sessions/${encodeURIComponent(joinCode)}/join`, {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      participant = result.participant;
      localStorage.setItem(`trivia:${joinCode}:participant`, participant.id);
      localStorage.setItem(`trivia:${joinCode}:name`, participant.name);
      participantState = result.state;
      watchParticipant();
      renderParticipant();
    } catch (error) {
      joinError = error.message;
      renderParticipantJoin(false);
    }
  });
}

function watchParticipant() {
  if (participant) socket.emit('watchSession', { code: joinCode, participantId: participant.id });
}

function renderParticipant() {
  if (!participantState) return;
  const state = participantState;
  const ended = state.session.status === 'ended';
  const question = state.currentQuestion;
  const myBuzz = question?.buzzes.find((buzz) => buzz.participant_id === participant?.id);
  const hasPending = question?.buzzes.some((buzz) => buzz.status === 'pending');
  app.innerHTML = `
    <div class="player-shell">
      <header class="player-header"><a class="brand" href="#"><span class="brand-mark small">Q</span> Nit de trivial</a><span class="player-name">${escapeHtml(participant.name)}</span></header>
      <main class="player-main">
        <div class="player-session"><p class="eyebrow">${ended ? 'CONCURS FINALITZAT' : 'ESTÀS JUGANT'}</p><h1>${escapeHtml(state.session.name)}</h1><span class="status-chip ${ended ? 'ended' : ''}">${escapeHtml(statusLabel(state.session.status))}</span></div>
        ${ended ? renderPlayerResults(state.results) : `
          <section class="player-stage">
            ${question ? `<p class="eyebrow">${question.deadline ? `TEMPS RESTANT · ${timeRemaining(question.deadline)} s` : 'PREGUNTA ACTIVA'}</p><h2>${escapeHtml(question.text)}</h2>` : `<div class="waiting-icon">✦</div><h2>Ja hi ets!</h2><p class="muted">${state.session.status === 'lobby' ? 'La persona que presenta començarà aviat.' : 'Esperant la pregunta següent…'}</p>`}
            ${joinError ? `<p class="error">${escapeHtml(joinError)}</p>` : ''}
            ${question ? `<button id="buzz-button" class="buzz-button ${myBuzz ? 'buzzed' : ''}" ${myBuzz || hasPending || timeRemaining(question.deadline) === 0 ? 'disabled' : ''}><span class="buzz-icon">✦</span><strong>${myBuzz ? (myBuzz.status === 'incorrect' ? 'TORNA-HI A LA PREGUNTA SEGÜENT' : 'JA HAS POLSAT!') : hasPending ? 'ESPERA EL TEU TORN' : 'PREM PER RESPONDRE'}</strong><small>${myBuzz ? 'La persona que presenta està valorant la resposta' : 'Prem el botó quan sàpigues la resposta'}</small></button>` : ''}
            ${state.scoreVisible && state.myScore !== null ? `<div class="my-score"><span>ELS TEUS PUNTS</span><strong>${state.myScore}</strong></div>` : ''}
            ${question?.buzzes.length ? `<div class="buzz-order"><span>TORN DE RESPOSTA</span>${question.buzzes.map((buzz) => `<span class="buzz-player ${buzz.participant_id === participant.id ? 'self' : ''}">#${buzz.position} ${escapeHtml(buzz.participant_name)} · ${escapeHtml(statusLabel(buzz.status))}</span>`).join('')}</div>` : ''}
          </section>`}
      </main>
    </div>`;
  const buzzButton = document.querySelector('#buzz-button');
  if (buzzButton) buzzButton.addEventListener('click', async () => {
    buzzButton.disabled = true;
    try {
      await api(`/api/sessions/${encodeURIComponent(joinCode)}/buzz`, {
        method: 'POST',
        body: JSON.stringify({ participantId: participant.id }),
      });
      const result = await api(`/api/sessions/${encodeURIComponent(joinCode)}?participantId=${encodeURIComponent(participant.id)}`);
      participantState = result.state;
      renderParticipant();
    } catch (error) {
      joinError = error.message;
      renderParticipant();
    }
  });
  updateCountdown();
}

function renderPlayerResults(results) {
  return `<section class="player-results"><p class="eyebrow">CLASSIFICACIÓ FINAL</p><h2>Molt bona feina!</h2>
    ${results.participants.map((player, index) => `<div class="player-result-row ${player.id === participant.id ? 'self' : ''}"><span class="rank ${index === 0 ? 'top-rank' : ''}">${index + 1}</span><strong>${escapeHtml(player.name)}${player.id === participant.id ? ' · tu' : ''}</strong><b>${player.score} punts</b></div>`).join('') || '<p class="muted">No s’ha unit ningú al concurs.</p>'}
    <div class="final-stats"><span>${results.stats.questionCount} ${results.stats.questionCount === 1 ? 'pregunta' : 'preguntes'}</span><span>${results.stats.totalBuzzes} ${results.stats.totalBuzzes === 1 ? 'intent' : 'intents'}</span><span>${results.stats.correctCount} ${results.stats.correctCount === 1 ? 'resposta correcta' : 'respostes correctes'}</span></div></section>`;
}

function updateCountdown() {
  const chip = document.querySelector('[data-deadline]');
  if (chip && chip.dataset.deadline) {
    const seconds = timeRemaining(chip.dataset.deadline);
    chip.textContent = `${seconds} s`;
    if (seconds > 0) setTimeout(updateCountdown, 1000);
  }
  const playerTimer = document.querySelector('.player-stage .eyebrow');
  if (playerTimer && participantState?.currentQuestion?.deadline) {
    const seconds = timeRemaining(participantState.currentQuestion.deadline);
    playerTimer.textContent = `TEMPS RESTANT · ${seconds} s`;
    if (seconds > 0) setTimeout(updateCountdown, 1000);
    if (seconds === 0) {
      const button = document.querySelector('#buzz-button');
      if (button) button.disabled = true;
    }
  }
}

socket.on('session:state', (state) => {
  if (!joinCode || !participant) return;
  joinError = '';
  participantState = state;
  renderParticipant();
});
socket.on('session:error', (message) => {
  joinError = message;
});
socket.on('admin:state', ({ sessionId, state }) => {
  if (!selectedId || sessionId !== selectedId) return;
  adminState = state;
  const item = sessions.find((session) => session.id === selectedId);
  if (item) {
    item.status = state.session.status;
    item.participant_count = state.stats.participantCount;
  }
  renderAdmin();
});
socket.on('connect', () => {
  if (participant && joinCode) watchParticipant();
});

if (joinCode) loadParticipantPage();
else loginOrAdmin();
