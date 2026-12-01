/**
 * Lu, the in-app assistant (its milestone): its API at /api/lu/v1, the person's settings for it
 * (`ai`'s /me/lu: the key that pays, the model, a monthly limit, what it cost), and what the
 * panel shares with the rest of the app: whether it's open, the chat in it, the page you're on and
 * what's selected there.
 *
 * Every way into Lu is hidden until it's ready (Kael, 2026-12-01): the `lu` and `ai` services up,
 * and a key of the person's chosen for Lu.
 */
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import type { LuSettings, LuSettingsPatch, LuUsage } from "@luminous-money/ai-api";

import { statusMessage } from "./format.js";
import { ApiError } from "./ledger.js";
import { apiFetch } from "./session.js";

export type { LuSettings, LuSettingsPatch, LuUsage };

const BASE = "/api/lu/v1";

async function json<T>(response: Response): Promise<T> {
  if (response.ok) return (response.status === 204 ? null : await response.json()) as T;
  const body = (await response.json().catch(() => ({}))) as { detail?: string; code?: string };
  throw new ApiError(
    response.status,
    body.detail ?? statusMessage(response.status, response.statusText),
    body.code
  );
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined
    ? {}
    : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
});

// What Lu's API answers

export type ItemKind =
  | "transaction"
  | "account"
  | "budget"
  | "fund"
  | "rule"
  | "schedule"
  | "loan"
  | "tag"
  | "report"
  | "filter";

/** Something for a chat's working set: a reference, read fresh when it's used. */
export type ItemIn = { kind: ItemKind; book: string; ref: string; label: string; data?: unknown };
export type Item = ItemIn & { id: number; added_by: "person" | "lu"; removed: boolean };

export type Chat = {
  id: string;
  title: string;
  routine_id: string | null;
  operation: "chat" | "routine" | "reflect";
  archived: boolean;
  state: "idle" | "running";
  books: string[];
  cost_usd: number;
  cost_unknown: boolean;
  last_seq: number;
  last_at: string;
  created_at: string;
  updated_at: string;
};

export type Block = { type: string; [key: string]: unknown };
export type Message = { role: "user" | "assistant" | "system"; content: string | Block[] };

export type ChatEvent =
  | { seq: number; at: string; feedback: number | null; kind: "message"; payload: Message }
  | {
      seq: number;
      at: string;
      feedback: number | null;
      kind: "turn";
      payload: {
        state: "started" | "ended";
        stop_reason?: string | null;
        cost?: { usd: number | null };
      };
    }
  | {
      seq: number;
      at: string;
      feedback: number | null;
      kind: "action";
      payload: {
        line: string;
        tool: string;
        book: string | null;
        ref: { kind: string; ref: string } | null;
      };
    }
  | { seq: number; at: string; feedback: number | null; kind: "block"; payload: Block }
  | {
      seq: number;
      at: string;
      feedback: number | null;
      kind: "items";
      payload: { added: Item[]; removed: Item[]; by: "person" | "lu" };
    }
  | {
      seq: number;
      at: string;
      feedback: number | null;
      kind: "error";
      payload: { detail: string };
    };

export type ChatView = { chat: Chat; events: ChatEvent[]; items: Item[]; running: boolean };
export type LuFile = { id: string; name: string; type: string; size: number };

export type Memory = {
  id: string;
  user_id: string;
  book_id: string | null;
  book_name: string | null;
  text: string;
  source: "person" | "lu" | "reflect" | "guidance";
  chat_id: string | null;
  can_edit: boolean;
  created_at: string;
  updated_at: string;
};

export type Skill = {
  id: string;
  book_id: string | null;
  book_name: string | null;
  name: string;
  description: string;
  body: string;
  can_edit: boolean;
  updated_at: string;
};

export type Schedule = {
  every: "day" | "week" | "month";
  at: string;
  weekday?: number;
  day?: number;
  zone?: string;
};
export const ROUTINE_EVENTS = ["sync", "receipt", "review", "budget", "month"] as const;
export type Routine = {
  id: string;
  book_id: string | null;
  name: string;
  prompt: string;
  schedule: Schedule | null;
  events: (typeof ROUTINE_EVENTS)[number][];
  max_usd: number;
  paused: boolean;
  failures: number;
  last_run_at: string | null;
  next_run_at: string | null;
  updated_at: string;
};

export type Notice = {
  id: string;
  kind: "routine" | "learning";
  text: string;
  chat_id: string | null;
  memory_id: string | null;
  book_id: string | null;
  read: boolean;
  created_at: string;
};

/** What a page says it is, for Lu (`usePageContext`). */
export type Page = {
  book: string | null;
  book_name?: string | null;
  title: string;
  path: string;
  subject?: { kind: string; ref: string; label?: string } | null;
  filters?: string[];
  selected?: number;
};

