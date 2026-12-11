import test from 'node:test';
import assert from 'node:assert/strict';

import {
  checkOnce,
  eventKey,
  filterAlAhlyMatches,
  isAlAhlyMatch,
  renderTelegramMessage,
  sendTelegram,
} from './worker.mjs';

const alAhlyMatch = {
  matchId: 2709,
  teamName1: 'Al Ahly FC',
  teamName2: 'Asyut Petroleum',
  teamNameAr1: 'النادي الأهلي',
  kickOffTime: '2026-12-14T20:00:00',
  matchNumber: '105',
  matchStatus: 1,
  stadiumName: 'Al Salam Stadium',
  stadiumCityEn: 'Cairo',
  tournament: { nameEn: 'ORA League 2026/2027' },
};

const otherMatch = { matchId: 2708, teamName1: 'ZED FC', teamName2: 'Suez Petrojet', matchStatus: 1 };

function memoryKv(initial = null) {
  let value = initial;
  const writes = [];
  return {
    async get(_key, type) {
      if (!value) return null;
      return type === 'json' ? JSON.parse(value) : value;
    },
    async put(_key, output) {
      value = output;
      writes.push(JSON.parse(output));
    },
    writes,
    read() {
      return value ? JSON.parse(value) : null;
    },
  };
}

test('Cloudflare matching includes Al Ahly and excludes NBE / National Bank of Egypt', () => {
  assert.equal(isAlAhlyMatch(alAhlyMatch), true);
  assert.equal(isAlAhlyMatch({ ...alAhlyMatch, teamName1: 'CNSS', teamName2: 'Al Ahly FC' }), true);
  assert.equal(isAlAhlyMatch({ matchId: 2, teamName1: 'X', teamName2: 'Y', teamNameAr2: 'النادي الأهلي' }), true);
  assert.equal(isAlAhlyMatch({ matchId: 1, teamName1: 'CNSS', teamName2: 'Smouha SC' }), false);
  assert.equal(isAlAhlyMatch({
    matchId: 3,
    teamName1: 'Pyramids FC',
    teamName2: 'NBE Club',
    teamNameAr2: 'نادي البنك الأهلي المصري',
  }), false);
  assert.deepEqual(filterAlAhlyMatches([otherMatch, alAhlyMatch]), [alAhlyMatch]);
});

test('Telegram message contains match details, link, matching event, and no booking action', () => {
  const message = renderTelegramMessage(alAhlyMatch, 'booking-open');
  assert.match(message, /\[الأهلي\]/);
  assert.match(message, /Al Ahly FC ضد Asyut Petroleum/);
  assert.match(message, /ORA League 2026\/2027/);
  assert.match(message, /Match ID: 2709/);
  assert.match(message, /https:\/\/tazkarti\.com\/#\/matches/);
  assert.match(message, /الحجز يتم يدويًا/);
  assert.doesNotMatch(message, /payment.*attempted|auto.*book/i);
});

test('first scheduled run seeds baseline without sending old matches', async () => {
  const kv = memoryKv();
  const sent = [];
  const result = await checkOnce({ MATCHES_KV: kv }, {
    kv,
    fetchMatchesFn: async () => [otherMatch, alAhlyMatch],
    sendTelegramFn: async (message, match, eventType) => sent.push({ message, match, eventType }),
  });

  assert.equal(result.matchingCount, 1);
  assert.equal(result.sentCount, 0);
  assert.equal(sent.length, 0);
  assert.ok(kv.read().notifiedKeys.includes(eventKey(alAhlyMatch)));
  assert.equal(kv.read().seeded, true);
});

test('new matching match sends once; duplicate checks do not resend', async () => {
  const kv = memoryKv();
  const sent = [];
  let currentMatches = [otherMatch];
  const options = {
    kv,
    fetchMatchesFn: async () => currentMatches,
    sendTelegramFn: async (message, match, eventType) => sent.push({ message, match, eventType }),
  };

  await checkOnce({}, options);
  currentMatches = [otherMatch, alAhlyMatch];
  const result = await checkOnce({}, options);

  assert.equal(result.sentCount, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].match.matchId, 2709);
  assert.equal(sent[0].eventType, 'booking-open');
  assert.match(sent[0].message, /Al Ahly FC/);

  await checkOnce({}, options);
  assert.equal(sent.length, 1);
});

test('booking-open event is separate from earlier listed event and sendExisting can include current matches', async () => {
  const kv = memoryKv();
  const sent = [];
  let match = { ...alAhlyMatch, matchStatus: 3 };
  const options = {
    kv,
    fetchMatchesFn: async () => [match],
    sendTelegramFn: async (message, match, eventType) => sent.push({ message, match, eventType }),
  };

  await checkOnce({}, options);
  match = { ...alAhlyMatch, matchStatus: 1 };
  await checkOnce({}, options);
  assert.deepEqual(sent.map((event) => event.eventType), ['booking-open']);

  const sentExistingKv = memoryKv();
  const existing = [];
  await checkOnce({}, {
    kv: sentExistingKv,
    sendExisting: true,
    fetchMatchesFn: async () => [alAhlyMatch],
    sendTelegramFn: async (message) => existing.push(message),
  });
  assert.equal(existing.length, 1);
});

test('failed send is not checkpointed; earlier successful sends remain checkpointed', async () => {
  const kv = memoryKv();
  const matchA = { ...alAhlyMatch, matchId: 1001 };
  const matchB = { ...alAhlyMatch, matchId: 1002 };
  let currentMatches = [];
  let failOnMatchB = true;
  const sent = [];
  const options = {
    kv,
    fetchMatchesFn: async () => currentMatches,
    sendTelegramFn: async (_message, match) => {
      if (match.matchId === 1002 && failOnMatchB) throw new Error('Telegram temporary failure');
      sent.push(match.matchId);
    },
  };

  await checkOnce({}, options);
  currentMatches = [matchA, matchB];
  await assert.rejects(checkOnce({}, options), /Telegram temporary failure/);
  assert.deepEqual(sent, [1001]);
  assert.ok(kv.read().notifiedKeys.includes('1001:booking-open'));
  assert.ok(!kv.read().notifiedKeys.includes('1002:booking-open'));

  failOnMatchB = false;
  await checkOnce({}, options);
  assert.deepEqual(sent, [1001, 1002]);
});

test('sendTelegram posts plain text to official Telegram Bot API', async () => {
  let requestedUrl;
  let requestedOptions;
  const response = { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify({ ok: true, result: { message_id: 42 } }) };
  const fakeFetch = async (url, options) => {
    requestedUrl = url;
    requestedOptions = options;
    return response;
  };

  const result = await sendTelegram(
    'ماتش أهلي',
    { botToken: 'secret-token', chatId: '123456789', apiUrl: 'https://api.telegram.org' },
    fakeFetch
  );

  assert.equal(requestedUrl, 'https://api.telegram.org/botsecret-token/sendMessage');
  assert.equal(requestedOptions.method, 'POST');
  const body = JSON.parse(requestedOptions.body);
  assert.equal(body.chat_id, '123456789');
  assert.equal(body.text, 'ماتش أهلي');
  assert.equal(result.messageId, 42);
});
