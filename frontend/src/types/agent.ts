// Mirror of the Java schema/* records — kept in sync manually.

export interface ModelConfig {
  displayName: string;
  platform: string;
  modelId: string;
  enabled: boolean;
  createdAt: string;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AgentRequest {
  query: string;
  filters?: Record<string, string>;
  topK?: number;
  conversationHistory?: ConversationTurn[];
  stream: boolean;
  conversationId?: string;
  useKnowledgeBase?: boolean;
  useWebSearch?: boolean;
  skillIds?: string[];
  /** Model display name to use for this turn — takes priority over the conversation's stored model. */
  selectedModel?: string | null;
  /** Id of one of the caller's own persistent sandboxes to let the assistant run shell commands in for this turn — takes priority over the conversation's stored sandbox. Optional; omit/null for no sandbox access (default). */
  sandboxId?: string | null;
}

export interface SourceDocument {
  id: string;
  content: string;
  source: string;
  score: number;
  category: string | null;
}

export type Route = "RETRIEVE" | "DIRECT" | "FALLBACK" | "ERROR";

export interface RouteDecision {
  route: Route;
  reasoning: string;
  confidence: number;
}

export interface RunMetadata {
  runId: string;
  startedAt: string; // ISO-8601
  durationMs: number;
  documentsRetrieved: number;
  modelUsed: string;
  conversationId?: string;
}

/** A tool call made while generating an answer — label/detail only, never the raw tool output. */
export interface ToolActivity {
  tool: string;
  label: string;
  detail: string | null;
  status: "OK" | "FAILED" | "BLOCKED";
}

/** A question the assistant asked with a fixed set of answers, shown as clickable options. */
export interface ChoicePrompt {
  question: string;
  options: string[];
  multiSelect: boolean;
}

export interface AgentResponse {
  answer: string;
  sources: SourceDocument[];
  routeDecision: RouteDecision;
  fallbackActivated: boolean;
  fallbackReason: string | null;
  metadata: RunMetadata;
  toolActivity?: ToolActivity[];
  choicePrompt?: ChoicePrompt | null;
}

// ── UI-only types ──────────────────────────────────────────────────────────

export type MessageRole = "user" | "assistant" | "error";

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  sources?: SourceDocument[];
  routeDecision?: RouteDecision;
  fallbackActivated?: boolean;
  metadata?: RunMetadata;
  toolActivity?: ToolActivity[];
  choicePrompt?: ChoicePrompt;
  timestamp: Date;
}

