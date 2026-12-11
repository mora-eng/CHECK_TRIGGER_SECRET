import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  canonicalText,
  checkOnce,
  eventKey,
  filterAlAhlyMatches,
  formatCallMeBotResponse,
  isAlAhlyMatch,
  isCallMeBotErrorResponse,
  listTelegramChats,
  renderWhatsApp,
  renderWhatsAppBody,
  sendTelegram,
  sendWhatsApp,
} from './alert.mjs';

function tempStateFile() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'al-ahly-alert-'));
  return path.join(directory, 'state.json');
}

const alAhlyMatch = {
  matchId: 2709,
  teamName1: 'Al Ahly FC',
  teamName2: 'Asyut Petroleum',
  teamNameAr1: 'النادي الأهلي',
  teamNameAr2: 'نادي بترول اسيوط',
  kickOffTime: '2026-12-14T20:00:00',
  stadiumName: 'Al Salam Stadium',
  stadiumCityEn: 'Cairo',
  matchNumber: '105',
  matchStatus: 1,
  maxTicketsPerUser: 4,
  tournament: { nameEn: 'ORA League 2026/2027' },
};

const otherMatch = {
  matchId: 2708,
  teamName1: 'ZED FC',
  teamName2: 'Suez Petrojet',
  matchStatus: 1,
};

test('canonicalText normalizes case, spaces, and common Arabic spelling variants', () => {
  assert.equal(canonicalText('  Al-Ahly   FC '), 'al-ahly fc');
  assert.equal(canonicalText('الأهلى'), 'الاهلي');
  assert.equal(canonicalText('الأهلي'), 'الاهلي');
});

test('isAlAhlyMatch checks home/away teams in English and Arabic', () => {
  assert.equal(isAlAhlyMatch(alAhlyMatch), true);
  assert.equal(isAlAhlyMatch({ ...alAhlyMatch, teamName1: 'CNSS', teamName2: 'Al Ahly FC' }), true);
  assert.equal(isAlAhlyMatch({ ...alAhlyMatch, teamName1: 'CNSS', teamName2: 'Al Ahly FC', teamNameAr1: '', teamNameAr2: '' }), true);
  assert.equal(isAlAhlyMatch({ matchId: 1, teamName1: 'CNSS', teamName2: 'Smouha SC' }), false);
  assert.equal(isAlAhlyMatch({ matchId: 2, teamName1: 'X', teamName2: 'Y', teamNameAr2: 'النادي الأهلي' }), true);
  assert.equal(isAlAhlyMatch({ ...alAhlyMatch, isDeleted: true }), false);
  // NBE Club's Arabic name is "البنك الأهلي" (National Bank of Egypt), not Al Ahly club.
  assert.equal(isAlAhlyMatch({
    matchId: 2707,
    teamName1: 'Pyramids FC',
    teamName2: 'NBE Club',
    teamNameAr1: 'بيراميدز',
    teamNameAr2: 'نادي البنك الأهلي المصري',
  }), false);
});

test('filterAlAhlyMatches returns only matching matches', () => {
  assert.deepEqual(filterAlAhlyMatches([otherMatch, alAhlyMatch]), [alAhlyMatch]);
  assert.deepEqual(filterAlAhlyMatches(null), []);
});

