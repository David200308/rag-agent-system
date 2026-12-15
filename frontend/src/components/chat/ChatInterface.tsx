"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { MessageSquare, Menu, Share2, CalendarClock } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  queryAgent, queryAgentWithFiles, createWorkflow, fetchModels, fetchConversations,
  setConversationModel, fetchSandboxes, setConversationSandbox,
} from "@/lib/api";
import { useChatStore } from "@/store/chatStore";
import { MessageBubble } from "./MessageBubble";
import { MessageInput, type MessageInputHandle } from "./MessageInput";
import { withChoiceNote } from "./ChoicePromptCard";
import { ShareModal } from "./ShareModal";
import { ScheduleModal } from "./ScheduleModal";
import { ModelSelector } from "@/components/ui/ModelSelector";
import { SandboxSelector } from "@/components/ui/SandboxSelector";
import { ChatSandboxLive } from "@/components/sandbox/SandboxTerminal";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import type { AgentRequest, AgentPattern, ModelConfig, PersistentSandbox, TeamExecMode } from "@/types/agent";

interface ChatInterfaceProps {
  conversationId: string;
  onMenuOpen?: () => void;
}

function parseKV(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  const regex = /(\w+)=(\S+)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    result[match[1]!.toLowerCase()] = match[2]!;
  }
  return result;
}