export const luApi = {
  status: async (): Promise<{ ready: boolean; reason: string | null; model: string | null }> =>
    json(await apiFetch(`${BASE}/status`)),
  chats: async (q?: string, archived = false): Promise<Chat[]> =>
    json(
      await apiFetch(
        `${BASE}/chats?${new URLSearchParams({ ...(q ? { q } : {}), archived: String(archived) })}`
      )
    ),
  chat: async (id: string): Promise<ChatView> => json(await apiFetch(`${BASE}/chats/${id}`)),
  createChat: async (items: ItemIn[] = []): Promise<Chat> =>
    json(await apiFetch(`${BASE}/chats`, send("POST", { items }))),
  patchChat: async (
    id: string,
    patch: { title?: string; archived?: boolean; updated_at: string }
  ): Promise<Chat> => json(await apiFetch(`${BASE}/chats/${id}`, send("PATCH", patch))),
  deleteChat: async (id: string): Promise<void> =>
    json(await apiFetch(`${BASE}/chats/${id}`, { method: "DELETE" })),
  say: async (id: string, text: string, page: Page | null, files: string[] = []): Promise<Chat> =>
    json(await apiFetch(`${BASE}/chats/${id}/messages`, send("POST", { text, page, files }))),
  stop: async (id: string): Promise<{ stopped: boolean }> =>
    json(await apiFetch(`${BASE}/chats/${id}/stop`, { method: "POST" })),
  addItems: async (id: string, items: ItemIn[]): Promise<Item[]> =>
    json(await apiFetch(`${BASE}/chats/${id}/items`, send("POST", { items }))),
  removeItem: async (id: string, item: number): Promise<Item[]> =>
    json(await apiFetch(`${BASE}/chats/${id}/items/${item}`, { method: "DELETE" })),
  feedback: async (id: string, seq: number, value: 1 | -1 | null): Promise<void> =>
    json(await apiFetch(`${BASE}/chats/${id}/feedback`, send("POST", { seq, value }))),
  upload: async (file: File): Promise<LuFile> => {
    const body = new FormData();
    body.set("file", file, file.name);
    return json(await apiFetch(`${BASE}/files`, { method: "POST", body }));
  },
  memories: async (): Promise<Memory[]> => json(await apiFetch(`${BASE}/memories`)),
  addMemory: async (text: string, book: string | null): Promise<Memory> =>
    json(await apiFetch(`${BASE}/memories`, send("POST", { text, book }))),
  editMemory: async (id: string, text: string, updated_at: string): Promise<Memory> =>
    json(await apiFetch(`${BASE}/memories/${id}`, send("PATCH", { text, updated_at }))),
  deleteMemory: async (id: string): Promise<void> =>
    json(await apiFetch(`${BASE}/memories/${id}`, { method: "DELETE" })),
  skills: async (): Promise<Skill[]> => json(await apiFetch(`${BASE}/skills`)),
  addSkill: async (skill: {
    name: string;
    description: string;
    body: string;
    book: string | null;
  }): Promise<Skill> => json(await apiFetch(`${BASE}/skills`, send("POST", skill))),
  editSkill: async (
    id: string,
    patch: Partial<Pick<Skill, "name" | "description" | "body">> & { updated_at: string }
  ): Promise<Skill> => json(await apiFetch(`${BASE}/skills/${id}`, send("PATCH", patch))),
  deleteSkill: async (id: string): Promise<void> =>
    json(await apiFetch(`${BASE}/skills/${id}`, { method: "DELETE" })),
  routines: async (): Promise<Routine[]> => json(await apiFetch(`${BASE}/routines`)),
  addRoutine: async (r: Record<string, unknown>): Promise<Routine> =>
    json(await apiFetch(`${BASE}/routines`, send("POST", r))),
  editRoutine: async (id: string, patch: Record<string, unknown>): Promise<Routine> =>
    json(await apiFetch(`${BASE}/routines/${id}`, send("PATCH", patch))),
  deleteRoutine: async (id: string): Promise<void> =>
    json(await apiFetch(`${BASE}/routines/${id}`, { method: "DELETE" })),
  runRoutine: async (id: string): Promise<Chat> =>
    json(await apiFetch(`${BASE}/routines/${id}/run`, { method: "POST" })),
  notices: async (): Promise<Notice[]> => json(await apiFetch(`${BASE}/notices`)),
  readNotices: async (id?: string): Promise<void> =>
    json(await apiFetch(`${BASE}/notices/read`, send("POST", { id: id ?? null }))),

  // The person's settings for Lu, kept by `ai` (keys never leave it).
  settings: async (): Promise<LuSettings> => json(await apiFetch("/api/ai/v1/me/lu")),
  patchSettings: async (patch: LuSettingsPatch): Promise<LuSettings> =>
    json(await apiFetch("/api/ai/v1/me/lu", send("PATCH", patch))),
  usage: async (): Promise<LuUsage> => json(await apiFetch("/api/ai/v1/me/usage")),
};

