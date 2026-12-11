import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;

export const DEFAULT_MATCHES_URL = 'https://tazkarti.com/data/matches-list-json.json';
export const TAZKARTI_MATCHES_URL = 'https://tazkarti.com/#/matches';
export const MIN_CHECK_INTERVAL_SECONDS = 30;

export const DEFAULT_TEAM_PATTERNS = [
  'Al Ahly FC',
  'Al Ahly',
  'Al-Ahly',
  'Ahly',
  'الأهلي',
  'النادي الأهلي',
  'الاهلي',
  'الاهلى',
  'النادي الاهلي',
  'النادي الاهلى',
];

const TEAM_FIELDS = [
  'teamName1',
  'teamName2',
  'teamNameAr1',
  'teamNameAr2',
  'teamNameFr1',
  'teamNameFr2',
  'team1',
  'team2',
];

// "Ahly/الأهلي" can refer to other clubs. Keep NBE's "National Bank of Egypt
// (البنك الأهلي)" and similarly named clubs from triggering this watcher.
const DIFFERENT_AHLY_NAMES = [
  'البنك الاهلي',
  'نادي البنك الاهلي',
  'nbe club',
  'nbe',
  'national bank',
  'ahly bank',
  'al ahly bank',
];

export function canonicalText(value = '') {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[إأآا]/g, 'ا')
    .replace(/[ىي]/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ـ/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactText(value = '') {
  return canonicalText(value).replace(/[\s._-]+/g, '');
}

function isDifferentAhlyTeamField(field = '') {
  const canonical = canonicalText(field);
  const compact = compactText(field);
  return DIFFERENT_AHLY_NAMES.some((name) =>
    canonical.includes(name) || compact.includes(compactText(name))
  );
}

function text(value = '') {
  return String(value ?? '').trim();
}

function firstText(...values) {
  for (const value of values) {
    const candidate = text(value);
    if (candidate) return candidate;
  }
  return '';
}

function matchTeam1(match) {
  return firstText(match.teamName1, match.teamNameAr1, match.teamNameFr1, match.team1, 'الفريق الأول');
}

function matchTeam2(match) {
  return firstText(match.teamName2, match.teamNameAr2, match.teamNameFr2, match.team2, 'الفريق الثاني');
}

export function isAlAhlyMatch(match, patterns = DEFAULT_TEAM_PATTERNS) {
  if (!match || typeof match !== 'object') return false;
  if (match.isDeleted === true || match.showInPortal === false) return false;

  const fields = TEAM_FIELDS
    .map((field) => canonicalText(match[field]))
    .filter(Boolean)
    .filter((field) => !isDifferentAhlyTeamField(field));

  const compactFields = fields.map(compactText);
  const normalizedPatterns = patterns
    .map((pattern) => canonicalText(pattern))
    .filter(Boolean);
  const compactPatterns = normalizedPatterns.map(compactText).filter(Boolean);

  for (const field of fields) {
    for (const pattern of normalizedPatterns) {
      if (field.includes(pattern)) return true;
    }
  }

  for (const field of compactFields) {
    for (const pattern of compactPatterns) {
      if (field.includes(pattern)) return true;
    }
  }

  // Fallbacks for the known Tazkarti spellings used by this event feed.
  return compactFields.some((field) =>
    field.includes('alahly') ||
    field.includes('ahlyfc') ||
    field.includes('ahly') ||
    field.includes('الاهلي') ||
    field.includes('الاهلى') ||
    field.includes('الناديالاهلي') ||
    field.includes('الناديالاهلى')
  );
}

export function filterAlAhlyMatches(matches, patterns = DEFAULT_TEAM_PATTERNS) {
  if (!Array.isArray(matches)) return [];
  return matches.filter((match) => isAlAhlyMatch(match, patterns));
}

function matchId(match) {
  return firstText(match.matchId, match.refeMatch, match.id);
}

function fingerprintMatch(match) {
  const stable = {
    teamName1: matchTeam1(match),
    teamName2: matchTeam2(match),
    kickOffTime: match.kickOffTime || match.date || '',
    tournament: match.tournament?.nameEn || match.tournament?.nameAr || '',
    stadiumName: match.stadiumName || match.stadiumNameAr || '',
  };
  return createHash('sha1').update(JSON.stringify(stable)).digest('hex').slice(0, 16);
}

export function matchKey(match) {
  return matchId(match) || `fingerprint-${fingerprintMatch(match)}`;
}

export function eventTypeForMatch(match) {
  // Tazkarti's current public JSON uses matchStatus=1 for "Book Ticket".
  return Number(match.matchStatus) === 1 ? 'booking-open' : 'listed';
}

export function eventKey(match, eventType = eventTypeForMatch(match)) {
  return `${matchKey(match)}:${eventType}`;
}

function emptyState() {
  return {
    version: 1,
    seeded: false,
    notifiedKeys: [],
    lastCheckedAt: null,
  };
}

function getStateFile() {
  return process.env.STATE_FILE || path.join(ROOT, 'state.json');
}

function loadState(stateFile = getStateFile()) {
  if (!fs.existsSync(stateFile)) return emptyState();

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read state file ${stateFile}: ${error.message}`);
  }

  return {
    ...emptyState(),
    ...parsed,
    notifiedKeys: Array.isArray(parsed.notifiedKeys) ? parsed.notifiedKeys : [],
  };
}

function saveState(state, stateFile = getStateFile()) {
  const directory = path.dirname(stateFile);
  fs.mkdirSync(directory, { recursive: true });
  const uniqueKeys = [...new Set(state.notifiedKeys.map(String))].sort();
  const output = {
    ...state,
    version: 1,
    notifiedKeys: uniqueKeys,
    lastCheckedAt: new Date().toISOString(),
  };
  const temporaryFile = `${stateFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryFile, stateFile);
}

function getTeamPatterns() {
  const configured = process.env.TEAM_PATTERNS;
  if (!configured) return DEFAULT_TEAM_PATTERNS;
  return configured
    .split(',')
    .map((pattern) => pattern.trim())
    .filter(Boolean);
}

function getMatchesUrl() {
  return process.env.MATCHES_URL || DEFAULT_MATCHES_URL;
}

export async function fetchMatches(url = getMatchesUrl()) {
  const separator = url.includes('?') ? '&' : '?';
  const cacheBustedUrl = `${url}${separator}_=${Date.now()}`;
  const response = await fetch(cacheBustedUrl, {
    headers: { accept: 'application/json' },
  });

  if (!response.ok) {
    throw new Error(`Tazkarti request failed: HTTP ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  if (!Array.isArray(data)) {
    throw new Error('Tazkarti response was not a JSON array.');
  }

  return data;
}

function statusLabel(match) {
  const status = Number(match.matchStatus);
  if (status === 1) return 'الحجز متاح حاليًا على تذكرتي (تأكد من المكان/التذكرة المتاحة)';
  if (status === 3) return 'الحجز مقفول حاليًا، لكن الماتش ظهر';
  if (match.matchStatus === undefined || match.matchStatus === null || match.matchStatus === '') {
    return 'ماتش ظهر؛ تأكد من حالة الحجز على تذكرتي';
  }
  return `ماتش ظهر؛ حالة التذكرتي matchStatus=${match.matchStatus}`;
}

function matchTime(match) {
  return firstText(match.kickOffTime, match.date, match.matchDate).replace('T', ' ');
}

function renderPlainTime(value = '') {
  return text(value).replace('T', ' ').slice(0, 16) || 'غير مذكور';
}

export function sanitizeTemplateParameter(value = '') {
  return text(value)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {4,}/g, ' ')
    .trim() || 'غير مذكور';
}

export function renderWhatsApp(match, eventType = eventTypeForMatch(match)) {
  const team1 = matchTeam1(match);
  const team2 = matchTeam2(match);
  const title = eventType === 'booking-open' ? 'الحجز متاح' : 'ماتش جديد';
  const subject = `[الأهلي] ${title}: ${team1} ضد ${team2}`;
  const tournament = firstText(match.tournament?.nameEn, match.tournament?.nameAr, match.tournamentName, 'غير مذكور');
  const stadium = firstText(match.stadiumName, match.stadiumNameAr, match.stadiumNameFr, 'غير مذكور');
  const city = firstText(match.stadiumCityEn, match.stadiumCityAr, match.stadiumCityFr, 'غير مذكور');
  const id = matchId(match) || matchKey(match);
  const matchNumber = firstText(match.matchNumber, match.refeMatch, id);
  const kickoff = renderPlainTime(matchTime(match));
  const gatesOpen = renderPlainTime(firstText(match.gatesOpenTime, match.date));
  const maxTickets = match.maxTicketsPerUser ? `\nالحد الأقصى للتذاكر لكل مستخدم: ${match.maxTicketsPerUser}` : '';

  const teams = `${team1} ضد ${team2}`;
  const stadiumCity = [stadium === 'غير مذكور' ? '' : stadium, city === 'غير مذكور' ? '' : city]
    .filter(Boolean)
    .join(', ') || 'غير مذكور';

  const body = `ماتش الأهلي نزل على تذكرتي

الحدث: ${title}
الفرق: ${teams}
البطولة: ${tournament}
الملعب: ${stadium}
المدينة: ${city}
الموعد حسب تذكرتي: ${kickoff}
فتح البوابات: ${gatesOpen}
رقم المباراة: ${matchNumber}
Match ID: ${id}
الحالة: ${statusLabel(match)}${maxTickets}

الرابط: ${TAZKARTI_MATCHES_URL}

ده إشعار فقط. الحجز يتم يدويًا من تذكرتي.`;

  return {
    subject,
    text: body,
    title,
    teams,
    tournament,
    kickoff,
    stadiumCity,
    matchNumber,
    matchId: id,
    link: TAZKARTI_MATCHES_URL,
    templateParameters: [
      title,
      teams,
      tournament,
      kickoff,
      stadiumCity,
      TAZKARTI_MATCHES_URL,
    ].map(sanitizeTemplateParameter),
  };
}

function booleanEnv(name, defaultValue = false) {
  const value = process.env[name];
  if (value === undefined || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase());
}

function numberEnv(name, defaultValue) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : defaultValue;
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const CALLMEBOT_WHATSAPP_URL = 'https://api.callmebot.com/whatsapp.php';

export function getWhatsAppConfig() {
  return {
    phone: requiredEnv('WHATSAPP_TO'),
    apiKey: requiredEnv('WHATSAPP_API_KEY'),
    apiUrl: process.env.CALLMEBOT_API_URL?.trim() || CALLMEBOT_WHATSAPP_URL,
  };
}

export function normalizeWhatsAppPhone(value = '') {
  let digits = String(value ?? '').trim().replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('00')) digits = digits.slice(2);
  return digits;
}

export function renderWhatsAppBody(message) {
  return [message.subject, message.text].filter(Boolean).join('\n\n');
}

function templateParametersForMessage(message) {
  if (Array.isArray(message.templateParameters) && message.templateParameters.length > 0) {
    return message.templateParameters.map(sanitizeTemplateParameter);
  }

  return [sanitizeTemplateParameter(renderWhatsAppBody(message).replace(/[\r\n\t]+/g, ' '))];
}

function cloudApiMessage(message, config) {
  const base = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: config.to,
  };

  if (config.mode === 'text') {
    return {
      ...base,
      type: 'text',
      text: {
        preview_url: true,
        body: renderWhatsAppBody(message),
      },
    };
  }

  return {
    ...base,
    type: 'template',
    template: {
      name: config.templateName,
      language: { code: config.templateLanguage },
      components: [
        {
          type: 'body',
          parameters: templateParametersForMessage(message).map((value) => ({
            type: 'text',
            text: value,
          })),
        },
      ],
    },
  };
}

function parseResponseBody(responseText) {
  if (!responseText) return null;
  try {
    return JSON.parse(responseText);
  } catch {
    return null;
  }
}

function safeMetaError(responseBody, config) {
  let message = String(responseBody?.error?.message || '').slice(0, 500);
  const sensitiveValues = [config.accessToken, config.phoneNumberId, config.to].filter(Boolean);
  for (const sensitiveValue of sensitiveValues) {
    message = message.split(String(sensitiveValue)).join('[redacted]');
  }
  return message;
}

function stripHtml(value = '') {
  return String(value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatCallMeBotResponse(responseText = '', sensitiveValues = []) {
  let output = stripHtml(responseText).slice(0, 800);
  for (const sensitiveValue of sensitiveValues.filter(Boolean)) {
    const raw = String(sensitiveValue);
    output = output.split(raw).join('[redacted]');
    const digits = raw.replace(/[^\d]/g, '');
    if (digits) output = output.split(digits).join('[redacted]');
    const internationalDigits = raw.startsWith('+') ? raw.slice(1).replace(/[^\d]/g, '') : '';
    if (internationalDigits) output = output.split(internationalDigits).join('[redacted]');
  }
  return output;
}

export function isCallMeBotErrorResponse(responseText = '') {
  const plain = stripHtml(responseText);

  return [
    /^(error|failed|failure)\b/i,
    /\b(apikey|api key|api-key)\s+(?:is\s+)?(invalid|incorrect|wrong|missing)\b/i,
    /\b(apikey|api key|api-key)\s+is\s+invalid\b/i,
    /\binvalid\s+(apikey|api key|api-key)\b/i,
    /\b(apikey|api key|api-key)\s+not\s+(valid|registered)\b/i,
    /\bphone parameter\s+is\s+missing\b/i,
    /\bphone number\s+is\s+missing\b/i,
    /\bmissing\s+phone(?:\s+number)?\b/i,
    /\bphone\s+number\s+(invalid|incorrect|wrong|missing)\b/i,
    /\binvalid\s+phone(?:\s+number)?\b/i,
    /\bbot\s+(?:is\s+)?(?:currently\s+)?full\b/i,
    /\bbot\s+full\b/i,
    /\bdead\s+bot\b/i,
    /\bnot\s+(allowed|authorized|registered)\b/i,
    /\byou\s+(?:are|is)\s+not\s+(?:allowed|authorized|registered)\b/i,
    /\b(?:message|request|query)\s+(?:rejected|denied|blocked|not\s+recognized)\b/i,
  ].some((pattern) => pattern.test(plain));
}

export async function sendWhatsApp(message, config = getWhatsAppConfig(), fetchFn = fetch) {
  const url = new URL(config.apiUrl || CALLMEBOT_WHATSAPP_URL);
  url.searchParams.set('phone', config.phone);
  url.searchParams.set('text', renderWhatsAppBody(message));
  url.searchParams.set('apikey', config.apiKey);

  const response = await fetchFn(url, {
    method: 'GET',
    headers: { accept: 'text/plain, */*' },
  });
  const responseText = await response.text();

  if (!response.ok) {
    throw new Error(`WhatsApp provider request failed: HTTP ${response.status} ${response.statusText}`);
  }

  if (isCallMeBotErrorResponse(responseText)) {
    throw new Error('WhatsApp provider returned an error response. Check API key, phone number, registration, quotas, and CallMeBot status.');
  }

  return {
    provider: 'callmebot',
    statusCode: response.status,
    responseText,
  };
}

export const TELEGRAM_API_URL = 'https://api.telegram.org';

export function getTelegramApiUrl() {
  return (process.env.TELEGRAM_API_URL?.trim() || TELEGRAM_API_URL).replace(/\/+$/, '');
}

export function getTelegramConfig() {
  return {
    botToken: requiredEnv('TELEGRAM_BOT_TOKEN'),
    chatId: requiredEnv('TELEGRAM_CHAT_ID'),
    apiUrl: getTelegramApiUrl(),
  };
}

function safeTelegramError(responseBody, responseText, response, config) {
  let message = String(responseBody?.description || responseText || response.statusText || '').slice(0, 500);
  const sensitiveValues = [config.botToken, config.chatId, `bot${config.botToken}`].filter(Boolean);
  for (const sensitiveValue of sensitiveValues) {
    message = message.split(String(sensitiveValue)).join('[redacted]');
  }
  return message;
}

export async function sendTelegram(message, config = getTelegramConfig(), fetchFn = fetch) {
  const endpoint = `${config.apiUrl || getTelegramApiUrl()}/bot${config.botToken}/sendMessage`;
  const response = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: renderWhatsAppBody(message),
      disable_web_page_preview: false,
    }),
  });
  const responseText = await response.text();
  const responseBody = parseResponseBody(responseText);

  if (!response.ok || responseBody?.ok === false) {
    const providerError = safeTelegramError(responseBody, responseText, response, config);
    throw new Error(
      `Telegram request failed: HTTP ${response.status} ${response.statusText}${providerError ? `: ${providerError}` : ''}`
    );
  }

  return {
    provider: 'telegram',
    statusCode: response.status,
    messageId: responseBody?.result?.message_id || null,
    responseText,
  };
}

export async function listTelegramChats(fetchFn = fetch) {
  const apiUrl = getTelegramApiUrl();
  const botToken = requiredEnv('TELEGRAM_BOT_TOKEN');
  const response = await fetchFn(`${apiUrl}/bot${botToken}/getUpdates`, {
    headers: { accept: 'application/json' },
  });
  const responseText = await response.text();
  const responseBody = parseResponseBody(responseText);

  if (!response.ok || responseBody?.ok === false) {
    const providerError = safeTelegramError(responseBody, responseText, response, { botToken });
    throw new Error(`Could not read Telegram updates: HTTP ${response.status} ${response.statusText}${providerError ? `: ${providerError}` : ''}`);
  }

  const chats = new Map();
  for (const update of responseBody?.result || []) {
    const chat =
      update.message?.chat ||
      update.edited_message?.chat ||
      update.channel_post?.chat ||
      update.edited_channel_post?.chat ||
      update.callback_query?.message?.chat;
    if (!chat?.id) continue;
    chats.set(String(chat.id), {
      id: chat.id,
      type: chat.type || '',
      username: chat.username || '',
      name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.title || '',
    });
  }
  return [...chats.values()];
}

function eventFromMatch(match, eventType = eventTypeForMatch(match)) {
  return {
    match,
    eventType,
    key: eventKey(match, eventType),
    notification: renderWhatsApp(match, eventType),
  };
}

export async function checkOnce(options = {}) {
  const {
    dryRun = false,
    sendExisting = booleanEnv('SEND_EXISTING_ON_START', false),
    stateFile = getStateFile(),
    fetchMatchesFn = fetchMatches,
    sendWhatsAppFn = (notification) => sendTelegram(notification),
    patterns = getTeamPatterns(),
    matchesUrl = getMatchesUrl(),
  } = options;

  const rawMatches = await fetchMatchesFn(matchesUrl);
  const matchingMatches = filterAlAhlyMatches(rawMatches, patterns);
  const state = loadState(stateFile);
  const notifiedKeys = new Set(state.notifiedKeys.map(String));
  const firstRun = !state.seeded;

  let pending = [];

  if (firstRun && !sendExisting) {
    // First run builds a baseline so old matching matches are not messaged unexpectedly.
    for (const match of matchingMatches) {
      notifiedKeys.add(eventKey(match));
    }
  } else {
    pending = matchingMatches
      .map((match) => eventFromMatch(match))
      .filter((event) => !notifiedKeys.has(event.key));
  }

  if (dryRun) {
    return {
      dryRun: true,
      firstRun,
      matchingMatches,
      newMatches: pending,
      pending,
      sent: 0,
      stateFile,
    };
  }

  for (const event of pending) {
    await sendWhatsAppFn(event.notification, event.match, event.eventType);
    notifiedKeys.add(event.key);
    // Checkpoint after every accepted message so a later failure cannot cause
    // earlier alerts in this run to be sent again on the next check.
    saveState({
      ...state,
      seeded: true,
      notifiedKeys: [...notifiedKeys],
    }, stateFile);
  }

  const nextState = {
    ...state,
    seeded: true,
    notifiedKeys: [...notifiedKeys],
  };

  if (firstRun && !sendExisting) {
    // Keep baseline keys added above.
    nextState.notifiedKeys = [...notifiedKeys];
  }

  saveState(nextState, stateFile);

  return {
    dryRun: false,
    firstRun,
    matchingMatches,
    newMatches: pending,
    pending,
    sent: pending.length,
    stateFile,
  };
}

function printMatchingMatches(matchingMatches) {
  if (matchingMatches.length === 0) {
    console.log('No currently listed Al Ahly matches found.');
    return;
  }

  console.log(`Currently listed Al Ahly matches: ${matchingMatches.length}`);
  for (const match of matchingMatches) {
    const id = matchKey(match);
    const teams = `${matchTeam1(match)} vs ${matchTeam2(match)}`;
    const tournament = match.tournament?.nameEn || match.tournament?.nameAr || '';
    const time = renderPlainTime(matchTime(match));
    const status = statusLabel(match);
    console.log(`- ${teams} | ${time} | ${tournament} | ${status} | Match ID: ${id}`);
  }
}

async function runCycle(options = {}) {
  const result = await checkOnce(options);
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] matching=${result.matchingMatches.length} new=${result.newMatches.length} sent=${result.sent}`);
  printMatchingMatches(result.matchingMatches);
  return result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function watch(options = {}) {
  const requestedInterval = numberEnv('CHECK_INTERVAL_SECONDS', 60);
  const intervalSeconds = Math.max(MIN_CHECK_INTERVAL_SECONDS, requestedInterval);
  const intervalMs = intervalSeconds * 1000;

  console.log(`Watching Tazkarti for Al Ahly matches every ${intervalSeconds}s.`);
  console.log(`Source: ${getMatchesUrl()}`);
  console.log(`Match page: ${TAZKARTI_MATCHES_URL}`);
  console.log(`Telegram-only notifications. No booking or payment will be attempted.`);

  let stopping = false;
  process.on('SIGINT', () => {
    stopping = true;
    console.log('\nStopping.');
  });
  process.on('SIGTERM', () => {
    stopping = true;
  });

  while (!stopping) {
    try {
      await runCycle(options);
    } catch (error) {
      console.error(`[${new Date().toISOString()}] check failed: ${error.message}`);
    }

    if (!stopping) await sleep(intervalMs);
  }
}

function loadEnvFile() {
  const envFile = path.join(ROOT, '.env');
  if (!fs.existsSync(envFile)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envFile);
    return;
  }
  throw new Error('process.loadEnvFile is not available. Use Node.js 24+.');
}

async function main() {
  loadEnvFile();

  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const sendExisting = args.has('--send-existing') || booleanEnv('SEND_EXISTING_ON_START', false);

  if (args.has('--print')) {
    const matchingMatches = filterAlAhlyMatches(await fetchMatches(), getTeamPatterns());
    printMatchingMatches(matchingMatches);
    return;
  }

  if (args.has('--telegram-chat-id')) {
    const chats = await listTelegramChats();
    if (chats.length === 0) {
      console.log('No chats found. Open your bot in Telegram, press Start or send /start, then run this again.');
    } else {
      console.log(JSON.stringify(chats, null, 2));
    }
    return;
  }

  if (args.has('--test-telegram') || args.has('--test-whatsapp')) {
    const result = await sendTelegram({
      subject: '[الأهلي] اختبار إشعار',
      text: 'ده اختبار للتأكد إن رسالة المباريات شغالة. مفيش أي حجز أو دفع.',
    });
    console.log('Test Telegram message accepted by Telegram Bot API.');
    console.log(`Telegram message id: ${result.messageId || 'unknown'}`);
    return;
  }

  if (!dryRun) getTelegramConfig();

  const options = { dryRun, sendExisting };

  if (args.has('--once') || args.has('--check-once')) {
    await runCycle(options);
    return;
  }

  await watch(options);
}

const isMain = process.argv[1]
  ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  : false;

if (isMain) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
