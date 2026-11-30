// Funções puras (sem fetch, sem imports de runtime) para o cálculo de horas.
// Mantido assim para poder ser verificado diretamente em Node.

/** America/Sao_Paulo é UTC-3 fixo (sem horário de verão desde 2019). */
export const LOCAL_UTC_OFFSET_HOURS = -3;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const OFFSET_MS = LOCAL_UTC_OFFSET_HOURS * HOUR_MS;

export interface WorkSession {
  id: string;
  itemId: number;
  userEmail: string;
  startMs: number;
  endMs: number;
  /** workItemId gravado dentro do JSON da sessão (pode diferir do item que a guarda). */
  jsonWorkItemId?: number;
  createdBy?: string;
  createdAt?: string;
}

export interface RawHoursItem {
  id: number;
  /** System.WorkItemType; ausente é tratado como "Issue". */
  type?: string;
  title: string;
  state: string;
  description: string;
  workSessionEntry: string | null | undefined;
}

export interface HoursItem {
  id: number;
  title: string;
  state: string;
  description: string;
  /** True quando o item é uma Issue de apontamento; false quando as horas foram lançadas direto no card (Bug, Story…). */
  isIssue: boolean;
  /** Issue: prefixo numérico do título (null se não casar). Outros tipos: o próprio ID. */
  cardNumber: string | null;
  /** Título sem o prefixo "<NR> - " quando casa; título inteiro caso contrário. */
  displayTitle: string;
}

export interface DayRecord {
  sessionId: string;
  item: HoursItem;
  /** Trecho da sessão que cai neste dia local (UTC ms). */
  startMs: number;
  endMs: number;
  hours: number;
  session: WorkSession;
}

export interface DayHours {
  totalHours: number;
  issueCount: number;
  registros: DayRecord[];
}

export interface DayRange {
  /** Dia local inclusivo, YYYY-MM-DD. */
  startDay: string;
  endDay: string;
}

/** Card (Bug/Story) ao qual a Issue de apontamento se refere. */
export interface CardInfo {
  id: number;
  type: string;
  title: string;
  state: string;
}

/** Números de card distintos presentes nos registros. */
export function collectCardNumbers(days: Record<string, DayHours>): string[] {
  const numbers = new Set<string>();
  for (const day of Object.values(days)) {
    for (const record of day.registros) {
      if (record.item.cardNumber) numbers.add(record.item.cardNumber);
    }
  }
  return [...numbers];
}

export interface MonthHours {
  /** Cards por número (vazio quando não foi possível buscar). */
  cards: Record<string, CardInfo>;
  days: Record<string, DayHours>;
  /** Itens sem Custom.WorkSessionEntry utilizável (vazio, JSON inválido ou não-array). */
  ignoredCount: number;
}

// ---------- datas ----------

/** Dia local (YYYY-MM-DD) de um instante UTC. */
export function localDayKey(utcMs: number): string {
  return new Date(utcMs + OFFSET_MS).toISOString().slice(0, 10);
}

/** Instante UTC (ms) da meia-noite local de um dia YYYY-MM-DD. */
export function localDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`) - OFFSET_MS;
}

export function todayKey(nowMs: number = Date.now()): string {
  return localDayKey(nowMs);
}

export function currentMonthKey(nowMs: number = Date.now()): string {
  return localDayKey(nowMs).slice(0, 7);
}

export function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

export function daysOfMonth(monthKey: string): string[] {
  const [y, m] = monthKey.split("-").map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, "0")}`);
}

export function monthRange(monthKey: string): DayRange {
  const days = daysOfMonth(monthKey);
  return { startDay: days[0], endDay: days[days.length - 1] };
}

/** 0 = domingo … 6 = sábado. */
export function weekdayOf(day: string): number {
  return new Date(`${day}T00:00:00.000Z`).getUTCDay();
}

export function isBusinessDay(day: string): boolean {
  const w = weekdayOf(day);
  return w >= 1 && w <= 5;
}

