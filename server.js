const crypto = require('node:crypto');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { parse: parseCsv } = require('csv-parse/sync');
const store = require('./lib/store');

const port = Number(process.env.PORT || 3000);
const adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword) {
  throw new Error('Defineix ADMIN_PASSWORD abans d’iniciar l’aplicació de trivial.');
}

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const cookieName = 'trivia_admin';
const cookieSecret = process.env.COOKIE_SECRET || adminPassword;
const cookieSecure = process.env.NODE_ENV === 'production' ? '; Secure' : '';

app.use(express.text({ type: ['text/csv', 'application/vnd.ms-excel'], limit: '1mb' }));
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sign(value) {
  return crypto.createHmac('sha256', cookieSecret).update(value).digest('hex');
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return ['', ''];
    const value = part.slice(separator + 1).trim();
    try {
      return [part.slice(0, separator).trim(), decodeURIComponent(value)];
    } catch {
      return [part.slice(0, separator).trim(), value];
    }
  }).filter(([key]) => key));
}

function isAdminRequest(request) {
  const token = parseCookies(request.headers.cookie)[cookieName];
  if (!token) return false;
  const separator = token.lastIndexOf('.');
  if (separator < 0) return false;
  const value = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const [expires, user] = value.split(':');
  return user === 'admin' && Number(expires) > Date.now() && safeEqual(signature, sign(value));
}

function requireAdmin(request, response, next) {
  if (!isAdminRequest(request)) return response.status(401).json({ error: 'Inicia la sessió per continuar.' });
  next();
}

function sendError(response, error, status = 400) {
  response.status(status).json({ error: error.message || 'La sol·licitud no s’ha pogut completar.' });
}

function parseSessionInput(body, current = {}) {
  const name = String(body.name ?? current.name ?? '').trim();
  const timerEnabled = body.timerEnabled ?? current.timer_enabled ?? false;
  const showPoints = body.showPoints ?? current.show_points ?? true;
  const showPointsBetweenQuestions = body.showPointsBetweenQuestions
    ?? current.show_points_between_questions ?? false;
  const timerSeconds = Number(body.timerSeconds ?? current.timer_seconds ?? 30);
  if (!name || name.length > 100) throw new Error('El nom de la sessió ha de tenir entre 1 i 100 caràcters.');
  if (typeof timerEnabled !== 'boolean' || typeof showPoints !== 'boolean'
    || typeof showPointsBetweenQuestions !== 'boolean') {
    throw new Error('Les opcions de la sessió han d’estar activades o desactivades.');
  }
  if (!Number.isInteger(timerSeconds) || timerSeconds < 5 || timerSeconds > 600) {
    throw new Error('El temporitzador ha de durar entre 5 i 600 segons.');
  }
  return { name, timerEnabled, timerSeconds, showPoints, showPointsBetweenQuestions };
}

function publicState(state, participantId) {
  const ended = state.session.status === 'ended';
  const scoreVisible = ended || (state.session.show_points
    && (Boolean(state.currentQuestion) || state.session.show_points_between_questions));
  return {
    session: state.session,
    currentQuestion: state.currentQuestion && {
      id: state.currentQuestion.id,
      text: state.currentQuestion.text,
      status: state.currentQuestion.status,
      deadline: state.currentQuestion.deadline,
      buzzes: state.currentQuestion.buzzes.map((buzz) => ({
        id: buzz.id,
        participant_id: buzz.participant_id,
        participant_name: buzz.participant_name,
        position: buzz.position,
        status: buzz.status,
        created_at: buzz.created_at,
      })),
    },
    participants: state.participants.map((participant) => ({
      id: participant.id,
      name: participant.name,
      ...(ended ? { score: participant.score } : {}),
    })),
    myScore: scoreVisible
      ? state.participants.find((participant) => participant.id === participantId)?.score ?? null
      : null,
    scoreVisible,
    results: ended ? {
      participants: state.participants,
      questions: state.questions.map((question) => ({
        id: question.id,
        text: question.text,
        status: question.status,
        buzzes: question.buzzes,
      })),
      stats: state.stats,
    } : null,
  };
}

function broadcast(sessionId) {
  const state = store.getState(sessionId);
  if (!state) return;
  io.to('admins').emit('admin:state', { sessionId, state });
  io.in(`session:${state.session.code}`).fetchSockets().then((sockets) => {
    for (const socket of sockets) {
      socket.emit('session:state', publicState(state, socket.data.participantId));
    }
  }).catch((error) => console.error('Unable to broadcast session state:', error));
}

io.use((socket, next) => {
  socket.data.isAdmin = isAdminRequest({ headers: { cookie: socket.handshake.headers.cookie } });
  next();
});