// Hooks

/** Whether Lu can be offered: false while it's unknown, or with no key, or with `lu` or `ai`
 * not there. */
export function useLuReady(): boolean {
  return !!useLuStatus().data?.ready;
}

/** Lu's status: `reason` "down" when the `lu` service isn't there at all. */
export const useLuStatus = () =>
  useQuery({
    queryKey: ["lu", "status"],
    queryFn: () =>
      luApi.status().catch(() => ({
        ready: false,
        reason: "down" as string | null,
        model: null as string | null,
      })),
    staleTime: 60_000,
  });

export const useLuSettings = (enabled = true) =>
  useQuery({ queryKey: ["lu", "settings"], queryFn: luApi.settings, enabled, retry: false });

export const useLuUsage = (enabled = true) =>
  useQuery({ queryKey: ["lu", "usage"], queryFn: luApi.usage, enabled, retry: false });

export function usePatchLuSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: luApi.patchSettings,
    onSuccess: (settings) => {
      client.setQueryData(["lu", "settings"], settings);
      void client.invalidateQueries({ queryKey: ["lu", "status"] });
      void client.invalidateQueries({ queryKey: ["ai", "keys"] });
    },
  });
}

export const useChats = (q = "", enabled = true) =>
  useQuery({ queryKey: ["lu", "chats", q], queryFn: () => luApi.chats(q || undefined), enabled });

export const useNotices = (enabled = true) =>
  useQuery({
    queryKey: ["lu", "notices"],
    queryFn: luApi.notices,
    enabled,
    refetchInterval: 60_000,
  });

export const useMemories = () =>
  useQuery({ queryKey: ["lu", "memories"], queryFn: luApi.memories });
export const useSkills = () => useQuery({ queryKey: ["lu", "skills"], queryFn: luApi.skills });
export const useRoutines = () =>
  useQuery({ queryKey: ["lu", "routines"], queryFn: luApi.routines });

/** A change to Lu's own things, refreshing what it touched. */
export function useLuChange<A, R>(fn: (args: A) => Promise<R>, refresh: string[] = []) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const key of refresh) void client.invalidateQueries({ queryKey: ["lu", key] });
    },
  });
}

/**
 * A chat as it happens: loaded, then followed (server-sent events) for each event as it's
 * added, the model's text as it's written, and whether a turn is running. Picks up where it left
 * off after a dropped connection (the browser resends `Last-Event-ID`).
 */
export function useChat(id: string | null) {
  const [view, setView] = useState<ChatView | null>(null);
  const [writing, setWriting] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const client = useQueryClient();

  useEffect(() => {
    setView(null);
    setWriting("");
    setRunning(false);
    setError(null);
    if (!id) return;
    let source: EventSource | null = null;
    let closed = false;
    luApi
      .chat(id)
      .then((loaded) => {
        if (closed) return;
        setView(loaded);
        setRunning(loaded.running);
        source = new EventSource(`${BASE}/chats/${id}/events?after=${loaded.chat.last_seq}`);
        source.addEventListener("event", (e) => {
          const event = JSON.parse((e as MessageEvent).data) as ChatEvent;
          setView((v) => (v && !v.events.some((x) => x.seq === event.seq) ? applied(v, event) : v));
          if (event.kind === "message" && event.payload.role === "assistant") setWriting("");
          if (event.kind === "turn" && event.payload.state === "ended") {
            // Its title may have changed (named from its first message, or by Lu).
            void luApi.chat(id).then(
              (fresh) =>
                !closed &&
                setView((v) =>
                  v
                    ? {
                        ...v,
                        chat: {
                          ...fresh.chat,
                          last_seq: Math.max(v.chat.last_seq, fresh.chat.last_seq),
                        },
                      }
                    : v
                )
            );
            void client.invalidateQueries({ queryKey: ["lu", "chats"] });
            void client.invalidateQueries({ queryKey: ["lu", "usage"] });
            // What Lu changed shows elsewhere in the app too.
            void client.invalidateQueries({ queryKey: ["book"] });
          }
        });
        source.addEventListener("delta", (e) => {
          const { text } = JSON.parse((e as MessageEvent).data) as { text: string };
          setWriting((w) => w + text);
        });
        source.addEventListener("state", (e) => {
          const { state } = JSON.parse((e as MessageEvent).data) as { state: string };
          setRunning(state === "running");
          if (state === "idle") setWriting("");
        });
      })
      .catch((e: unknown) => !closed && setError(e instanceof Error ? e.message : "couldn't load"));
    return () => {
      closed = true;
      source?.close();
    };
  }, [id, client]);

  const reload = useCallback(() => {
    if (id) void luApi.chat(id).then(setView);
  }, [id]);

  return { view, writing, running, error, reload, setView };
}

