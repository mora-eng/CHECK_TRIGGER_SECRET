// Cloudflare Worker: scheduled Al Ahly match alerts from Tazkarti to Telegram.
// No booking, payment, purchase, CAPTCHA bypass, rate-limit bypass, or account action.

export const DEFAULT_MATCHES_URL = 'https://tazkarti.com/data/matches-list-json.json';
export const TAZKARTI_MATCHES_URL = 'https://tazkarti.com/#/matches';
export const TELEGRAM_API_URL = 'https://api.telegram.org';
export const STATE_KEY = 'al-ahly-ticket-alert-state';
export const STATUS_KEY = 'al-ahly-ticket-alert-status';
export const MATCHES_CACHE_SECONDS = 60;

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
  const normalizedPatterns = patterns.map((pattern) => canonicalText(pattern)).filter(Boolean);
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
  return Array.isArray(matches) ? matches.filter((match) => isAlAhlyMatch(match, patterns)) : [];
}

function matchId(match) {
  return firstText(match.matchId, match.refeMatch, match.id);
}

function simpleHash(value = '') {
  let hash = 2166136261;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function matchKey(match) {
  if (matchId(match)) return matchId(match);
  return `fingerprint-${simpleHash(JSON.stringify({
    teamName1: matchTeam1(match),
    teamName2: matchTeam2(match),
    kickOffTime: match.kickOffTime || match.date || '',
    tournament: match.tournament?.nameEn || match.tournament?.nameAr || '',
    stadiumName: match.stadiumName || match.stadiumNameAr || '',
  }))}`;
}

export function eventTypeForMatch(match) {
  return Number(match.matchStatus) === 1 ? 'booking-open' : 'listed';
}

export function eventKey(match, eventType = eventTypeForMatch(match)) {
  return `${matchKey(match)}:${eventType}`;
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

export function renderTelegramMessage(match, eventType = eventTypeForMatch(match)) {
  const team1 = matchTeam1(match);
  const team2 = matchTeam2(match);
  const teams = `${team1} ضد ${team2}`;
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

  return `${subject}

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
}

function emptyState() {
  return { version: 1, seeded: false, notifiedKeys: [], lastCheckedAt: null };
}

async function loadState(kv) {
  const stored = await kv.get(STATE_KEY, 'json');
  if (!stored || typeof stored !== 'object') return emptyState();
  return {
    ...emptyState(),
    ...stored,
    notifiedKeys: Array.isArray(stored.notifiedKeys) ? stored.notifiedKeys.map(String) : [],
  };
}

async function saveState(kv, state) {
  const output = {
    ...state,
    version: 1,
    notifiedKeys: [...new Set((state.notifiedKeys || []).map(String))].sort(),
    lastCheckedAt: new Date().toISOString(),
  };
  await kv.put(STATE_KEY, JSON.stringify(output));
  return output;
}

function parseResponseBody(responseText) {
  if (!responseText) return null;
  try {
    return JSON.parse(responseText);
  } catch {
    return null;
  }
}

function safeTelegramError(responseBody, responseText, response, config) {
  let message = String(responseBody?.description || responseText || response.statusText || '').slice(0, 500);
  const sensitiveValues = [config.botToken, config.chatId, `bot${config.botToken}`].filter(Boolean);
  for (const sensitiveValue of sensitiveValues) {
    message = message.split(String(sensitiveValue)).join('[redacted]');
  }
  return message;
}

export async function sendTelegram(messageText, config, fetchFn = fetch) {
  const apiUrl = (config.apiUrl || TELEGRAM_API_URL).replace(/\/+$/, '');
  const response = await fetchFn(`${apiUrl}/bot${config.botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      chat_id: config.chatId,
      text: typeof messageText === 'string' ? messageText : renderTelegramMessage(messageText),
      disable_web_page_preview: false,
    }),
  });
  const responseText = await response.text();
  const responseBody = parseResponseBody(responseText);

  if (!response.ok || responseBody?.ok === false) {
    const providerError = safeTelegramError(responseBody, responseText, response, config);
    throw new Error(`Telegram request failed: HTTP ${response.status} ${response.statusText}${providerError ? `: ${providerError}` : ''}`);
  }

  return { messageId: responseBody?.result?.message_id || null };
}