test('renderWhatsApp creates an Arabic WhatsApp-only notification with match details', () => {
  const notification = renderWhatsApp(alAhlyMatch, 'booking-open');
  assert.match(notification.subject, /الأهلي/);
  assert.match(notification.subject, /Al Ahly FC/);
  assert.match(notification.text, /Match ID: 2709/);
  assert.match(notification.text, /الرابط: https:\/\/tazkarti\.com\/#\/matches/);
  assert.match(notification.text, /ORA League 2026\/2027/);
  assert.match(notification.text, /الحد الأقصى للتذاكر لكل مستخدم: 4/);
  assert.match(notification.text, /ده إشعار فقط\. الحجز يتم يدويًا/);
  assert.doesNotMatch(notification.text, /password|secret/i);
});

test('renderWhatsAppBody combines subject and message body', () => {
  assert.equal(renderWhatsAppBody({ subject: 'Title', text: 'Body' }), 'Title\n\nBody');
  assert.equal(renderWhatsAppBody({ text: 'Body' }), 'Body');
});

test('sendWhatsApp sends URL-encoded message to CallMeBot', async () => {
  let requestedUrl;
  let requestedOptions;
  const responseText = 'Message queued';
  const response = {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: async () => responseText,
  };
  const fakeFetch = async (url, options) => {
    requestedUrl = url;
    requestedOptions = options;
    return response;
  };

  const result = await sendWhatsApp(
    { subject: 'ماتش أهلي', text: 'الأهلي ضد فريق\nالحجز متاح' },
    { phone: '+201001234567', apiKey: 'secret-key', apiUrl: 'https://api.callmebot.com/whatsapp.php' },
    fakeFetch
  );

  assert.equal(requestedUrl.origin + requestedUrl.pathname, 'https://api.callmebot.com/whatsapp.php');
  assert.equal(requestedUrl.searchParams.get('phone'), '+201001234567');
  assert.equal(requestedUrl.searchParams.get('text'), 'ماتش أهلي\n\nالأهلي ضد فريق\nالحجز متاح');
  assert.equal(requestedUrl.searchParams.get('apikey'), 'secret-key');
  assert.equal(requestedOptions.method, 'GET');
  assert.equal(result.provider, 'callmebot');
  assert.equal(result.responseText, responseText);
});

test('formatCallMeBotResponse removes HTML and sensitive values', () => {
  const output = formatCallMeBotResponse(
    '<p>Message to: +201099444062</p><p>APIKEY is invalid.</p><p>201099444062 secret-key</p>',
    ['secret-key', '+201099444062']
  );
  assert.doesNotMatch(output, /201099444062|\+201099444062|secret-key|<p>/);
  assert.match(output, /APIKEY is invalid/);
});

test('CallMeBot error bodies are rejected even when HTTP returns 200', async () => {
  const errorResponse = '<p>Message to: +201099444062<p>Text to send: test<p style="color:red"><b>APIKey is invalid.</b> Please create a new one or contact support if you lost it.';
  assert.equal(isCallMeBotErrorResponse(errorResponse), true);
  assert.equal(isCallMeBotErrorResponse('<p>ERROR: phone parameter is <b>missing</b></p>'), true);
  assert.equal(isCallMeBotErrorResponse('<p>The bot is currently full. Please check back in a few days</p>'), true);
  assert.equal(isCallMeBotErrorResponse('Message queued'), false);

  let receivedResponse = errorResponse;
  const response = { ok: true, status: 200, statusText: 'OK', text: async () => receivedResponse };
  const fakeFetch = async () => response;

  await assert.rejects(
    sendWhatsApp(
      { subject: 'Test', text: 'Test' },
      { phone: '+201099444062', apiKey: 'wrong-key', apiUrl: 'https://api.callmebot.com/whatsapp.php' },
      fakeFetch
    ),
    /Check API key, phone number, registration, quotas, and CallMeBot status/
  );

  receivedResponse = 'Message queued';
});

test('sendTelegram sends plain text through official Telegram Bot API', async () => {
  let requestedUrl;
  let requestedOptions;
  const responseText = JSON.stringify({ ok: true, result: { message_id: 42 } });
  const response = { ok: true, status: 200, statusText: 'OK', text: async () => responseText };
  const fakeFetch = async (url, options) => {
    requestedUrl = url;
    requestedOptions = options;
    return response;
  };

  const result = await sendTelegram(
    { subject: 'ماتش أهلي', text: 'الأهلي ضد فريق\nالحجز متاح' },
    { botToken: 'secret-token', chatId: '123456789', apiUrl: 'https://api.telegram.org' },
    fakeFetch
  );

  assert.equal(requestedUrl, 'https://api.telegram.org/botsecret-token/sendMessage');
  assert.equal(requestedOptions.method, 'POST');
  assert.equal(requestedOptions.headers['content-type'], 'application/json');
  const body = JSON.parse(requestedOptions.body);
  assert.equal(body.chat_id, '123456789');
  assert.equal(body.text, 'ماتش أهلي\n\nالأهلي ضد فريق\nالحجز متاح');
  assert.equal(body.disable_web_page_preview, false);
  assert.equal(result.provider, 'telegram');
  assert.equal(result.messageId, 42);
});

test('listTelegramChats extracts unique chats without exposing token', async () => {
  const responseText = JSON.stringify({
    ok: true,
    result: [
      { message: { chat: { id: 123, type: 'private', first_name: 'User' } } },
      { message: { chat: { id: 123, type: 'private', first_name: 'User' } } },
      { message: { chat: { id: -456, type: 'group', title: 'Group' } } },
    ],
  });
  const response = { ok: true, status: 200, statusText: 'OK', text: async () => responseText };
  let requestedUrl;
  const fakeFetch = async (url) => {
    requestedUrl = url;
    return response;
  };

  process.env.TELEGRAM_BOT_TOKEN = 'secret-token';
  process.env.TELEGRAM_API_URL = 'https://api.telegram.org';
  try {
    const chats = await listTelegramChats(fakeFetch);
    assert.equal(chats.length, 2);
    assert.deepEqual(chats[0], { id: 123, type: 'private', username: '', name: 'User' });
    assert.equal(requestedUrl, 'https://api.telegram.org/botsecret-token/getUpdates');
    assert.doesNotMatch(JSON.stringify(chats), /secret-token/);
  } finally {
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_API_URL;
  }
});

test('checkOnce seeds baseline on first run and does not repeat notifications', async () => {
  const stateFile = tempStateFile();
  const sent = [];
  const fetchMatchesFn = async () => [otherMatch, alAhlyMatch];
  const sendWhatsAppFn = async (notification, match, eventType) => sent.push({ notification, match, eventType });

  const first = await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  assert.equal(first.matchingMatches.length, 1);
  assert.equal(first.sent, 0);
  assert.equal(sent.length, 0);
  assert.ok(fs.existsSync(stateFile));
  assert.ok(JSON.parse(fs.readFileSync(stateFile, 'utf8')).notifiedKeys.includes(eventKey(alAhlyMatch)));

  const second = await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  assert.equal(second.sent, 0);
  assert.equal(sent.length, 0);
});

test('checkOnce sends newly added Al Ahly matches and deduplicates match events', async () => {
  const stateFile = tempStateFile();
  const sent = [];
  let currentMatches = [otherMatch];
  const fetchMatchesFn = async () => currentMatches;
  const sendWhatsAppFn = async (notification, match, eventType) => sent.push({ notification, match, eventType });

  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  currentMatches = [otherMatch, alAhlyMatch];

  const result = await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  assert.equal(result.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].match.matchId, 2709);
  assert.equal(sent[0].eventType, 'booking-open');
  assert.match(sent[0].notification.subject, /Al Ahly FC/);
  assert.match(sent[0].notification.text, /Asyut Petroleum/);

  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  assert.equal(sent.length, 1);
});

