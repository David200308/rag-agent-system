/**
 * Client-side API layer.
 *
 * Architecture:
 *   Browser  ──native fetch──►  Next.js API routes  ──undici──►  Spring Boot :8081
 *
 * This file:
 *  - Uses the native Fetch API (no external HTTP library in the browser)
 *  - Exports TanStack Query option factories (queryOptions / mutationOptions)
 *    for full type-safety and centralised cache-key management
 */
import { queryOptions, type MutationOptions } from "@tanstack/react-query";
import type {
  AgentPattern, AgentRole, NodeKind, TeamExecMode,
  Workflow, WorkflowAgent, WorkflowEdgeDto, WorkflowRun, WorkflowRunLog, WorkflowVersion,
  AgentRequest,
  AgentResponse,
  AccessType,
  BackendConversation,
  BackendMessage,
  ConversationShare,
  CreateScheduleRequest,
  IngestionResult,
  KnowledgeSourceEntry,
  ModelConfig,
  PersistentSandbox,
  SandboxDirectory,
  SandboxQuota,
  SandboxPoolStatus,
  ActiveEphemeralSandbox,
  ScheduledMessage,
  ShareMetaResponse,
  ShareMode,
  Skill,
  SkillVersion,
  UpdateScheduleRequest,
  ScheduleRun,
  WorkflowSchedule,
  CreateWorkflowScheduleRequest,
} from "@/types/agent";
import type {
  AlertsResponse,
  CreatePriceAlertRequest,
  PriceAlert,
  UpdateAlertRequest,
} from "@/types/alerts";

// ── Fetch helpers ─────────────────────────────────────────────────────────────

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${text}`);
  }
  return res.json() as Promise<T>;
}

async function postForm<T>(url: string, form: FormData, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { method: "POST", body: form, signal });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${res.statusText}: ${text}`);
  }
  return res.json() as Promise<T>;
}

// ── Raw API functions ─────────────────────────────────────────────────────────

export async function queryAgent(payload: AgentRequest, signal?: AbortSignal): Promise<AgentResponse> {
  return postJson<AgentResponse>("/api/agent/query", payload, signal);
}

/**
 * Same as queryAgent, but with one-off file attachments for this turn only —
 * extracted server-side (Tika) and fed into context, never saved to the knowledge base.
 */
export async function queryAgentWithFiles(payload: AgentRequest, files: File[], signal?: AbortSignal): Promise<AgentResponse> {
  const form = new FormData();
  form.append("request", JSON.stringify(payload));
  for (const f of files) form.append("files", f);
  return postForm<AgentResponse>("/api/agent/query", form, signal);
}

export async function fetchKnowledgeSources(): Promise<KnowledgeSourceEntry[]> {
  const res = await fetch("/api/agent/knowledge");
  if (!res.ok) return [];
  return res.json() as Promise<KnowledgeSourceEntry[]>;
}

export async function deleteKnowledgeSource(source: string): Promise<void> {
  await fetch(`/api/agent/knowledge?source=${encodeURIComponent(source)}`, { method: "DELETE" });
}

export async function updateKnowledgeSource(
  source: string,
  label: string,
  category: string,
): Promise<void> {
  await fetch("/api/agent/knowledge", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source, label, category }),
  });
}

export async function updateKnowledgeSharing(source: string, emails: string[]): Promise<void> {
  await fetch("/api/agent/knowledge", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source, emails }),
  });
}

export async function deleteConversation(backendId: string): Promise<void> {
  await fetch(`/api/agent/conversations/${backendId}`, { method: "DELETE" });
}

export async function archiveConversation(backendId: string): Promise<void> {
  await fetch(`/api/agent/conversations/${backendId}?action=archive`, { method: "PATCH" });
}

export async function unarchiveConversation(backendId: string): Promise<void> {
  await fetch(`/api/agent/conversations/${backendId}?action=unarchive`, { method: "PATCH" });
}

export async function fetchArchivedConversations(): Promise<BackendConversation[]> {
  const res = await fetch("/api/agent/conversations/archived");
  if (!res.ok) return [];
  return res.json() as Promise<BackendConversation[]>;
}

export async function fetchConversations(): Promise<BackendConversation[]> {
  const res = await fetch("/api/agent/conversations");
  if (!res.ok) return [];
  return res.json() as Promise<BackendConversation[]>;
}

export async function fetchConversationMessages(backendId: string): Promise<BackendMessage[]> {
  const res = await fetch(`/api/agent/conversations/${backendId}`);
  if (!res.ok) return [];
  return res.json() as Promise<BackendMessage[]>;
}