io.on('connection', (socket) => {
  if (socket.data.isAdmin) socket.join('admins');
  socket.on('watchSession', ({ code, participantId } = {}) => {
    const session = store.sessionByCode(code);
    if (!session) return socket.emit('session:error', 'No s’ha trobat la sessió.');
    if (participantId && !store.getState(session.id).participants.some((person) => person.id === participantId)) {
      participantId = null;
    }
    socket.data.participantId = participantId || null;
    socket.join(`session:${session.code}`);
    socket.emit('session:state', publicState(store.getState(session.id), socket.data.participantId));
  });
});

app.get('/api/admin/status', (request, response) => {
  response.json({ authenticated: isAdminRequest(request) });
});

app.post('/api/admin/login', (request, response) => {
  if (!safeEqual(request.body?.password || '', adminPassword)) {
    return response.status(401).json({ error: 'La contrasenya no és correcta.' });
  }
  const value = `${Date.now() + 12 * 60 * 60 * 1000}:admin`;
  response.setHeader('Set-Cookie',
    `${cookieName}=${encodeURIComponent(`${value}.${sign(value)}`)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${cookieSecure}`);
  response.json({ authenticated: true });
});

app.post('/api/admin/logout', (request, response) => {
  response.setHeader('Set-Cookie',
    `${cookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${cookieSecure}`);
  response.json({ authenticated: false });
});

app.get('/api/admin/sessions', requireAdmin, (request, response) => {
  response.json({ sessions: store.listSessions() });
});

app.post('/api/admin/sessions', requireAdmin, (request, response) => {
  try {
    const session = store.createSession(parseSessionInput(request.body));
    response.status(201).json({ session });
  } catch (error) {
    sendError(response, error);
  }
});

app.get('/api/admin/sessions/:id', requireAdmin, (request, response) => {
  const state = store.getState(request.params.id);
  if (!state) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  response.json({ state });
});

app.put('/api/admin/sessions/:id', requireAdmin, (request, response) => {
  try {
    const current = store.sessionById(request.params.id);
    if (!current) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
    if (current.status === 'ended') return sendError(response, new Error('No es poden editar les sessions finalitzades.'));
    const session = store.updateSession(current.id, parseSessionInput(request.body, current));
    broadcast(current.id);
    response.json({ session });
  } catch (error) {
    sendError(response, error);
  }
});

app.delete('/api/admin/sessions/:id', requireAdmin, (request, response) => {
  const deleted = store.deleteSession(request.params.id);
  if (!deleted) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  response.status(204).end();
});

app.get('/api/admin/sessions/:id/qr', requireAdmin, async (request, response) => {
  const session = store.sessionById(request.params.id);
  if (!session) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  const origin = (process.env.PUBLIC_URL || `${request.protocol}://${request.get('host')}`).replace(/\/$/, '');
  const joinUrl = `${origin}/join/${session.code}`;
  try {
    const dataUrl = await QRCode.toDataURL(joinUrl, { width: 280, margin: 2 });
    response.json({ joinUrl, dataUrl });
  } catch (error) {
    sendError(response, error, 500);
  }
});

app.post('/api/admin/sessions/:id/questions', requireAdmin, (request, response) => {
  try {
    const text = String(request.body?.text || '').trim();
    const points = Number(request.body?.points);
    if (!text || text.length > 300) throw new Error('La pregunta ha de tenir entre 1 i 300 caràcters.');
    if (!Number.isInteger(points) || points < 1 || points > 1000) {
      throw new Error('La puntuació ha d’estar entre 1 i 1.000 punts.');
    }
    const question = store.startQuestion(request.params.id, { text, points });
    broadcast(request.params.id);
    response.status(201).json({ question });
  } catch (error) {
    sendError(response, error, error.message === 'No s’ha trobat la sessió.' ? 404 : 400);
  }
});