/** HH:MM local de um instante UTC. `asEnd` mostra meia-noite como 24:00. */
export function formatLocalTime(utcMs: number, asEnd = false): string {
  const d = new Date(utcMs + OFFSET_MS);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  if (asEnd && h === 0 && m === 0) return "24:00";
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 8 → "8h"; 7.5 → "7h30"; 0 → "0h". */
export function formatHours(hours: number): string {
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h}h` : `${h}h${String(m).padStart(2, "0")}`;
}

// ---------- parsing ----------

/** "782055 - Documentação" → cardNumber "782055". Sem match: cardNumber null e título inteiro. */
export function parseTitle(title: string): { cardNumber: string | null; displayTitle: string } {
  const match = /^\s*(\d+)\s*-\s*/.exec(title);
  if (!match) return { cardNumber: null, displayTitle: title };
  return { cardNumber: match[1], displayTitle: title.slice(match[0].length) };
}

export function toHoursItem(raw: RawHoursItem): HoursItem {
  const isIssue = (raw.type ?? "Issue") === "Issue";
  // Em Bug/Story o item é o próprio card: o título dele não tem o prefixo "<NR> - ".
  const { cardNumber, displayTitle } = isIssue
    ? parseTitle(raw.title)
    : { cardNumber: String(raw.id), displayTitle: raw.title };
  return {
    id: raw.id,
    title: raw.title,
    state: raw.state,
    description: raw.description,
    isIssue,
    cardNumber,
    displayTitle,
  };
}

const HTML_ENTITIES: Array<[RegExp, string]> = [
  [/&quot;|&#0*34;|&#x0*22;/gi, '"'],
  [/&#0*39;|&#x0*27;|&apos;/gi, "'"],
  [/&lt;/gi, "<"],
  [/&gt;/gi, ">"],
  [/&nbsp;|&#0*160;/gi, " "],
  [/&amp;/gi, "&"], // por último, para não decodificar duas vezes
];

/**
 * Converte o texto de Custom.WorkSessionEntry em array. O campo é long text e o ADO pode
 * entregá-lo com entidades HTML (&quot;), então tenta o JSON puro e depois decodificado.
 */
export function decodeSessionEntry(raw: string | null | undefined): unknown[] | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;

  const attempts = [raw.trim()];
  const decoded = HTML_ENTITIES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), raw.trim());
  if (decoded !== attempts[0]) attempts.push(decoded);

  for (const text of attempts) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // tenta a próxima variante
    }
  }
  return null;
}

/** True quando o campo está vazio ou não é um JSON de array de sessões. */
export function isUnusableSessionEntry(raw: string | null | undefined): boolean {
  return decodeSessionEntry(raw) === null;
}

/**
 * Lê Custom.WorkSessionEntry e devolve só as sessões do e-mail informado.
 * Nunca lança: campo vazio ou JSON inválido resultam em { sessions: [], ignored: true }.
 */
export function parseSessions(
  raw: string | null | undefined,
  myEmail: string,
  itemId?: number,
): { sessions: WorkSession[]; ignored: boolean } {
  const parsed = decodeSessionEntry(raw);
  if (!parsed) return { sessions: [], ignored: true };

  const me = myEmail.trim().toLowerCase();
  const sessions: WorkSession[] = [];

  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.userEmail !== "string" || e.userEmail.trim().toLowerCase() !== me) continue;
    if (typeof e.start !== "string" || typeof e.end !== "string") continue;

    const startMs = Date.parse(e.start);
    const endMs = Date.parse(e.end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;

    const id = typeof e.id === "string" ? e.id : `${itemId ?? e.workItemId}-${startMs}`;
    const resolvedItemId = itemId ?? (typeof e.workItemId === "number" ? e.workItemId : NaN);
    if (!Number.isFinite(resolvedItemId)) continue;

    sessions.push({
      id,
      itemId: resolvedItemId,
      userEmail: e.userEmail,
      startMs,
      endMs,
      jsonWorkItemId: typeof e.workItemId === "number" ? e.workItemId : undefined,
      createdBy: typeof e.createdBy === "string" ? e.createdBy : undefined,
      createdAt: typeof e.createdAt === "string" ? e.createdAt : undefined,
    });
  }

  return { sessions, ignored: false };
}

// ---------- agrupamento ----------

/** Divide uma sessão nos dias locais que ela toca. */
export function splitByLocalDay(startMs: number, endMs: number): Array<{ day: string; startMs: number; endMs: number }> {
  const parts: Array<{ day: string; startMs: number; endMs: number }> = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const day = localDayKey(cursor);
    const nextMidnight = localDayStartMs(day) + DAY_MS;
    const partEnd = Math.min(endMs, nextMidnight);
    parts.push({ day, startMs: cursor, endMs: partEnd });
    cursor = partEnd;
  }
  return parts;
}

/**
 * Agrupa sessões por dia local. As horas vêm de (end − start), nunca de ActualHours.
 * Com `range`, descarta os trechos fora do período.
 */
export function groupByDay(
  sessions: WorkSession[],
  items: HoursItem[],
  range?: DayRange,
): Record<string, DayHours> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const result: Record<string, DayHours> = {};
  const issuesPerDay = new Map<string, Set<number>>();

  for (const session of sessions) {
    const item = byId.get(session.itemId);
    if (!item) continue;

    for (const part of splitByLocalDay(session.startMs, session.endMs)) {
      if (range && (part.day < range.startDay || part.day > range.endDay)) continue;

      const hours = (part.endMs - part.startMs) / HOUR_MS;
      const bucket = (result[part.day] ??= { totalHours: 0, issueCount: 0, registros: [] });
      bucket.totalHours += hours;
      bucket.registros.push({ sessionId: session.id, item, startMs: part.startMs, endMs: part.endMs, hours, session });

      const set = issuesPerDay.get(part.day) ?? new Set<number>();
      set.add(item.id);
      issuesPerDay.set(part.day, set);
    }
  }

  for (const [day, bucket] of Object.entries(result)) {
    bucket.issueCount = issuesPerDay.get(day)?.size ?? 0;
    bucket.registros.sort((a, b) => a.startMs - b.startMs);
  }

  return result;
}

/** Pipeline completo e puro: itens crus → horas do mês. */
export function buildMonthHours(rawItems: RawHoursItem[], myEmail: string, monthKey: string): MonthHours {
  const items: HoursItem[] = [];
  const sessions: WorkSession[] = [];
  let ignoredCount = 0;

  for (const raw of rawItems) {
    const parsed = parseSessions(raw.workSessionEntry, myEmail, raw.id);
    if (parsed.ignored) {
      ignoredCount += 1;
      continue;
    }
    items.push(toHoursItem(raw));
    sessions.push(...parsed.sessions);
  }

  return { days: groupByDay(sessions, items, monthRange(monthKey)), cards: {}, ignoredCount };
}

// ---------- descrição ----------

/** Texto dos <li> da descrição (HTML do ADO), sem nunca injetar HTML na página. */
export function extractActivities(html: string | null | undefined): string[] {
  if (!html || typeof DOMParser === "undefined") return [];
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.querySelectorAll("li"))
    .map((li) => (li.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter((text) => text.length > 0);
}