function telegramConfig(env) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('Missing required environment variable: TELEGRAM_BOT_TOKEN');
  if (!env.TELEGRAM_CHAT_ID) throw new Error('Missing required environment variable: TELEGRAM_CHAT_ID');
  return {
    botToken: env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_CHAT_ID,
    apiUrl: env.TELEGRAM_API_URL || TELEGRAM_API_URL,
  };
}

export async function fetchMatches(matchesUrl = DEFAULT_MATCHES_URL, fetchFn = fetch) {
  const response = await fetchFn(matchesUrl, {
    headers: {
      accept: 'application/json',
      'user-agent': 'AlAhlyTicketAlert/1.0 read-only personal match check',
    },
  });
  if (!response.ok) throw new Error(`Tazkarti request failed: HTTP ${response.status} ${response.statusText}`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Tazkarti response was not a JSON array.');
  return data;
}

function publicErrorMessage(error, env = {}) {
  let message = String(error?.message || error || 'unknown error').slice(0, 500);
  for (const sensitiveValue of [env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, env.CHECK_TRIGGER_SECRET].filter(Boolean)) {
    message = message.split(String(sensitiveValue)).join('[redacted]');
  }
  return message;
}

async function writeScheduledStatus(env, status) {
  try {
    if (!env.MATCHES_KV) return;
    await env.MATCHES_KV.put(STATUS_KEY, JSON.stringify(status));
  } catch (statusError) {
    console.error(`status checkpoint failed: ${publicErrorMessage(statusError, env)}`);
  }
}

function eventFromMatch(match, eventType = eventTypeForMatch(match)) {
  return { match, eventType, key: eventKey(match, eventType), message: renderTelegramMessage(match, eventType) };
}

export async function checkOnce(env, options = {}) {
  const kv = options.kv || env.MATCHES_KV;
  if (!kv) throw new Error('Missing required Cloudflare KV binding: MATCHES_KV');

  const fetchMatchesFn = options.fetchMatchesFn || ((url) => fetchMatches(url, options.fetchFn || fetch));
  const sendTelegramFn = options.sendTelegramFn || ((message) => sendTelegram(message, telegramConfig(env), options.fetchFn || fetch));
  const sendExisting = options.sendExisting ?? String(env.SEND_EXISTING_ON_START || '').toLowerCase() === 'true';
  const patterns = options.patterns || env.TEAM_PATTERNS?.split(',').map((pattern) => pattern.trim()).filter(Boolean) || DEFAULT_TEAM_PATTERNS;
  const matchesUrl = options.matchesUrl || env.MATCHES_URL || DEFAULT_MATCHES_URL;

  const rawMatches = await fetchMatchesFn(matchesUrl);
  const matchingMatches = filterAlAhlyMatches(rawMatches, patterns);
  const state = await loadState(kv);
  const notifiedKeys = new Set(state.notifiedKeys);
  const firstRun = !state.seeded;
  let pending = [];

  if (firstRun && !sendExisting) {
    for (const match of matchingMatches) notifiedKeys.add(eventKey(match));
  } else {
    pending = matchingMatches
      .map((match) => eventFromMatch(match))
      .filter((event) => !notifiedKeys.has(event.key));
  }

  for (const event of pending) {
    await sendTelegramFn(event.message, event.match, event.eventType);
    notifiedKeys.add(event.key);
    await saveState(kv, { ...state, seeded: true, notifiedKeys: [...notifiedKeys] });
  }

  await saveState(kv, { ...state, seeded: true, notifiedKeys: [...notifiedKeys] });

  return {
    matchingMatches,
    pending,
    matchingCount: matchingMatches.length,
    newCount: pending.length,
    sentCount: pending.length,
    firstRun,
    stateFile: null,
  };
}

export default {
  async scheduled(_event, env, _context) {
    const checkedAt = new Date().toISOString();
    try {
      const result = await checkOnce(env);
      const status = {
        checkedAt,
        ok: true,
        matchingCount: result.matchingCount,
        newCount: result.newCount,
        sentCount: result.sentCount,
        firstRun: result.firstRun,
      };
      console.log(`check complete matching=${result.matchingCount} new=${result.newCount} sent=${result.sentCount}`);
      await writeScheduledStatus(env, status);
    } catch (error) {
      const message = publicErrorMessage(error, env);
      console.error(`check failed: ${message}`);
      await writeScheduledStatus(env, { checkedAt, ok: false, error: message });
      throw error;
    }
  },

  async fetch(request, env, context) {
    const url = new URL(request.url);

    // Public matching-data proxy for browser/iPhone web clients. Tazkarti's
    // JSON does not send CORS headers; no account, cookie, secret, or private
    // data is forwarded. Source matching data is public.
    if (url.pathname === '/matches') {
      const corsHeaders = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'accept',
      };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
      if (request.method !== 'GET') return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: corsHeaders });

      const cache = typeof caches !== 'undefined' ? caches.default : null;
      const cacheKey = new Request(`${url.origin}/matches-cache`, { method: 'GET' });

      if (cache) {
        try {
          const cachedResponse = await cache.match(cacheKey);
          if (cachedResponse) return cachedResponse.clone();
        } catch (cacheReadError) {
          console.warn(`matches cache read failed: ${String(cacheReadError.message || cacheReadError).slice(0, 200)}`);
        }
      }

      try {
        const sourceUrl = new URL(DEFAULT_MATCHES_URL);
        const response = await fetch(sourceUrl, {
          headers: {
            accept: 'application/json',
            'user-agent': 'AlAhlyTicketAlert/1.0 read-only personal match check',
          },
        });
        if (!response.ok) throw new Error(`Tazkarti request failed: HTTP ${response.status}`);
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('Tazkarti response was not a JSON array.');

        const jsonResponse = new Response(JSON.stringify(data), {
          status: 200,
          headers: {
            ...corsHeaders,
            'content-type': 'application/json; charset=utf-8',
            'cache-control': `public, max-age=${MATCHES_CACHE_SECONDS}, stale-while-revalidate=30`,
          },
        });

        if (cache && context?.waitUntil) {
          context.waitUntil(
            cache.put(cacheKey, jsonResponse.clone()).catch((cacheWriteError) => {
              console.warn(`matches cache write failed: ${String(cacheWriteError.message || cacheWriteError).slice(0, 200)}`);
            }),
          );
        }

        return jsonResponse;
      } catch (error) {
        return new Response(JSON.stringify({ error: 'matches_unavailable', message: String(error.message || error).slice(0, 200) }), {
          status: 502,
          headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8' },
        });
      }
    }

    // Protected diagnostic/manual trigger. Without CHECK_TRIGGER_SECRET and
    // Authorization: Bearer <secret>, this endpoint cannot invoke checks.
    if (url.pathname === '/check') {
      if (!env.CHECK_TRIGGER_SECRET) return new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404 });
      const authorization = request.headers.get('authorization') || '';
      if (authorization !== `Bearer ${env.CHECK_TRIGGER_SECRET}`) {
        return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }

      try {
        const result = await checkOnce(env);
        return new Response(JSON.stringify({
          ok: true,
          matchingCount: result.matchingCount,
          newCount: result.newCount,
          sentCount: result.sentCount,
          firstRun: result.firstRun,
        }), { headers: { 'content-type': 'application/json' }, status: 200 });
      } catch (error) {
        let message = String(error.message || error).slice(0, 500);
        for (const sensitiveValue of [env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, env.CHECK_TRIGGER_SECRET].filter(Boolean)) {
          message = message.split(String(sensitiveValue)).join('[redacted]');
        }
        console.error(`manual check failed: ${message}`);
        return new Response(JSON.stringify({ ok: false, error: message }), {
          headers: { 'content-type': 'application/json' },
          status: 500,
        });
      }
    }

    // Safe health check only. It does not run a check or reveal secrets.
    return new Response(JSON.stringify({ ok: true, app: 'al-ahly-ticket-alert' }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
      // Do not expose configuration.
    });
  },
};
