import { APP_CONFIG } from "../../config/appConfig";
import type { BugByModule, WorkItem } from "../../types";
import type { ApiUserIdentity, AzureDevOpsWorkItemRaw } from "../../types/integrations";
import { ApiServiceError, mapAzureError } from "../errors/apiErrorMapper";
import { aggregateBugsByModule, normalizeWorkItem } from "./azureNormalizer";

interface AzureConnectionDataResponse {
  authenticatedUser?: {
    uniqueName?: string;
    providerDisplayName?: string;
    properties?: {
      Account?: { $value?: string };
    };
  };
}

interface WiqlResponse {
  workItems: Array<{ id: number }>;
}

interface QueryByIdResponse {
  _links?: {
    wiql?: {
      href?: string;
    };
  };
}

interface WorkItemsBatchResponse {
  value: AzureDevOpsWorkItemRaw[];
}

const WORK_ITEMS_BATCH_SIZE = 200;
const WORK_ITEM_FIELDS_PRIMARY = [
  "System.Id",
  "System.WorkItemType",
  "System.Title",
  "System.AssignedTo",
  "System.State",
  "System.Tags",
  "System.BoardColumn",
  "System.CreatedDate",
  "System.ChangedDate",
  "Custom.ExternalId",
  "Custom.OriginalImpactedFunctionality",
] as const;

const WORK_ITEM_FIELDS_FALLBACK = [
  "System.Id",
  "System.WorkItemType",
  "System.Title",
  "System.AssignedTo",
  "System.State",
  "System.Tags",
  "System.BoardColumn",
  "System.CreatedDate",
  "System.ChangedDate",
  "Custom.ExternalId",
] as const;

export function azureAuthHeader(pat: string): string {
  return `Basic ${btoa(`:${pat}`)}`;
}

export function buildAzureUrl(path: string): string {
  return `https://dev.azure.com/${APP_CONFIG.azureDevOps.organization}${path}`;
}

export async function fetchAzure<T>(path: string, pat: string, init?: RequestInit): Promise<T> {
  const response = await fetch(buildAzureUrl(path), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: azureAuthHeader(pat),
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    throw mapAzureError(response.status);
  }

  return (await response.json()) as T;
}

const GUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/**
 * Resolve o ID da query a ser usada: a URL/ID informado pelo usuario ou, se vazio,
 * o padrao da aplicacao.
 */
export function resolveQueryId(customQueryUrl?: string): string {
  const custom = customQueryUrl?.trim();
  if (custom) {
    const match = custom.match(GUID_PATTERN);
    if (!match) {
      throw new ApiServiceError(
        "URL da query invalida. Cole o link completo da sua query do Azure DevOps (ou apenas o ID).",
      );
    }
    return match[0];
  }

  const defaultId = APP_CONFIG.azureDevOps.queryId?.trim();
  if (!defaultId) {
    throw new ApiServiceError("Nenhuma Query do Azure DevOps foi configurada.");
  }
  return defaultId;
}

async function fetchSavedQuery(pat: string, queryId: string, isCustom: boolean): Promise<QueryByIdResponse> {
  const queryPath = `/${APP_CONFIG.azureDevOps.project}/_apis/wit/queries/${queryId}?api-version=7.1`;
  const queryUrl = buildAzureUrl(queryPath);
  const queryResponse = await fetch(queryUrl, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: azureAuthHeader(pat),
    },
  });

  console.info("[Azure DevOps] Buscando query salva:", queryUrl);
  console.info("[Azure DevOps] Status HTTP da query salva:", queryResponse.status);

  if (queryResponse.status === 404) {
    throw new ApiServiceError(
      isCustom
        ? "Query nao encontrada. Confira a URL informada e se voce tem acesso a ela no projeto EMR."
        : "Query padrao nao encontrada ou sem acesso (provavelmente privada). Informe a URL de uma query sua em Configuracoes.",
    );
  }

  if (!queryResponse.ok) {
    throw mapAzureError(queryResponse.status);
  }

  return (await queryResponse.json()) as QueryByIdResponse;
}