export interface Conversation {
  id: string;
  /** UUID assigned by the Spring Boot backend — set after the first successful query. */
  backendConversationId?: string;
  title: string;
  messages: ChatMessage[];
  archived?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** Mirror of Java KnowledgeSource entity returned by GET /knowledge */
export interface KnowledgeSourceEntry {
  id: number;
  source: string;
  label: string | null;
  category: string | null;
  chunkCount: number;
  ownerEmail: string | null;
  ingestedAt: string;
  shares: { id: number; sharedEmail: string | null }[];
}

/** Mirror of Java Conversation entity returned by GET /conversations */
export interface BackendConversation {
  id: string;
  userEmail: string | null;
  archived: boolean;
  selectedModel: string | null;
  selectedSandboxId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Mirror of Java ConversationMessage entity */
export interface BackendMessage {
  id: number;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  runId: string | null;
  toolActivity?: ToolActivity[] | null;
  choicePrompt?: ChoicePrompt | null;
  createdAt: string;
}

export type ShareMode   = "READ_ONLY";
export type AccessType  = "EVERYONE"  | "WHITELIST";

export interface ConversationShare {
  token: string;
  conversationId: string;
  expiresAt: string | null;
  createdAt: string;
  shareMode:  ShareMode;
  accessType: AccessType;
  whitelist:  string[];
}

export interface ShareMetaResponse {
  shareMode:  ShareMode;
  accessType: AccessType;
  ownerEmail: string;
  expiresAt:  string | null;
  messages:   BackendMessage[];
}

// ── Scheduled messages ────────────────────────────────────────────────────────

export interface ScheduledMessage {
  id: string;           // Temporal Schedule ID (UUID)
  conversationId: string;
  ownerEmail: string;
  message: string;
  cronExpr: string;
  timezone: string;     // IANA timezone name, e.g. "America/New_York"
  topK: number;
  useKnowledgeBase: boolean;
  useWebSearch: boolean;
  enabled: boolean;
  nextRunAt: string | null;   // ISO-8601, computed by Temporal
  lastRunAt: string | null;   // ISO-8601, from most recent execution
  createdAt: string;
}

export interface ScheduleRun {
  workflowId: string;
  status: string;       // e.g. "COMPLETED", "FAILED", "RUNNING"
  startTime: string | null;
  closeTime: string | null;
}

export interface CreateScheduleRequest {
  conversationId: string;
  message: string;
  cronMinute: string;
  cronHour: string;
  cronDay: string;
  cronMonth: string;
  cronWeekday: string;
  timezone?: string;    // defaults to "UTC" if omitted
  topK: number;
  useKnowledgeBase: boolean;
  useWebSearch: boolean;
}

export interface UpdateScheduleRequest {
  message?: string;
  cronMinute?: string;
  cronHour?: string;
  cronDay?: string;
  cronMonth?: string;
  cronWeekday?: string;
  timezone?: string;
  topK?: number;
  useKnowledgeBase?: boolean;
  useWebSearch?: boolean;
  enabled?: boolean;
}

export interface WorkflowSchedule {
  id: string;
  workflowId: string;
  workflowInput: string;
  ownerEmail: string;
  cronExpr: string;
  timezone: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
}

export interface CreateWorkflowScheduleRequest {
  workflowId: string;
  workflowInput: string;
  cronMinute: string;
  cronHour: string;
  cronDay: string;
  cronMonth: string;
  cronWeekday: string;
  timezone?: string;
}

// ── Workflow engine types ──────────────────────────────────────────────────

export type AgentPattern = "ORCHESTRATOR" | "TEAM" | "GRAPH";
export type TeamExecMode = "PARALLEL" | "SEQUENTIAL";
export type AgentRole    = "MAIN" | "SUB" | "PEER";
export type NodeKind     = "AGENT" | "CONDITION" | "END";
export type RunStatus    = "PENDING" | "RUNNING" | "AWAITING_INPUT" | "SUSPENDED" | "DONE" | "FAILED" | "CANCELLED";
export type LogType      = "TOOL_CALL" | "TOOL_RESULT" | "LLM_RESPONSE" | "DELEGATION" | "ERROR" | "SYSTEM";
export type PendingKind  = "TEXT" | "FILE";

export const SANDBOX_TOOLS = ["BASH", "CURL", "GIT", "GREP", "PYTHON", "NODE", "SCHEDULE", "ASK_USER"] as const;
export type SandboxTool = typeof SANDBOX_TOOLS[number];

export interface Workflow {
  id: string;
  name: string;
  description: string | null;
  ownerEmail: string | null;
  agentPattern: AgentPattern;
  teamExecMode: TeamExecMode | null;
  selectedModel: string | null;
  attachedSandboxId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SandboxStatus = "RUNNING" | "STOPPED";

export interface PersistentSandbox {
  id: string;
  ownerUuid: string | null;
  name: string;
  containerId: string | null;
  networkEnabled: boolean;
  status: SandboxStatus;
  createdAt: string;
  updatedAt: string;
}

/** One event of a sandbox's live activity stream. START carries source/command, OUTPUT data, END exitCode or error. */
export interface SandboxLiveEvent {
  id: string;
  execId: string;
  type: "START" | "OUTPUT" | "END";
  at: number;
  source?: string;
  command?: string;
  data?: string;
  exitCode?: number;
  error?: string;
}

export interface SandboxFileEntry {
  name: string;
  /** For a symlink, the type of its target. */
  type: "DIRECTORY" | "FILE" | "OTHER";
  symlink: boolean;
  size: number;
  modifiedAt: number;
}

export interface SandboxDirectory {
  path: string;
  entries: SandboxFileEntry[];
  truncated: boolean;
}

export interface SandboxQuota {
  used: number;
  max: number;
}

/** Global concurrency pool shared by every ephemeral + persistent sandbox on the host — distinct from SandboxQuota, which is a per-user limit on permanent sandboxes. */
export interface SandboxPoolStatus {
  maxConcurrent: number;
  active: number;
  queued: number;
  queueCapacity: number;
}

/** A run currently occupying an ephemeral (non-persistent) sandbox — read-only, shown on the Sandboxes page. */
export interface ActiveEphemeralSandbox {
  runId: string;
  workflowId: string;
  workflowName: string;
  status: RunStatus;
  containerId: string;
  startedAt: string;
}

export interface WorkflowAgent {
  id: number;
  workflowId: string;
  role: AgentRole;
  nodeKind: NodeKind;              // AGENT | CONDITION | END — GRAPH pattern only, defaults to AGENT
  conditionExpr: string | null;    // branch-selection instructions, CONDITION nodes only
  outputSchemaJson: string | null; // optional JSON Schema (subset) the agent's final answer must satisfy
  name: string;
  systemPrompt: string | null;
  toolsJson: string;       // JSON array string, parse client-side
  skillIdsJson: string;   // JSON array string, parse client-side
  orderIndex: number;
  posX: number;
  posY: number;
  createdAt: string;
}

export interface WorkflowEdgeDto {
  id: number;
  workflowId: string;
  sourceNodeId: number;
  targetNodeId: number;
  branchLabel: string | null;
  createdAt: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  ownerEmail: string | null;
  userInput: string;
  status: RunStatus;
  sandboxContainer: string | null;
  finalOutput: string | null;
  workflowVersion: number | null;
  pendingQuestion: string | null;
  pendingKind: PendingKind | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface WorkflowVersion {
  id: number;
  workflowId: string;
  versionNumber: number;
  label: string | null;
  createdAt: string;
}

export interface WorkflowRunLog {
  id: number;
  runId: string;
  agentId: number | null;
  agentName: string | null;
  logType: LogType;
  content: string;
  createdAt: string;
}

export interface WorkflowRunEvent {
  agentName: string;
  logType: LogType;
  content: string;
  createdAt: string;
}

export interface WorkflowDoneEvent {
  status: RunStatus;
  output: string;
}

export interface WorkflowQuestionEvent {
  kind: PendingKind;
  question: string;
}

// ── Skills ────────────────────────────────────────────────────────────────────

export interface Skill {
  id: string;
  name: string;
  fileName: string;
  fileType: "txt" | "md" | "csv" | "zip" | "pdf" | "docx";
  size: number;
  createdAt: string;
  /** Latest version's approval status. Undefined / absent means APPROVED (personal mode). */
  status?: "PENDING" | "APPROVED" | "REJECTED";
  ownerEmail?: string;
  /** Version number this summary's fields (fileName/fileType/size/status) were taken from. */
  versionNumber: number;
}

export interface SkillVersion {
  id: string;
  skillId: string;
  versionNumber: number;
  fileName: string;
  fileType: "txt" | "md" | "csv" | "zip" | "pdf" | "docx";
  sizeBytes: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  createdByEmail?: string;
  createdAt: string;
}

export interface IngestionResult {
  status: string;
  filename?: string;
  source?: string;
  chunkCount: number;
}