/** A chat with an event added: its working set follows an `items` event. */
function applied(view: ChatView, event: ChatEvent): ChatView {
  let items = view.items;
  if (event.kind === "items") {
    const removed = new Set(event.payload.removed.map((i) => i.id));
    items = [
      ...items.filter((i) => !removed.has(i.id)),
      ...event.payload.added.filter((a) => !items.some((i) => i.id === a.id)),
    ];
  }
  return {
    ...view,
    chat: { ...view.chat, last_seq: Math.max(view.chat.last_seq, event.seq) },
    events: [...view.events, event],
    items,
  };
}

// What the panel shares with the app

type LuState = {
  ready: boolean;
  open: boolean;
  chat: string | null;
  setOpen: (open: boolean) => void;
  openChat: (chat: string | null) => void;
  /** Start a chat about these, and open it. */
  ask: (items: ItemIn[]) => Promise<void>;
  /** Add these to the open chat (or the latest), opening it. */
  addToChat: (items: ItemIn[]) => Promise<void>;
  page: Page | null;
  setPage: (page: Page | null) => void;
  /** What's selected on the page, for "Add selected". */
  selection: ItemIn[];
  setSelection: (items: ItemIn[]) => void;
};

const LuContext = createContext<LuState | null>(null);

const OPEN = "lu:open";
const CHAT = "lu:chat";

export function LuProvider({ children }: { children: ReactNode }) {
  const ready = useLuReady();
  // Open again where it docks; a phone's full-screen Lu isn't reopened over the page it loads.
  const [open, setOpenState] = useState(
    () => localStorage.getItem(OPEN) === "1" && matchMedia("(min-width: 64rem)").matches
  );
  const [chat, setChat] = useState<string | null>(() => localStorage.getItem(CHAT));
  const [page, setPage] = useState<Page | null>(null);
  const [selection, setSelection] = useState<ItemIn[]>([]);
  const client = useQueryClient();

  const setOpen = useCallback((value: boolean) => {
    setOpenState(value);
    localStorage.setItem(OPEN, value ? "1" : "0");
  }, []);
  const openChat = useCallback(
    (id: string | null) => {
      setChat(id);
      if (id) localStorage.setItem(CHAT, id);
      else localStorage.removeItem(CHAT);
      setOpen(true);
    },
    [setOpen]
  );
  const ask = useCallback(
    async (items: ItemIn[]) => {
      const made = await luApi.createChat(items);
      void client.invalidateQueries({ queryKey: ["lu", "chats"] });
      openChat(made.id);
    },
    [client, openChat]
  );
  const addToChat = useCallback(
    async (items: ItemIn[]) => {
      const target = chat ?? (await luApi.chats())[0]?.id;
      if (!target) return ask(items);
      await luApi.addItems(target, items);
      openChat(target);
    },
    [chat, ask, openChat]
  );
  const value = useMemo(
    () => ({
      ready,
      open: ready && open,
      chat,
      setOpen,
      openChat,
      ask,
      addToChat,
      page,
      setPage,
      selection,
      setSelection,
    }),
    [ready, open, chat, setOpen, openChat, ask, addToChat, page, selection]
  );
  return createElement(LuContext.Provider, { value }, children);
}

const NOWHERE: LuState = {
  ready: false,
  open: false,
  chat: null,
  setOpen: () => {},
  openChat: () => {},
  ask: async () => {},
  addToChat: async () => {},
  page: null,
  setPage: () => {},
  selection: [],
  setSelection: () => {},
};

export const useLu = (): LuState => useContext(LuContext) ?? NOWHERE;

/** Say what this page is about, for Lu (the book, a title, its subject and filters). The
 * latest page to say so wins; leaving it clears it, so the route's fallback says. */
export function usePageContext(page: Omit<Page, "path"> | null) {
  const { setPage } = useLu();
  const key = JSON.stringify(page);
  const latest = useRef(page);
  latest.current = page;
  useEffect(() => {
    if (!latest.current) return;
    setPage({ ...latest.current, path: location.pathname.replace(/^\/ui/, "") || "/" });
    return () => setPage(null);
  }, [key, setPage]);
}

/** What's selected on the page, for "Add selected (n)" in Lu's composer. */
export function useLuSelection(items: ItemIn[]) {
  const { setSelection } = useLu();
  const key = JSON.stringify(items);
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => {
    setSelection(latest.current);
    return () => setSelection([]);
  }, [key, setSelection]);
}