export async function ingestFile(
  file: File,
  source?: string,
  category?: string,
  replace = false,
): Promise<IngestionResult> {
  const form = new FormData();
  form.append("file", file);
  if (source)   form.append("source", source);
  if (category) form.append("category", category);
  if (replace)  form.append("replace", "true");
  return postForm<IngestionResult>("/api/agent/ingest", form);
}

export async function ingestText(
  text: string,
  source: string,
  replace = false,
): Promise<IngestionResult> {
  return postJson<IngestionResult>("/api/agent/ingest-text", { text, source, replace: String(replace) });
}

// ── Share link ────────────────────────────────────────────────────────────────

export async function createShare(
  conversationId: string,
  expireDays: number | null,
  shareMode: ShareMode  = "READ_ONLY",
  accessType: AccessType = "EVERYONE",
  whitelist: string[]   = [],
): Promise<ConversationShare> {
  return postJson<ConversationShare>(
    `/api/agent/conversations/${conversationId}/share`,
    { expireDays, shareMode, accessType, whitelist },
  );
}

export async function getShare(conversationId: string): Promise<ConversationShare | null> {
  const res = await fetch(`/api/agent/conversations/${conversationId}/share`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<ConversationShare>;
}

export async function revokeShare(conversationId: string): Promise<void> {
  await fetch(`/api/agent/conversations/${conversationId}/share`, { method: "DELETE" });
}

export async function fetchSharedConversation(token: string): Promise<ShareMetaResponse | null> {
  const res = await fetch(`/api/share/${token}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<ShareMetaResponse>;
}

// ── Scheduled messages ────────────────────────────────────────────────────────

export async function fetchSchedules(conversationId: string): Promise<ScheduledMessage[]> {
  const res = await fetch(`/api/scheduler/schedules?conversationId=${encodeURIComponent(conversationId)}`);
  if (!res.ok) return [];
  return res.json() as Promise<ScheduledMessage[]>;
}

export async function createSchedule(payload: CreateScheduleRequest): Promise<ScheduledMessage> {
  return postJson<ScheduledMessage>("/api/scheduler/schedules", payload);
}

export async function updateSchedule(id: string, payload: UpdateScheduleRequest): Promise<ScheduledMessage> {
  const res = await fetch(`/api/scheduler/schedules/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json() as Promise<ScheduledMessage>;
}

export async function deleteSchedule(id: string): Promise<void> {
  await fetch(`/api/scheduler/schedules/${id}`, { method: "DELETE" });
}

export async function fetchScheduleRuns(id: string): Promise<ScheduleRun[]> {
  const res = await fetch(`/api/scheduler/schedules/${id}/runs`);
  if (!res.ok) return [];
  return res.json() as Promise<ScheduleRun[]>;
}

// ── Workflow schedules ────────────────────────────────────────────────────────

export async function fetchWorkflowSchedules(workflowId: string): Promise<WorkflowSchedule[]> {
  const res = await fetch(`/api/scheduler/schedules?workflowId=${encodeURIComponent(workflowId)}`);
  if (!res.ok) return [];
  return res.json() as Promise<WorkflowSchedule[]>;
}

export async function createWorkflowSchedule(payload: CreateWorkflowScheduleRequest): Promise<WorkflowSchedule> {
  return postJson<WorkflowSchedule>("/api/scheduler/schedules", payload);
}

export async function updateWorkflowSchedule(id: string, payload: UpdateScheduleRequest): Promise<WorkflowSchedule> {
  const res = await fetch(`/api/scheduler/schedules/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json() as Promise<WorkflowSchedule>;
}

export async function deleteWorkflowSchedule(id: string): Promise<void> {
  await fetch(`/api/scheduler/schedules/${id}`, { method: "DELETE" });
}

// ── Investment alerts (crypto/stock price) ────────────────────────────────────

export async function fetchAlerts(): Promise<AlertsResponse> {
  const res = await fetch("/api/alerts");
  if (!res.ok) return { price: [], defi: [], predictMarket: [] };
  return res.json() as Promise<AlertsResponse>;
}

export async function createPriceAlert(payload: CreatePriceAlertRequest): Promise<PriceAlert> {
  return postJson<PriceAlert>("/api/alerts", payload);
}

export async function updateAlert(type: string, id: string, payload: UpdateAlertRequest): Promise<PriceAlert> {
  const res = await fetch(`/api/alerts/${type}/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json() as Promise<PriceAlert>;
}

export async function deleteAlert(type: string, id: string): Promise<void> {
  await fetch(`/api/alerts/${type}/${id}`, { method: "DELETE" });
}

// ── Model config API ──────────────────────────────────────────────────────────

export async function fetchModels(): Promise<ModelConfig[]> {
  const res = await fetch("/api/models");
  if (!res.ok) return [];
  return res.json() as Promise<ModelConfig[]>;
}

export async function setUserDefaultModel(displayName: string | null): Promise<void> {
  await fetch("/api/agent/user/preferences", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ selectedModel: displayName }),
  });
}

