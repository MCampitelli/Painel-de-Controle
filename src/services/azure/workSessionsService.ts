import { APP_CONFIG } from "../../config/appConfig";
import { DATA_SOURCE } from "../../config/dataSource";
import { buildMockRawItems, MOCK_USER_EMAIL } from "../../data/mockWorkSessions";
import { ApiServiceError } from "../errors/apiErrorMapper";
import { fetchAzure, testAzureDevOpsConnection } from "./azureDevOpsService";
import {
  buildMonthHours,
  collectCardNumbers,
  decodeSessionEntry,
  type CardInfo,
  isUnusableSessionEntry,
  localDayStartMs,
  monthRange,
  type MonthHours,
  type RawHoursItem,
} from "./workSessionsUtils";

const BATCH_SIZE = 200;
const DAY_MS = 86_400_000;

const HOURS_FIELDS = [
  "System.Id",
  "System.WorkItemType",
  "System.Title",
  "System.State",
  "System.Description",
  "System.ChangedDate",
  "Custom.WorkSessionEntry",
  "Custom.ActualHours",
] as const;

interface WiqlResponse {
  workItems: Array<{ id: number }>;
}

interface RawBatchItem {
  id: number;
  fields: Record<string, unknown>;
}

interface BatchResponse {
  value: RawBatchItem[];
}

// Cache em memória por usuário + mês.
const monthCache = new Map<string, MonthHours>();
let cachedEmail: { pat: string; email: string } | null = null;

function toRaw(item: RawBatchItem): RawHoursItem {
  const f = item.fields;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    id: item.id,
    type: str(f["System.WorkItemType"]) || undefined,
    title: str(f["System.Title"]),
    state: str(f["System.State"]),
    description: str(f["System.Description"]),
    workSessionEntry: typeof f["Custom.WorkSessionEntry"] === "string" ? (f["Custom.WorkSessionEntry"] as string) : null,
  };
}

async function resolveMyEmail(pat: string): Promise<string> {
  if (cachedEmail?.pat === pat) return cachedEmail.email;
  const { login } = await testAzureDevOpsConnection(pat);
  if (!login.includes("@")) {
    throw new ApiServiceError("Não foi possível identificar seu e-mail no Azure DevOps.");
  }
  cachedEmail = { pat, email: login };
  return login;
}

async function runWiql(pat: string, query: string): Promise<number[]> {
  const response = await fetchAzure<WiqlResponse>(`/${APP_CONFIG.azureDevOps.project}/_apis/wit/wiql?api-version=7.1`, pat, {
    method: "POST",
    body: JSON.stringify({ query }),
  });
  return response.workItems.map((w) => w.id);
}

/**
 * Itens (de qualquer tipo: Issue, Bug, Story…) que podem ter sessões minhas no mês.
 * A: o campo de sessões menciona meu e-mail (independe de tipo e de quem é o responsável).
 * B: itens que já foram atribuídos a mim. A união das duas cobre falhas de cada uma;
 * quem realmente é meu é decidido depois, pelo userEmail de cada sessão.
 */
async function queryWorkItemIds(pat: string, monthKey: string, email: string): Promise<number[]> {
  const { startDay } = monthRange(monthKey);
  const since = new Date(localDayStartMs(startDay) - DAY_MS).toISOString().slice(0, 10);
  const project = APP_CONFIG.azureDevOps.project;
  const base = `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = '${project}' AND [System.ChangedDate] >= '${since}'`;
  const order = " ORDER BY [System.ChangedDate] DESC";
  const safeEmail = email.replace(/'/g, "''");

  const ids = new Set<number>();

  try {
    (await runWiql(pat, `${base} AND [Custom.WorkSessionEntry] CONTAINS '${safeEmail}'${order}`)).forEach((id) => ids.add(id));
  } catch {
    // CONTAINS em campo long text pode não ser aceito; a consulta B cobre.
  }

  try {
    (await runWiql(pat, `${base} AND EVER [System.AssignedTo] = @Me${order}`)).forEach((id) => ids.add(id));
  } catch {
    (await runWiql(pat, `${base} AND [System.AssignedTo] = @Me${order}`)).forEach((id) => ids.add(id));
  }

  return [...ids];
}

async function fetchBatch(pat: string, ids: number[]): Promise<RawHoursItem[]> {
  const project = APP_CONFIG.azureDevOps.project;
  const result: RawHoursItem[] = [];

  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const response = await fetchAzure<BatchResponse>(`/${project}/_apis/wit/workitemsbatch?api-version=7.1`, pat, {
      method: "POST",
      body: JSON.stringify({ ids: ids.slice(i, i + BATCH_SIZE), fields: HOURS_FIELDS }),
    });
    response.value.forEach((item) => result.push(toRaw(item)));
  }
  return result;
}