export function ChatInterface({ conversationId, onMenuOpen }: ChatInterfaceProps) {
  const router = useRouter();
  const bottomRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<MessageInputHandle>(null);
  const [showShare, setShowShare] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const { conversations, addMessage, setBackendConversationId } = useChatStore();
  const conversation = conversations.find((c) => c.id === conversationId);

  const [models, setModels]         = useState<ModelConfig[]>([]);
  const [convModel, setConvModel]   = useState<string | null>(null);
  const [modelSaving, setModelSaving] = useState(false);

  const [sandboxes, setSandboxes]     = useState<PersistentSandbox[]>([]);
  const [convSandbox, setConvSandbox] = useState<string | null>(null);
  const [sandboxSaving, setSandboxSaving] = useState(false);

  useEffect(() => {
    fetchModels().then(setModels).catch(() => {});
    fetchSandboxes().then(setSandboxes).catch(() => {});
  }, []);

  useEffect(() => {
    const backendId = conversation?.backendConversationId;
    if (!backendId) return;
    fetchConversations()
      .then((list) => {
        const found = list.find((c) => c.id === backendId);
        if (found?.selectedModel) setConvModel(found.selectedModel);
        if (found?.selectedSandboxId) setConvSandbox(found.selectedSandboxId);
      })
      .catch(() => {});
  }, [conversation?.backendConversationId]);

  const handleModelChange = async (displayName: string | null) => {
    const backendId = conversation?.backendConversationId;
    setConvModel(displayName);
    if (!backendId) return; // will be saved to backend after first message creates the conversation
    setModelSaving(true);
    try {
      await setConversationModel(backendId, displayName);
    } finally {
      setModelSaving(false);
    }
  };

  const handleSandboxChange = async (sandboxId: string | null) => {
    const backendId = conversation?.backendConversationId;
    setConvSandbox(sandboxId);
    if (!backendId) return; // will be saved to backend after first message creates the conversation
    setSandboxSaving(true);
    try {
      await setConversationSandbox(backendId, sandboxId);
    } finally {
      setSandboxSaving(false);
    }
  };

  // Variables captured at dispatch time (not via closure) so that if the user
  // switches to a different conversation before this call resolves, the result
  // still lands on the conversation that actually asked — never the one
  // currently on screen.
  interface SendVariables {
    req: AgentRequest;
    files: File[];
    conversationId: string;
    backendConversationId: string | undefined;
    convModel: string | null;
    convSandbox: string | null;
  }

  const mutation = useMutation({
    mutationFn: ({ req, files }: SendVariables) => {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      return files.length > 0
        ? queryAgentWithFiles(req, files, controller.signal)
        : queryAgent(req, controller.signal);
    },
    onSuccess: (response, variables) => {
      // Capture the backend-assigned conversationId so subsequent turns link correctly
      const backendId = response.metadata?.conversationId;
      if (backendId && !variables.backendConversationId) {
        setBackendConversationId(variables.conversationId, backendId);
        // Persist any model/sandbox the user selected before the first message was sent
        if (variables.convModel) {
          setConversationModel(backendId, variables.convModel).catch(() => {});
        }
        if (variables.convSandbox) {
          setConversationSandbox(backendId, variables.convSandbox).catch(() => {});
        }
      }
      addMessage(variables.conversationId, {
        role: "assistant",
        content: response.answer,
        sources: response.sources,
        routeDecision: response.routeDecision,
        fallbackActivated: response.fallbackActivated,
        metadata: response.metadata,
        toolActivity: response.toolActivity,
        choicePrompt: response.choicePrompt ?? undefined,
      });
    },
    onError: (err: Error, variables) => {
      if (err.name === "AbortError") return; // user-initiated stop, not a failure
      addMessage(variables.conversationId, {
        role: "error",
        content: `Request failed: ${err.message}`,
      });
    },
  });

  // Only true when the in-flight request belongs to *this* conversation —
  // switching tabs while a request is pending elsewhere must not show
  // "Thinking…" or a disabled input here.
  const isPendingHere =
    mutation.isPending && mutation.variables?.conversationId === conversationId;

  const handleStop = () => {
    abortControllerRef.current?.abort();
  };

  // Scroll to bottom on new messages
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [conversation?.messages.length]);

  const handleSend = async (
    query: string,
    topK: number,
    useKnowledgeBase: boolean,
    useWebSearch: boolean,
    skillIds: string[],
    files: File[],
  ) => {
    if (query.startsWith("/workflow")) {
      const kv = parseKV(query.slice("/workflow".length));
      addMessage(conversationId, { role: "user", content: query });
      if (!kv.name) {
        addMessage(conversationId, {
          role: "error",
          content: "Usage: /workflow name=<name> [pattern=ORCHESTRATOR|TEAM] [mode=PARALLEL|SEQUENTIAL]",
        });
        return;
      }
      const agentPattern: AgentPattern =
        kv.pattern?.toUpperCase() === "TEAM" ? "TEAM" : "ORCHESTRATOR";
      const teamExecMode: TeamExecMode | null =
        agentPattern === "TEAM"
          ? kv.mode?.toUpperCase() === "SEQUENTIAL" ? "SEQUENTIAL" : "PARALLEL"
          : null;
      try {
        const wf = await createWorkflow({ name: kv.name, agentPattern, teamExecMode });
        addMessage(conversationId, {
          role: "assistant",
          content: `Workflow **${wf.name}** created (${agentPattern}${teamExecMode ? ` · ${teamExecMode}` : ""}). Opening…`,
        });
        router.push(`/workflow/${wf.id}`);
      } catch (err) {
        addMessage(conversationId, {
          role: "error",
          content: `Failed to create workflow: ${(err as Error).message}`,
        });
      }
      return;
    }

    const history = (conversation?.messages ?? [])
      .filter((m) => m.role !== "error")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.role === "assistant" ? withChoiceNote(m.content, m.choicePrompt) : m.content,
      }));

    const attachmentNote = files.length > 0
      ? `\n\n📎 ${files.map((f) => f.name).join(", ")}`
      : "";
    addMessage(conversationId, { role: "user", content: query + attachmentNote });

    mutation.mutate({
      req: {
        query,
        topK,
        conversationHistory: history,
        stream: false,
        conversationId: conversation?.backendConversationId,
        useKnowledgeBase,
        useWebSearch,
        skillIds: skillIds.length > 0 ? skillIds : undefined,
        // Sent inline (not just via the separate setConversationModel PATCH below) so a model
        // switch applies starting with THIS message — the PATCH can still be in flight, or for a
        // brand-new conversation not even possible yet, when this request reaches the backend.
        selectedModel: convModel,
        sandboxId: convSandbox,
      },
      files,
      conversationId,
      backendConversationId: conversation?.backendConversationId,
      convModel,
      convSandbox,
    });
  };

  if (!conversation) return null;

  const backendId = conversation?.backendConversationId ?? conversation?.id;

  return (
    <div className="flex h-full flex-col">
      {/* Header — mobile hamburger + title + share button */}
      <div className="flex items-center gap-1.5 border-b border-[--color-border] bg-[--color-surface] px-3 py-2.5 sm:gap-2 sm:px-4 sm:py-3">
        <button
          onClick={onMenuOpen}
          className="shrink-0 rounded-md p-1 text-[--color-muted] hover:bg-[--color-border]/50 sm:hidden"
          aria-label="Open menu"
        >
          <Menu className="h-5 w-5" />
        </button>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {conversation?.title ?? "Chat"}
        </span>
        {models.length > 0 && (
          <ModelSelector
            models={models}
            value={convModel}
            onChange={handleModelChange}
            disabled={modelSaving || isPendingHere}
          />
        )}
        {sandboxes.length > 0 && (
          <SandboxSelector
            sandboxes={sandboxes}
            value={convSandbox}
            onChange={handleSandboxChange}
            disabled={sandboxSaving || isPendingHere}
          />
        )}
        {backendId && (
          <>
            {conversation?.backendConversationId && (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowSchedule(true)}
                title="Schedule messages"
              >
                <CalendarClock className="h-4 w-4" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setShowShare(true)}
              title="Share conversation"
            >
              <Share2 className="h-4 w-4" />
            </Button>
          </>
        )}
      </div>

      {showShare && backendId && (
        <ShareModal conversationId={backendId} onClose={() => setShowShare(false)} />
      )}

      {showSchedule && conversation?.backendConversationId && (
        <ScheduleModal conversationId={conversation.backendConversationId} onClose={() => setShowSchedule(false)} />
      )}

      {/* Message list */}
      <div className="chat-scroll flex-1 overflow-y-auto px-4 py-6">
        {conversation.messages.length === 0 ? (
          <EmptyState />
        ) : (
          <div className="mx-auto max-w-3xl space-y-6">
            {conversation.messages.map((msg, i, all) => {
              const next = all[i + 1];
              return (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  choiceActive={!next && !isPendingHere}
                  choiceAnswer={next?.role === "user" ? next.content : undefined}
                  onChoiceSelect={(text) => inputRef.current?.sendText(text)}
                />
              );
            })}

            {isPendingHere && (
              <div className="flex items-center gap-2 text-sm text-[--color-muted]">
                <Spinner className="h-4 w-4" />
                Thinking…
              </div>
            )}
            {isPendingHere && mutation.variables?.convSandbox && (
              <ChatSandboxLive sandboxId={mutation.variables.convSandbox} />
            )}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input */}
      <MessageInput ref={inputRef} onSend={handleSend} disabled={isPendingHere} onStop={handleStop} />
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-[--color-muted]">
      <div className="rounded-full bg-[--color-surface-raised] p-4">
        <MessageSquare className="h-8 w-8" />
      </div>
      <h2 className="text-lg font-semibold text-inherit">Ask anything</h2>
      <p className="max-w-sm text-sm">
        Query your knowledge base or ask general questions. Upload documents
        from the{" "}
        <a href="/upload" className="underline hover:no-underline">
          Upload
        </a>{" "}
        page to enrich the context.
      </p>
    </div>
  );
}
