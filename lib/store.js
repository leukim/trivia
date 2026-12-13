const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const databasePath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'trivia.sqlite');
fs.mkdirSync(path.dirname(databasePath), { recursive: true });

const db = new DatabaseSync(databasePath);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    timer_enabled INTEGER NOT NULL DEFAULT 0,
    timer_seconds INTEGER NOT NULL DEFAULT 30,
    show_points INTEGER NOT NULL DEFAULT 1,
    show_points_between_questions INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'lobby',
    created_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE TABLE IF NOT EXISTS participants (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0,
    joined_at TEXT NOT NULL,
    UNIQUE(session_id, name)
  );
  CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    points INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    deadline TEXT,
    resolved_at TEXT
  );
  CREATE TABLE IF NOT EXISTS question_bank (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    points INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    created_at TEXT NOT NULL,
    used_at TEXT,
    question_id TEXT REFERENCES questions(id) ON DELETE SET NULL
  );
  CREATE TABLE IF NOT EXISTS buzzes (
    id TEXT PRIMARY KEY,
    question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    UNIQUE(question_id, participant_id),
    UNIQUE(question_id, position)
  );
`);

function now() {
  return new Date().toISOString();
}

function transaction(callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function sessionById(id) {
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

function sessionByCode(code) {
  return db.prepare('SELECT * FROM sessions WHERE code = ?').get(String(code || '').toUpperCase());
}

function mapSession(session) {
  if (!session) return null;
  return {
    ...session,
    timer_enabled: Boolean(session.timer_enabled),
    show_points: Boolean(session.show_points),
    show_points_between_questions: Boolean(session.show_points_between_questions),
  };
}

function questionWithBuzzes(question) {
  if (!question) return null;
  const buzzes = db.prepare(`
    SELECT b.id, b.participant_id, p.name AS participant_name, b.position, b.status, b.created_at
    FROM buzzes b JOIN participants p ON p.id = b.participant_id
    WHERE b.question_id = ? ORDER BY b.position
  `).all(question.id);
  return { ...question, buzzes };
}

function getState(sessionId) {
  const session = sessionById(sessionId);
  if (!session) return null;
  const participants = db.prepare(`
    SELECT id, name, score, joined_at FROM participants WHERE session_id = ?
    ORDER BY score DESC, joined_at, name
  `).all(sessionId);
  const questions = db.prepare(`
    SELECT * FROM questions WHERE session_id = ? ORDER BY created_at, rowid
  `).all(sessionId).map(questionWithBuzzes);
  const queuedQuestions = db.prepare(`
    SELECT id, text, points, created_at FROM question_bank
    WHERE session_id = ? AND status = 'queued' ORDER BY rowid
  `).all(sessionId);
  const currentQuestion = questions.findLast((question) => question.status === 'open') || null;
  const correctCount = db.prepare(`
    SELECT COUNT(*) AS count FROM questions WHERE session_id = ? AND status = 'resolved'
  `).get(sessionId).count;
  const totalBuzzes = db.prepare(`
    SELECT COUNT(*) AS count FROM buzzes b JOIN questions q ON q.id = b.question_id
    WHERE q.session_id = ?
  `).get(sessionId).count;
  const questionsCount = questions.length;
  return {
    session: mapSession(session),
    participants,
    questions,
    queuedQuestions,
    currentQuestion,
    stats: {
      participantCount: participants.length,
      questionCount: questionsCount,
      correctCount,
      totalBuzzes,
      averageScore: participants.length
        ? Math.round(participants.reduce((sum, participant) => sum + participant.score, 0) / participants.length)
        : 0,
    },
  };
}

function listSessions() {
  return db.prepare('SELECT * FROM sessions ORDER BY created_at DESC').all().map((session) => {
    const state = getState(session.id);
    return { ...mapSession(session), participant_count: state.stats.participantCount };
  });
}

function createSession({ name, timerEnabled, timerSeconds, showPoints, showPointsBetweenQuestions }) {
  let code;
  do {
    code = randomBytes(3).toString('hex').toUpperCase();
  } while (sessionByCode(code));
  const session = {
    id: randomUUID(),
    code,
    name,
    timer_enabled: Number(timerEnabled),
    timer_seconds: timerSeconds,
    show_points: Number(showPoints),
    show_points_between_questions: Number(showPointsBetweenQuestions),
    status: 'lobby',
    created_at: now(),
  };
  db.prepare(`
    INSERT INTO sessions (id, code, name, timer_enabled, timer_seconds, show_points,
      show_points_between_questions, status, created_at)
    VALUES (@id, @code, @name, @timer_enabled, @timer_seconds, @show_points,
      @show_points_between_questions, @status, @created_at)
  `).run(session);
  return mapSession(session);
}

function updateSession(id, values) {
  const current = sessionById(id);
  if (!current) return null;
  db.prepare(`
    UPDATE sessions SET name = ?, timer_enabled = ?, timer_seconds = ?, show_points = ?,
      show_points_between_questions = ? WHERE id = ?
  `).run(values.name, Number(values.timerEnabled), values.timerSeconds, Number(values.showPoints),
    Number(values.showPointsBetweenQuestions), id);
  return mapSession(sessionById(id));
}

function deleteSession(id) {
  return db.prepare('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
}

function importQuestions(sessionId, questions) {
  return transaction(() => {
    const session = sessionById(sessionId);
    if (!session) throw new Error('No s’ha trobat la sessió.');
    if (session.status === 'ended') throw new Error('No es poden afegir preguntes a una sessió finalitzada.');
    const insert = db.prepare(`
      INSERT INTO question_bank (id, session_id, text, points, status, created_at)
      VALUES (?, ?, ?, ?, 'queued', ?)
    `);
    const createdAt = now();
    return questions.map(({ text, points }) => {
      const question = { id: randomUUID(), session_id: sessionId, text, points, created_at: createdAt };
      insert.run(question.id, question.session_id, question.text, question.points, question.created_at);
      return question;
    });
  });
}

function joinParticipant(code, name) {
  const session = sessionByCode(code);
  if (!session) throw new Error('No s’ha trobat la sessió.');
  if (session.status === 'ended') throw new Error('Aquesta sessió ja ha finalitzat.');
  const existing = db.prepare('SELECT * FROM participants WHERE session_id = ? AND name = ?')
    .get(session.id, name);
  if (existing) return existing;
  const participant = { id: randomUUID(), session_id: session.id, name, score: 0, joined_at: now() };
  db.prepare(`
    INSERT INTO participants (id, session_id, name, score, joined_at)
    VALUES (@id, @session_id, @name, @score, @joined_at)
  `).run(participant);
  return participant;
}

function expireQuestion(questionId) {
  db.prepare(`
    UPDATE questions SET status = 'timed_out', resolved_at = ?
    WHERE id = ? AND status = 'open' AND deadline IS NOT NULL AND deadline <= ?
      AND NOT EXISTS (SELECT 1 FROM buzzes WHERE question_id = ? AND status = 'pending')
  `).run(now(), questionId, now(), questionId);
}

function expireDueQuestions() {
  const due = db.prepare(`
    SELECT id, session_id FROM questions
    WHERE status = 'open' AND deadline IS NOT NULL AND deadline <= ?
      AND NOT EXISTS (SELECT 1 FROM buzzes WHERE question_id = questions.id AND status = 'pending')
  `).all(now());
  for (const question of due) expireQuestion(question.id);
  return [...new Set(due.map((question) => question.session_id))];
}

function ensureNoOpenQuestion(sessionId) {
  const openQuestion = db.prepare("SELECT id FROM questions WHERE session_id = ? AND status = 'open'")
    .get(sessionId);
  if (!openQuestion) return;
  expireQuestion(openQuestion.id);
  if (db.prepare("SELECT id FROM questions WHERE id = ? AND status = 'open'").get(openQuestion.id)) {
    throw new Error('Resol la pregunta actual abans d’iniciar-ne una altra.');
  }
}

function startQuestion(sessionId, { text, points }) {
  return transaction(() => {
    const session = sessionById(sessionId);
    if (!session) throw new Error('No s’ha trobat la sessió.');
    if (session.status === 'ended') throw new Error('Aquesta sessió ja ha finalitzat.');
    ensureNoOpenQuestion(sessionId);
    const createdAt = now();
    const question = {
      id: randomUUID(),
      session_id: sessionId,
      text,
      points,
      status: 'open',
      created_at: createdAt,
      deadline: session.timer_enabled
        ? new Date(Date.now() + session.timer_seconds * 1000).toISOString()
        : null,
    };
    db.prepare(`
      INSERT INTO questions (id, session_id, text, points, status, created_at, deadline)
      VALUES (@id, @session_id, @text, @points, @status, @created_at, @deadline)
    `).run(question);
    db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(sessionId);
    return question;
  });
}

function startQueuedQuestion(sessionId, queuedQuestionId) {
  return transaction(() => {
    const session = sessionById(sessionId);
    if (!session) throw new Error('No s’ha trobat la sessió.');
    if (session.status === 'ended') throw new Error('Aquesta sessió ja ha finalitzat.');
    ensureNoOpenQuestion(sessionId);
    const queued = db.prepare(`
      SELECT * FROM question_bank WHERE id = ? AND session_id = ? AND status = 'queued'
    `).get(queuedQuestionId, sessionId);
    if (!queued) throw new Error('No s’ha trobat la pregunta a la cua.');
    const createdAt = now();
    const question = {
      id: randomUUID(),
      session_id: sessionId,
      text: queued.text,
      points: queued.points,
      status: 'open',
      created_at: createdAt,
      deadline: session.timer_enabled
        ? new Date(Date.now() + session.timer_seconds * 1000).toISOString()
        : null,
    };
    db.prepare(`
      INSERT INTO questions (id, session_id, text, points, status, created_at, deadline)
      VALUES (@id, @session_id, @text, @points, @status, @created_at, @deadline)
    `).run(question);
    db.prepare(`
      UPDATE question_bank SET status = 'used', used_at = ?, question_id = ? WHERE id = ?
    `).run(createdAt, question.id, queuedQuestionId);
    db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(sessionId);
    return question;
  });
}

function buzzIn(code, participantId) {
  return transaction(() => {
    const session = sessionByCode(code);
    if (!session || session.status === 'ended') throw new Error('Aquesta sessió no accepta més respostes.');
    const question = db.prepare(`
      SELECT * FROM questions WHERE session_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1
    `).get(session.id);
    if (!question) throw new Error('No hi ha cap pregunta activa.');
    expireQuestion(question.id);
    if (!db.prepare("SELECT id FROM questions WHERE id = ? AND status = 'open'").get(question.id)) {
      throw new Error('S’ha acabat el temps per respondre aquesta pregunta.');
    }
    const participant = db.prepare('SELECT id FROM participants WHERE id = ? AND session_id = ?')
      .get(participantId, session.id);
    if (!participant) throw new Error('Uneix-te a la sessió abans de prémer el botó.');
    const alreadyBuzzed = db.prepare('SELECT id FROM buzzes WHERE question_id = ? AND participant_id = ?')
      .get(question.id, participantId);
    if (alreadyBuzzed) throw new Error('Ja has premut el botó en aquesta pregunta.');
    const pending = db.prepare("SELECT id FROM buzzes WHERE question_id = ? AND status = 'pending'")
      .get(question.id);
    if (pending) throw new Error('Ja hi ha una persona esperant que es valori la resposta.');
    const position = db.prepare('SELECT COUNT(*) AS count FROM buzzes WHERE question_id = ?')
      .get(question.id).count + 1;
    const buzz = {
      id: randomUUID(),
      question_id: question.id,
      participant_id: participantId,
      position,
      status: 'pending',
      created_at: now(),
    };
    db.prepare(`
      INSERT INTO buzzes (id, question_id, participant_id, position, status, created_at)
      VALUES (@id, @question_id, @participant_id, @position, @status, @created_at)
    `).run(buzz);
    return buzz;
  });
}

function resolveQuestion(sessionId, questionId, { action, participantId }) {
  return transaction(() => {
    const question = db.prepare('SELECT * FROM questions WHERE id = ? AND session_id = ?')
      .get(questionId, sessionId);
    if (!question || question.status !== 'open') throw new Error('Aquesta pregunta ja no està activa.');
    expireQuestion(questionId);
    const stillOpen = db.prepare("SELECT * FROM questions WHERE id = ? AND status = 'open'").get(questionId);
    if (!stillOpen) throw new Error('S’ha acabat el temps per respondre aquesta pregunta.');
    if (action === 'skip') {
      const anyBuzz = db.prepare('SELECT id FROM buzzes WHERE question_id = ?').get(questionId);
      if (anyBuzz) throw new Error('Només es pot ometre una pregunta si ningú no ha premut el botó.');
      db.prepare("UPDATE questions SET status = 'skipped', resolved_at = ? WHERE id = ?")
        .run(now(), questionId);
      return;
    }
    const buzz = db.prepare(`
      SELECT * FROM buzzes WHERE question_id = ? AND participant_id = ? AND status = 'pending'
    `).get(questionId, participantId);
    if (!buzz) throw new Error('Selecciona la persona que està esperant que es valori la resposta.');
    if (action === 'incorrect') {
      db.prepare("UPDATE buzzes SET status = 'incorrect' WHERE id = ?").run(buzz.id);
      const remainingParticipants = db.prepare(`
        SELECT COUNT(*) AS count FROM participants p
        WHERE p.session_id = ? AND NOT EXISTS (
          SELECT 1 FROM buzzes b WHERE b.question_id = ? AND b.participant_id = p.id
        )
      `).get(question.session_id, questionId).count;
      if (remainingParticipants === 0) {
        db.prepare("UPDATE questions SET status = 'exhausted', resolved_at = ? WHERE id = ?")
          .run(now(), questionId);
      }
      return;
    }
    if (action !== 'correct') throw new Error('Acció de pregunta desconeguda.');
    db.prepare("UPDATE buzzes SET status = 'correct' WHERE id = ?").run(buzz.id);
    db.prepare('UPDATE participants SET score = score + ? WHERE id = ?')
      .run(question.points, participantId);
    db.prepare("UPDATE questions SET status = 'resolved', resolved_at = ? WHERE id = ?")
      .run(now(), questionId);
  });
}

function endSession(id) {
  return transaction(() => {
    const session = sessionById(id);
    if (!session) return null;
    if (session.status !== 'ended') {
      db.prepare(`
        UPDATE questions SET status = 'timed_out', resolved_at = ?
        WHERE session_id = ? AND status = 'open'
      `).run(now(), id);
      db.prepare("UPDATE sessions SET status = 'ended', ended_at = ? WHERE id = ?").run(now(), id);
    }
    return mapSession(sessionById(id));
  });
}

module.exports = {
  db,
  listSessions,
  sessionById,
  sessionByCode,
  getState,
  createSession,
  updateSession,
  deleteSession,
  importQuestions,
  joinParticipant,
  startQuestion,
  startQueuedQuestion,
  buzzIn,
  resolveQuestion,
  endSession,
  expireDueQuestions,
};