app.post('/api/admin/sessions/:id/questions/import', requireAdmin, (request, response) => {
  try {
    if (typeof request.body !== 'string') throw new Error('Adjunta un fitxer CSV per importar les preguntes.');
    let records;
    try {
      records = parseCsv(request.body, {
        bom: true,
        columns: (headers) => headers.map((header) => {
          const normalized = header.trim().toLowerCase();
          if (['pregunta', 'enunciat'].includes(normalized)) return 'question';
          if (normalized === 'punts') return 'points';
          return normalized;
        }),
        skip_empty_lines: true,
        trim: true,
      });
    } catch {
      throw new Error('El fitxer CSV no té un format vàlid.');
    }
    if (!records.length || !Object.hasOwn(records[0], 'question')) {
      throw new Error('El CSV ha d’incloure una columna «question» o «pregunta».');
    }
    if (records.length > 200) throw new Error('Pots importar un màxim de 200 preguntes alhora.');
    const questions = records.map((record, index) => {
      const text = String(record.question || '').trim();
      const points = record.points == null || record.points.trim() === '' ? 10 : Number(record.points);
      if (!text || text.length > 300) {
        throw new Error(`La pregunta de la fila ${index + 2} ha de tenir entre 1 i 300 caràcters.`);
      }
      if (!Number.isInteger(points) || points < 1 || points > 1000) {
        throw new Error(`Els punts de la fila ${index + 2} han de ser un nombre enter entre 1 i 1.000.`);
      }
      return { text, points };
    });
    const imported = store.importQuestions(request.params.id, questions);
    response.status(201).json({ importedCount: imported.length });
  } catch (error) {
    sendError(response, error, error.message === 'No s’ha trobat la sessió.' ? 404 : 400);
  }
});

app.post('/api/admin/sessions/:id/queued-questions/:questionId/start', requireAdmin, (request, response) => {
  try {
    const question = store.startQueuedQuestion(request.params.id, request.params.questionId);
    broadcast(request.params.id);
    response.status(201).json({ question });
  } catch (error) {
    sendError(response, error, error.message === 'No s’ha trobat la sessió.' ? 404 : 400);
  }
});

app.post('/api/admin/sessions/:id/questions/:questionId/resolve', requireAdmin, (request, response) => {
  try {
    store.resolveQuestion(request.params.id, request.params.questionId, {
      action: request.body?.action,
      participantId: request.body?.participantId,
    });
    broadcast(request.params.id);
    response.json({ state: store.getState(request.params.id) });
  } catch (error) {
    sendError(response, error);
  }
});

app.post('/api/admin/sessions/:id/end', requireAdmin, (request, response) => {
  const session = store.endSession(request.params.id);
  if (!session) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  broadcast(session.id);
  response.json({ state: store.getState(session.id) });
});

app.get('/api/sessions/:code', (request, response) => {
  const session = store.sessionByCode(request.params.code);
  if (!session) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  const state = store.getState(session.id);
  response.json({
    session: state.session,
    state: publicState(state, request.query.participantId),
  });
});

app.get('/api/sessions/:code/qr', async (request, response) => {
  const session = store.sessionByCode(request.params.code);
  if (!session) return sendError(response, new Error('No s’ha trobat la sessió.'), 404);
  const origin = (process.env.PUBLIC_URL || `${request.protocol}://${request.get('host')}`).replace(/\/$/, '');
  const joinUrl = `${origin}/join/${session.code}`;
  try {
    const dataUrl = await QRCode.toDataURL(joinUrl, { width: 520, margin: 3 });
    response.json({ joinUrl, dataUrl });
  } catch (error) {
    sendError(response, error, 500);
  }
});

app.post('/api/sessions/:code/join', (request, response) => {
  try {
    const name = String(request.body?.name || '').trim();
    if (!name || name.length > 40) throw new Error('El nom ha de tenir entre 1 i 40 caràcters.');
    const participant = store.joinParticipant(request.params.code, name);
    const state = store.getState(participant.session_id);
    response.status(201).json({
      participant: { id: participant.id, name: participant.name },
      state: publicState(state, participant.id),
    });
    broadcast(participant.session_id);
  } catch (error) {
    sendError(response, error, error.message === 'No s’ha trobat la sessió.' ? 404 : 400);
  }
});

app.post('/api/sessions/:code/buzz', (request, response) => {
  try {
    const buzz = store.buzzIn(request.params.code, request.body?.participantId);
    const session = store.sessionByCode(request.params.code);
    broadcast(session.id);
    response.status(201).json({ buzz });
  } catch (error) {
    sendError(response, error);
  }
});

app.get('/join/:code', (request, response) => {
  response.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/display/:code', (request, response) => {
  response.sendFile(path.join(__dirname, 'public', 'display.html'));
});

app.get('/', (request, response) => {
  response.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.use((error, request, response, next) => {
  console.error(error);
  if (response.headersSent) return next(error);
  const status = error.status || 500;
  const message = status === 413
    ? 'El fitxer supera la mida màxima d’1 MB.'
    : status === 400
      ? 'El cos de la sol·licitud no és vàlid.'
      : 'S’ha produït un error inesperat al servidor.';
  response.status(status).json({ error: message });
});

const timer = setInterval(() => {
  for (const sessionId of store.expireDueQuestions()) broadcast(sessionId);
}, 1000);
timer.unref();

server.listen(port, () => {
  console.log(`Trivia session manager listening on http://localhost:${port}`);
});

function shutdown() {
  clearInterval(timer);
  io.close();
  store.db.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