async function getWorkItemIdsFromConfiguredQuery(pat: string, customQueryUrl?: string): Promise<number[]> {
  const queryId = resolveQueryId(customQueryUrl);
  const queryResult = await fetchSavedQuery(pat, queryId, Boolean(customQueryUrl?.trim()));
  const wiqlUrl = queryResult._links?.wiql?.href?.trim();

  if (!wiqlUrl) {
    throw new ApiServiceError("A query salva nao retornou o link WIQL.");
  }

  const wiqlResponse = await fetch(wiqlUrl, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: azureAuthHeader(pat),
    },
  });

  console.info("[Azure DevOps] Executando link WIQL da query salva:", wiqlUrl);
  console.info("[Azure DevOps] Status HTTP da execucao WIQL:", wiqlResponse.status);

  if (!wiqlResponse.ok) {
    throw mapAzureError(wiqlResponse.status);
  }

  const wiqlResult = (await wiqlResponse.json()) as WiqlResponse;
  console.info("[Azure DevOps] Work Items retornados pela query:", wiqlResult.workItems.length);

  return wiqlResult.workItems.map((item) => item.id);
}

async function getWorkItemsByIds(ids: number[], pat: string): Promise<WorkItem[]> {
  if (!ids.length) return [];

  const normalized: WorkItem[] = [];
  for (let index = 0; index < ids.length; index += WORK_ITEMS_BATCH_SIZE) {
    const batchIds = ids.slice(index, index + WORK_ITEMS_BATCH_SIZE);
    const endpoint = `/${APP_CONFIG.azureDevOps.project}/_apis/wit/workitemsbatch?api-version=7.1`;

    let batchResponse = await fetch(buildAzureUrl(endpoint), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: azureAuthHeader(pat),
      },
      body: JSON.stringify({
        ids: batchIds,
        fields: WORK_ITEM_FIELDS_PRIMARY,
      }),
    });

    if (batchResponse.status === 400) {
      console.warn("[Azure DevOps] workitemsbatch retornou 400 com campos customizados. Tentando fallback de campos.");
      batchResponse = await fetch(buildAzureUrl(endpoint), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: azureAuthHeader(pat),
        },
        body: JSON.stringify({
          ids: batchIds,
          fields: WORK_ITEM_FIELDS_FALLBACK,
        }),
      });
    }

    if (!batchResponse.ok) {
      throw mapAzureError(batchResponse.status);
    }

    const response = (await batchResponse.json()) as WorkItemsBatchResponse;

    response.value.forEach((item) => normalized.push(normalizeWorkItem(item)));
  }

  return normalized;
}

export async function testAzureDevOpsConnection(
  pat: string,
  customQueryUrl?: string,
): Promise<ApiUserIdentity> {
  const response = await fetchAzure<AzureConnectionDataResponse>(
    `/_apis/connectionData?connectOptions=1&lastChangeId=-1&lastChangeId64=-1&api-version=7.1-preview.1`,
    pat
  );

  const login =
    response.authenticatedUser?.uniqueName?.trim() ||
    response.authenticatedUser?.properties?.Account?.$value?.trim();
  const displayName =
    response.authenticatedUser?.providerDisplayName?.trim();

  // Valida tambem o acesso a query, para que o erro apareca ja ao testar/salvar.
  // So e feito quando o teste e chamado com o parametro (nao no uso interno de workSessionsService).
  if (customQueryUrl !== undefined) {
    await fetchSavedQuery(pat, resolveQueryId(customQueryUrl), Boolean(customQueryUrl.trim()));
  }

  return {
    login: login || "Usuario Azure DevOps",
    displayName: displayName || login || "Usuario Azure DevOps",
  };
}

export async function getMyWorkItems(pat: string, customQueryUrl?: string): Promise<WorkItem[]> {
  await testAzureDevOpsConnection(pat);
  const queryIds = await getWorkItemIdsFromConfiguredQuery(pat, customQueryUrl);

  const items = await getWorkItemsByIds(queryIds, pat);

  return items;
}

export async function getBugs(pat: string, customQueryUrl?: string): Promise<WorkItem[]> {
  const items = await getMyWorkItems(pat, customQueryUrl);
  return items.filter((item) => item.type === "Bug");
}

export async function getStories(pat: string, customQueryUrl?: string): Promise<WorkItem[]> {
  const items = await getMyWorkItems(pat, customQueryUrl);
  return items.filter((item) => item.type === "Story");
}

export async function getWorkItemDetails(id: number, pat: string): Promise<WorkItem | null> {
  const items = await getWorkItemsByIds([id], pat);
  return items[0] ?? null;
}

export async function getBugsByModule(pat: string, customQueryUrl?: string): Promise<BugByModule[]> {
  const bugs = await getBugs(pat, customQueryUrl);
  return aggregateBugsByModule(bugs);
}