export async function setConversationModel(
  conversationId: string,
  displayName: string | null,
): Promise<void> {
  await fetch(`/api/agent/conversations/${conversationId}/model`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ selectedModel: displayName }),
  });
}

/** Sets (or clears, with null) the persistent sandbox a conversation's chat turns may use — must be one of the caller's own sandboxes, already launched from the Sandboxes page. Optional; a conversation never needs one. */
export async function setConversationSandbox(
  conversationId: string,
  sandboxId: string | null,
): Promise<void> {
  await fetch(`/api/agent/conversations/${conversationId}/sandbox`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ selectedSandboxId: sandboxId }),
  });
}

export async function setWorkflowModel(
  workflowId: string,
  displayName: string | null,
): Promise<void> {
  await fetch(`/api/workflow/${workflowId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ selectedModel: displayName }),
  });
}

// ── Workflow API ──────────────────────────────────────────────────────────────

export async function fetchWorkflows(): Promise<Workflow[]> {
  const res = await fetch("/api/workflow");
  if (!res.ok) return [];
  return res.json() as Promise<Workflow[]>;
}

export async function fetchWorkflow(id: string): Promise<Workflow | null> {
  const res = await fetch(`/api/workflow/${id}`);
  if (!res.ok) return null;
  return res.json() as Promise<Workflow>;
}

export async function createWorkflow(payload: {
  name: string;
  description?: string;
  agentPattern: AgentPattern;
  teamExecMode?: TeamExecMode | null;
}): Promise<Workflow> {
  return postJson<Workflow>("/api/workflow", payload);
}

export async function updateWorkflow(id: string, patch: Partial<{
  name: string;
  description: string;
  agentPattern: AgentPattern;
  teamExecMode: TeamExecMode | null;
  selectedModel: string | null;
  attachedSandboxId: string | null;
}>): Promise<Workflow> {
  const res = await fetch(`/api/workflow/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.json() as Promise<Workflow>;
}

export async function deleteWorkflow(id: string): Promise<void> {
  await fetch(`/api/workflow/${id}`, { method: "DELETE" });
}

// Agents
export async function fetchWorkflowAgents(workflowId: string): Promise<WorkflowAgent[]> {
  const res = await fetch(`/api/workflow/${workflowId}/agents`);
  if (!res.ok) return [];
  return res.json() as Promise<WorkflowAgent[]>;
}

export async function upsertWorkflowAgent(workflowId: string, agent: {
  id?: number;
  name: string;
  role: AgentRole;
  systemPrompt?: string;
  tools?: string[];
  skillIds?: string[];
  orderIndex?: number;
  posX?: number;
  posY?: number;
  nodeKind?: NodeKind;
  conditionExpr?: string | null;
  outputSchemaJson?: string | null;
}): Promise<WorkflowAgent> {
  return postJson<WorkflowAgent>(`/api/workflow/${workflowId}/agents`, agent);
}

export async function deleteWorkflowAgent(workflowId: string, agentId: number): Promise<void> {
  await fetch(`/api/workflow/${workflowId}/agents/${agentId}`, { method: "DELETE" });
}

// Edges (GRAPH pattern)
export async function fetchWorkflowEdges(workflowId: string): Promise<WorkflowEdgeDto[]> {
  const res = await fetch(`/api/workflow/${workflowId}/edges`);
  if (!res.ok) return [];
  return res.json() as Promise<WorkflowEdgeDto[]>;
}

export async function upsertWorkflowEdge(workflowId: string, edge: {
  sourceNodeId: number;
  targetNodeId: number;
  branchLabel?: string | null;
}): Promise<WorkflowEdgeDto> {
  return postJson<WorkflowEdgeDto>(`/api/workflow/${workflowId}/edges`, edge);
}

export async function deleteWorkflowEdge(workflowId: string, edgeId: number): Promise<void> {
  await fetch(`/api/workflow/${workflowId}/edges/${edgeId}`, { method: "DELETE" });
}

// Versions
export async function fetchWorkflowVersions(workflowId: string): Promise<WorkflowVersion[]> {
  const res = await fetch(`/api/workflow/${workflowId}/versions`);
  if (!res.ok) return [];
  return res.json() as Promise<WorkflowVersion[]>;
}

export async function saveWorkflowVersion(workflowId: string, label?: string): Promise<WorkflowVersion> {
  return postJson<WorkflowVersion>(`/api/workflow/${workflowId}/versions`, { label: label ?? null });
}

export async function restoreWorkflowVersion(workflowId: string, versionNumber: number): Promise<WorkflowVersion> {
  return postJson<WorkflowVersion>(`/api/workflow/${workflowId}/versions/${versionNumber}/restore`, {});
}

// Runs
export interface PagedWorkflowRuns {
  content: WorkflowRun[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
}

export async function fetchWorkflowRuns(
  workflowId: string,
  page = 0,
  size = 10,
): Promise<PagedWorkflowRuns> {
  const res = await fetch(`/api/workflow/${workflowId}/runs?page=${page}&size=${size}`);
  if (!res.ok) return { content: [], totalElements: 0, totalPages: 0, number: page, size };
  return res.json() as Promise<PagedWorkflowRuns>;
}

export async function startWorkflowRun(
  workflowId: string,
  userInput: string,
  emailNotify = false,
  files: File[] = [],
): Promise<{ runId: string }> {
  if (files.length === 0) {
    return postJson<{ runId: string }>(`/api/workflow/${workflowId}/runs`, { userInput, emailNotify });
  }
  const form = new FormData();
  form.append("userInput", userInput);
  form.append("emailNotify", String(emailNotify));
  for (const f of files) form.append("files", f);
  return postForm<{ runId: string }>(`/api/workflow/${workflowId}/runs`, form);
}

/** Answers a run paused on ASK_USER (kind=TEXT), resuming it. */
export async function answerWorkflowRun(runId: string, answer: string): Promise<void> {
  await fetch(`/api/workflow/runs/${runId}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer }),
  });
}

/** Answers a run paused on ASK_USER (kind=FILE) with an uploaded file, resuming it. */
export async function answerWorkflowRunFile(runId: string, file: File): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  await fetch(`/api/workflow/runs/${runId}/answer-file`, { method: "POST", body: form });
}

/** Wakes a SUSPENDED run back up — resumes its sandbox and returns it to AWAITING_INPUT. */
export async function recoverWorkflowRun(runId: string): Promise<void> {
  await fetch(`/api/workflow/runs/${runId}/recover`, { method: "POST" });
}

export async function fetchConnectorStatus(): Promise<Record<string, boolean>> {
  const res = await fetch("/api/connectors/status", { cache: "no-store" });
  if (!res.ok) return {};
  return res.json() as Promise<Record<string, boolean>>;
}

export async function fetchRunLogs(runId: string): Promise<WorkflowRunLog[]> {
  const res = await fetch(`/api/workflow/runs/${runId}/logs`);
  if (!res.ok) return [];
  return res.json() as Promise<WorkflowRunLog[]>;
}

export async function stopWorkflowRun(runId: string): Promise<void> {
  await fetch(`/api/workflow/runs/${runId}/stop`, { method: "POST" });
}

export async function deleteWorkflowRun(runId: string): Promise<void> {
  await fetch(`/api/workflow/runs/${runId}`, { method: "DELETE" });
}

// ── Skills API ────────────────────────────────────────────────────────────────

export async function fetchSkills(): Promise<Skill[]> {
  const res = await fetch("/api/skills");
  if (!res.ok) return [];
  return res.json() as Promise<Skill[]>;
}

export async function uploadSkill(file: File, name?: string): Promise<Skill> {
  const form = new FormData();
  form.append("file", file);
  if (name) form.append("name", name);
  return postForm<Skill>("/api/skills", form);
}

export async function deleteSkill(id: string): Promise<void> {
  await fetch(`/api/skills/${id}`, { method: "DELETE" });
}

export async function fetchSkillContent(id: string): Promise<string> {
  const res = await fetch(`/api/skills/${id}`);
  if (!res.ok) return "";
  return res.text();
}

export async function fetchSkillVersions(id: string): Promise<SkillVersion[]> {
  const res = await fetch(`/api/skills/${id}/versions`);
  if (!res.ok) return [];
  return res.json() as Promise<SkillVersion[]>;
}

export async function uploadSkillVersion(id: string, file: File): Promise<SkillVersion> {
  const form = new FormData();
  form.append("file", file);
  return postForm<SkillVersion>(`/api/skills/${id}/versions`, form);
}

export async function fetchSkillVersionContent(id: string, versionNumber: number): Promise<string> {
  const res = await fetch(`/api/skills/${id}/versions/${versionNumber}`);
  if (!res.ok) return "";
  return res.text();
}

// ── Sandbox Management API ──────────────────────────────────────────────────────

export async function fetchSandboxes(): Promise<PersistentSandbox[]> {
  const res = await fetch("/api/sandboxes");
  if (!res.ok) return [];
  return res.json() as Promise<PersistentSandbox[]>;
}

export async function fetchSandboxQuota(): Promise<SandboxQuota> {
  const res = await fetch("/api/sandboxes/quota");
  if (!res.ok) return { used: 0, max: 1 };
  return res.json() as Promise<SandboxQuota>;
}

export async function createSandbox(name: string, network: boolean): Promise<PersistentSandbox> {
  return postJson<PersistentSandbox>("/api/sandboxes", { name, network });
}

export async function stopSandbox(id: string): Promise<PersistentSandbox> {
  const res = await fetch(`/api/sandboxes/${id}/stop`, { method: "POST" });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return res.json() as Promise<PersistentSandbox>;
}

export async function restartSandbox(id: string): Promise<PersistentSandbox> {
  const res = await fetch(`/api/sandboxes/${id}/restart`, { method: "POST" });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
  return res.json() as Promise<PersistentSandbox>;
}

export async function clearSandbox(id: string): Promise<void> {
  const res = await fetch(`/api/sandboxes/${id}/clear`, { method: "POST" });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
}

export async function removeSandbox(id: string): Promise<void> {
  const res = await fetch(`/api/sandboxes/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);
}

async function sandboxFileError(res: Response): Promise<Error> {
  const body = await res.json().catch(() => null) as { error?: string } | null;
  return new Error(body?.error ?? `Request failed (${res.status})`);
}

/** Lists a folder inside a running sandbox. */
export async function fetchSandboxDirectory(id: string, path: string): Promise<SandboxDirectory> {
  const res = await fetch(`/api/sandboxes/${id}/files?path=${encodeURIComponent(path)}`);
  if (!res.ok) throw await sandboxFileError(res);
  return res.json() as Promise<SandboxDirectory>;
}

/** Contents of a file inside a running sandbox (the backend refuses files over 10 MB). */
export async function fetchSandboxFile(id: string, path: string): Promise<Blob> {
  const res = await fetch(`/api/sandboxes/${id}/files/content?path=${encodeURIComponent(path)}`);
  if (!res.ok) throw await sandboxFileError(res);
  return res.blob();
}

/** Global concurrency pool (ephemeral + persistent sandboxes share it) — distinct from fetchSandboxQuota's per-user limit. */
export async function fetchSandboxPoolStatus(): Promise<SandboxPoolStatus | null> {
  const res = await fetch("/api/workflow/sandbox/status");
  if (!res.ok) return null;
  return res.json() as Promise<SandboxPoolStatus>;
}

/** Ephemeral sandboxes currently in use by the caller's own active workflow runs (read-only). */
export async function fetchActiveEphemeralSandboxes(): Promise<ActiveEphemeralSandbox[]> {
  const res = await fetch("/api/workflow/runs/active-sandboxes");
  if (!res.ok) return [];
  return res.json() as Promise<ActiveEphemeralSandbox[]>;
}

// ── TanStack Query option factories ───────────────────────────────────────────
// Use these with useQuery / useMutation / prefetchQuery for consistent cache keys.

/** Cache keys namespace */
export const agentKeys = {
  all:   ["agent"]            as const,
  query: (q: string) => ["agent", "query", q] as const,
} as const;

/**
 * queryOptions factory for a single agent query result.
 * Useful for prefetching or Server Component usage.
 */
export function agentQueryOptions(payload: AgentRequest) {
  return queryOptions({
    queryKey: agentKeys.query(payload.query),
    queryFn: () => queryAgent(payload),
    staleTime: 60_000,    // cache result for 1 min — RAG answers don't change often
    gcTime: 5 * 60_000,
  });
}

/**
 * mutationOptions factory for file ingestion.
 * Pass to useMutation({ ...ingestFileMutationOptions() }).
 */
export function ingestFileMutationOptions(): MutationOptions<
  IngestionResult,
  Error,
  { file: File; source?: string; category?: string; replace?: boolean }
> {
  return {
    mutationFn: ({ file, source, category, replace }) => ingestFile(file, source, category, replace),
  };
}

/**
 * mutationOptions factory for plain-text ingestion.
 */
export function ingestTextMutationOptions(): MutationOptions<
  IngestionResult,
  Error,
  { text: string; source: string; replace?: boolean }
> {
  return {
    mutationFn: ({ text, source, replace }) => ingestText(text, source, replace),
  };
}