/**
 * Se o campo (long text) vier com JSON inválido no batch, pode ter sido truncado:
 * refaz a leitura do item individualmente. Campo realmente vazio não é refeito.
 */
async function refetchTruncated(pat: string, items: RawHoursItem[]): Promise<RawHoursItem[]> {
  const project = APP_CONFIG.azureDevOps.project;
  const fields = HOURS_FIELDS.join(",");

  return Promise.all(
    items.map(async (item) => {
      const entry = item.workSessionEntry;
      const suspicious = typeof entry === "string" && entry.trim() !== "" && isUnusableSessionEntry(entry);
      if (!suspicious) return item;
      try {
        const single = await fetchAzure<RawBatchItem>(
          `/${project}/_apis/wit/workitems/${item.id}?fields=${encodeURIComponent(fields)}&api-version=7.1`,
          pat,
        );
        return toRaw({ id: item.id, fields: single.fields });
      } catch {
        return item;
      }
    }),
  );
}

/** Busca tipo/título/estado dos cards. Falha aqui não derruba a tela: os cards só ficam sem título. */
async function fetchCards(pat: string, numbers: string[]): Promise<Record<string, CardInfo>> {
  const cards: Record<string, CardInfo> = {};
  const ids = numbers.map(Number).filter((n) => Number.isInteger(n) && n > 0);

  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    try {
      const response = await fetchAzure<BatchResponse>("/_apis/wit/workitemsbatch?api-version=7.1", pat, {
        method: "POST",
        body: JSON.stringify({
          ids: ids.slice(i, i + BATCH_SIZE),
          fields: ["System.Id", "System.WorkItemType", "System.Title", "System.State"],
        }),
      });
      for (const item of response.value) {
        const f = item.fields;
        const str = (v: unknown) => (typeof v === "string" ? v : "");
        cards[String(item.id)] = {
          id: item.id,
          type: str(f["System.WorkItemType"]),
          title: str(f["System.Title"]),
          state: str(f["System.State"]),
        };
      }
    } catch {
      // segue sem os dados deste lote
    }
  }
  return cards;
}

export function clearHoursCache(): void {
  monthCache.clear();
}

export async function getMyHours(pat: string, monthKey: string, forceRefresh = false): Promise<MonthHours> {
  if (DATA_SOURCE === "mock") {
    const base = buildMonthHours(buildMockRawItems(monthKey), MOCK_USER_EMAIL, monthKey);
    const cards: Record<string, CardInfo> = {};
    collectCardNumbers(base.days).forEach((n, i) => {
      cards[n] = { id: Number(n), type: i % 2 === 0 ? "Bug" : "Story", title: `Card fictício ${n}`, state: "Active" };
    });
    return { ...base, cards };
  }

  const email = await resolveMyEmail(pat);
  const cacheKey = `${email.toLowerCase()}|${monthKey}`;
  if (!forceRefresh) {
    const hit = monthCache.get(cacheKey);
    if (hit) return hit;
  }

  const ids = await queryWorkItemIds(pat, monthKey, email);
  const raw = ids.length ? await refetchTruncated(pat, await fetchBatch(pat, ids)) : [];
  const base = buildMonthHours(raw, email, monthKey);
  const hours: MonthHours = { ...base, cards: await fetchCards(pat, collectCardNumbers(base.days)) };

  monthCache.set(cacheKey, hours);
  return hours;
}
