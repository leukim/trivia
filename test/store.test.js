const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, beforeEach, test } = require('node:test');

const databaseDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'trivia-tests-'));
process.env.DATABASE_PATH = path.join(databaseDirectory, 'test.sqlite');
const store = require('../lib/store');

after(() => {
  store.db.close();
  fs.rmSync(databaseDirectory, { recursive: true, force: true });
});

beforeEach(() => {
  store.db.prepare('DELETE FROM sessions').run();
});

function createSession(options = {}) {
  return store.createSession({
    name: 'Test Quiz',
    timerEnabled: false,
    timerSeconds: 30,
    showPoints: true,
    showPointsBetweenQuestions: false,
    ...options,
  });
}

function join(session, name) {
  return store.joinParticipant(session.code, name);
}

test('incorrect answers reopen buzzing and correct answers award configured points', () => {
  const session = createSession();
  const alex = join(session, 'Alex');
  const sam = join(session, 'Sam');
  const question = store.startQuestion(session.id, { text: 'First question', points: 15 });

  store.buzzIn(session.code, alex.id);
  assert.throws(() => store.buzzIn(session.code, sam.id), /esperant que es valori/);
  store.resolveQuestion(session.id, question.id, { action: 'incorrect', participantId: alex.id });
  assert.throws(() => store.buzzIn(session.code, alex.id), /Ja has premut el botó/);
  store.buzzIn(session.code, sam.id);
  store.resolveQuestion(session.id, question.id, { action: 'correct', participantId: sam.id });

  const state = store.getState(session.id);
  assert.equal(state.participants.find((person) => person.id === alex.id).score, 0);
  assert.equal(state.participants.find((person) => person.id === sam.id).score, 15);
  assert.equal(state.currentQuestion, null);
  assert.equal(state.questions[0].status, 'resolved');
  assert.deepEqual(state.questions[0].buzzes.map((buzz) => buzz.status), ['incorrect', 'correct']);
});

test('a question can only be skipped before anyone buzzes in', () => {
  const session = createSession();
  const alex = join(session, 'Alex');
  const sam = join(session, 'Sam');
  const question = store.startQuestion(session.id, { text: 'Pass on this?', points: 10 });
  store.buzzIn(session.code, alex.id);

  assert.throws(
    () => store.resolveQuestion(session.id, question.id, { action: 'skip' }),
    /Només es pot ometre una pregunta si ningú no ha premut el botó/,
  );
  store.resolveQuestion(session.id, question.id, { action: 'incorrect', participantId: alex.id });
  store.buzzIn(session.code, sam.id);
  store.resolveQuestion(session.id, question.id, { action: 'correct', participantId: sam.id });
  const next = store.startQuestion(session.id, { text: 'Next question', points: 10 });
  store.resolveQuestion(session.id, next.id, { action: 'skip' });
  assert.equal(store.getState(session.id).questions[1].status, 'skipped');
});

test('a question finishes once every participant has answered incorrectly', () => {
  const session = createSession();
  const alex = join(session, 'Alex');
  const sam = join(session, 'Sam');
  const question = store.startQuestion(session.id, { text: 'Who knows?', points: 10 });

  store.buzzIn(session.code, alex.id);
  store.resolveQuestion(session.id, question.id, { action: 'incorrect', participantId: alex.id });
  assert.equal(store.getState(session.id).currentQuestion.id, question.id);

  store.buzzIn(session.code, sam.id);
  store.resolveQuestion(session.id, question.id, { action: 'incorrect', participantId: sam.id });
  const state = store.getState(session.id);
  assert.equal(state.currentQuestion, null);
  assert.equal(state.questions[0].status, 'exhausted');
  assert.deepEqual(state.questions[0].buzzes.map((buzz) => buzz.status), ['incorrect', 'incorrect']);
  assert.doesNotThrow(() => store.startQuestion(session.id, { text: 'Next one', points: 10 }));
});

test('imported questions stay queued until the host starts them', () => {
  const session = createSession();
  const alex = join(session, 'Alex');
  const imported = store.importQuestions(session.id, [
    { text: 'Question one, with a comma', points: 5 },
    { text: 'Question two', points: 12 },
  ]);
  assert.equal(store.getState(session.id).queuedQuestions.length, 2);

  const question = store.startQueuedQuestion(session.id, imported[0].id);
  assert.equal(question.text, 'Question one, with a comma');
  assert.equal(question.points, 5);
  assert.equal(store.getState(session.id).queuedQuestions.length, 1);
  assert.throws(() => store.startQueuedQuestion(session.id, imported[1].id), /Resol la pregunta actual/);

  store.buzzIn(session.code, alex.id);
  store.resolveQuestion(session.id, question.id, { action: 'correct', participantId: alex.id });
  const next = store.startQueuedQuestion(session.id, imported[1].id);
  assert.equal(next.text, 'Question two');
  assert.equal(next.points, 12);
});

test('timed questions close buzz-in, but preserve an answer already awaiting judgment', async () => {
  const session = createSession({ timerEnabled: true, timerSeconds: 1 });
  const alex = join(session, 'Alex');
  const first = store.startQuestion(session.id, { text: 'Timed question', points: 5 });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(store.expireDueQuestions(), [session.id]);
  assert.equal(store.getState(session.id).questions[0].status, 'timed_out');
  assert.throws(() => store.buzzIn(session.code, alex.id), /No hi ha cap pregunta activa/);

  const second = store.startQuestion(session.id, { text: 'Another timed question', points: 5 });
  store.buzzIn(session.code, alex.id);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(store.expireDueQuestions(), []);
  store.resolveQuestion(session.id, second.id, { action: 'correct', participantId: alex.id });
  assert.equal(store.getState(session.id).participants[0].score, 5);
  assert.equal(store.getState(session.id).questions[1].status, 'resolved');
  assert.ok(first.id);
});

test('ended sessions reject joins and retain public final standings', () => {
  const session = createSession();
  const alex = join(session, 'Alex');
  const question = store.startQuestion(session.id, { text: 'Final question', points: 20 });
  store.buzzIn(session.code, alex.id);
  store.resolveQuestion(session.id, question.id, { action: 'correct', participantId: alex.id });
  store.endSession(session.id);

  assert.throws(() => join(session, 'Sam'), /Aquesta sessió ja ha finalitzat/);
  assert.equal(store.getState(session.id).session.status, 'ended');
  assert.equal(store.getState(session.id).participants[0].score, 20);
});