test('checkOnce default sender calls sendTelegram with message only, not match/eventType', async () => {
  const stateFile = tempStateFile();
  const originalFetch = globalThis.fetch;
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalChatId = process.env.TELEGRAM_CHAT_ID;
  const originalApiUrl = process.env.TELEGRAM_API_URL;
  let telegramRequest;

  globalThis.fetch = async (url, options) => {
    telegramRequest = { url: String(url), options };
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({ ok: true, result: { message_id: 1 } }),
    };
  };

  process.env.TELEGRAM_BOT_TOKEN = 'secret-token';
  process.env.TELEGRAM_CHAT_ID = '123456789';
  process.env.TELEGRAM_API_URL = 'https://api.telegram.org';

  try {
    const result = await checkOnce({
      stateFile,
      fetchMatchesFn: async () => [alAhlyMatch],
      sendExisting: true,
    });

    assert.equal(result.sent, 1);
    assert.ok(telegramRequest);
    assert.equal(telegramRequest.url, 'https://api.telegram.org/botsecret-token/sendMessage');
    assert.equal(telegramRequest.options.method, 'POST');
    const body = JSON.parse(telegramRequest.options.body);
    assert.equal(body.chat_id, '123456789');
    assert.match(body.text, /Al Ahly FC/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalChatId === undefined) delete process.env.TELEGRAM_CHAT_ID;
    else process.env.TELEGRAM_CHAT_ID = originalChatId;
    if (originalApiUrl === undefined) delete process.env.TELEGRAM_API_URL;
    else process.env.TELEGRAM_API_URL = originalApiUrl;
  }
});

test('checkOnce checkpoints successfully sent messages if a later message fails', async () => {
  const stateFile = tempStateFile();
  const matchA = { ...alAhlyMatch, matchId: 1001, matchStatus: 1 };
  const matchB = { ...alAhlyMatch, matchId: 1002, matchStatus: 1 };
  let currentMatches = [];
  const fetchMatchesFn = async () => currentMatches;
  const sentKeys = [];
  let shouldFailOnMatchB = true;
  const sendWhatsAppFn = async (_notification, match) => {
    if (match.matchId === 1002 && shouldFailOnMatchB) {
      throw new Error('simulated WhatsApp failure');
    }
    sentKeys.push(match.matchId);
  };

  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  currentMatches = [matchA, matchB];

  await assert.rejects(
    checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn }),
    /simulated WhatsApp failure/
  );
  assert.deepEqual(sentKeys, [1001]);

  shouldFailOnMatchB = false;
  const retry = await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  assert.equal(retry.sent, 1);
  assert.deepEqual(sentKeys, [1001, 1002]);
});

test('checkOnce can send existing matches explicitly or run dry-run without writing state', async () => {
  const stateFile = tempStateFile();
  const fetchMatchesFn = async () => [alAhlyMatch];
  const sent = [];
  const sendWhatsAppFn = async (notification) => sent.push(notification);

  const dryRun = await checkOnce({
    stateFile,
    fetchMatchesFn,
    sendWhatsAppFn,
    dryRun: true,
    sendExisting: true,
  });

  assert.equal(dryRun.matchingMatches.length, 1);
  assert.equal(dryRun.pending.length, 1);
  assert.equal(dryRun.sent, 0);
  assert.equal(sent.length, 0);
  assert.equal(fs.existsSync(stateFile), false);

  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn, sendExisting: true });
  assert.equal(sent.length, 1);
});

test('checkOnce does not lose matching matches when no other match exists', async () => {
  const stateFile = tempStateFile();
  const sent = [];
  let currentMatches = [];
  const fetchMatchesFn = async () => currentMatches;
  const sendWhatsAppFn = async (notification) => sent.push(notification);

  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });
  currentMatches = [{ ...alAhlyMatch, matchStatus: 3 }];
  await checkOnce({ stateFile, fetchMatchesFn, sendWhatsAppFn });

  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /ماتش جديد/);
});
