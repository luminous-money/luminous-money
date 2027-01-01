/**
 * Server state, through TanStack Query: reads are queries, edits are mutations.
 *
 * Edits to a transaction run one at a time, in order (a mutation scope per transaction), and each
 * reads the transaction's current version (`updated_at`) when it runs, not when it was queued. A
 * description saved on blur and a confirm a moment later therefore apply in order, and neither
 * can undo the other. Edits are partial (PATCH), so each one touches only its own fields. If the
 * version has moved on elsewhere (another tab or device), the edit is refused (409) and the data
 * is refetched.
 */
import type {
  TradeIn,
  Account,
  Book,
  AccountIn,
  Transaction,
  TransactionIn,
} from "@luminous-money/ledger-client";
import {
  keepPreviousData,
  MutationCache,
  QueryCache,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { AccountCreation } from "../components/AccountPicker.js";
import { aiApi, type AiSettingsPatch } from "./ai.js";
import {
  accountChanges,
  appApi,
  attachments as appAttachments,
  bankFeeds,
  receipts,
  reconciling,
  renameFund,
  deleteFund,
  systemApi,
  type LinkRequest,
  type BookInfo,
  type BookInvite,
  type BreakdownOptions,
  type ReportReading,
  type Role,
  type CsvProfile,
  type CategoryRule,
  type CategoryRuleIn,
  type ProposedMatch,
  type ReceiptStep,
  type Schedule,
  type ScheduleIn,
  type SchedulePatch,
} from "./appApi.js";
import { sentence, today } from "./format.js";
import { coverKey, type BookCover } from "../../shared/covers.js";
import type { Notification } from "../../shared/notifications.js";
import type { BulkEdit } from "../../shared/bulk.js";
import type { Migration } from "../../shared/migration.js";
import type { LoanIn, LoanPatch, LoanRebaseIn, LoanView } from "../../shared/loans.js";
import type { CategoryRulePatch } from "../../shared/rules.js";
import {
  api,
  ApiError,
  type BudgetBasis,
  type FundBudgetIn,
  type FundAccountIn,
  type FundAccountPatch,
  type FundIn,
  type FundMoveIn,
  type FundMovePatch,
  type FundPatch,
  type JournalFilter,
  type LedgerPageAt,
  type TransactionChanges,
} from "./ledger.js";
import {
  account,
  authConfig,
  keepFresh,
  LOGGED_OUT,
  logIn,
  logOut,
  me,
  signUp,
  type User,
} from "./session.js";

/** A 401 from anywhere means the session is over: forget the user, and the app shows login. A
 * stale edit (409) means what's on screen is out of date: read it all again (`explain` says it's
 * been reloaded). */
const onError = (error: unknown) => {
  if (error instanceof ApiError && error.status === 401) queryClient.setQueryData(keys.me, null);
  if (error instanceof ApiError && error.stale) void queryClient.invalidateQueries();
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
    },
  },
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
});

export const keys = {
  me: ["me"] as const,
  books: ["books"] as const,
  book: (book: string) => ["book", book] as const,
  accounts: (book: string) => ["book", book, "accounts"] as const,
  summary: (book: string, accounts: string[]) => ["book", book, "summary", ...accounts] as const,
  stars: (book: string) => ["book", book, "stars"] as const,
  fundStars: (book: string) => ["book", book, "fund-stars"] as const,
  lastImports: (book: string) => ["book", book, "last-imports"] as const,
  ledger: (book: string, account: string) => ["book", book, "ledger", account] as const,
  profiles: (book: string, account: string) => ["book", book, "profiles", account] as const,
  queue: (book: string) => ["book", book, "queue"] as const,
  matches: (book: string) => ["book", book, "matches"] as const,
  proposals: (book: string) => ["book", book, "proposals"] as const,
  rules: (book: string) => ["book", book, "rules"] as const,
  schedules: (book: string) => ["book", book, "schedules"] as const,
  schedule: (book: string, id: string) => ["book", book, "schedules", id] as const,
  loans: (book: string) => ["book", book, "loans"] as const,
  loan: (book: string, id: string) => ["book", book, "loans", id] as const,
  transaction: (book: string, id: string) => ["book", book, "transaction", id] as const,
};

// The system page (admins only)

/** Whether the caller is an admin: the menu offers System if so. */
export function useSystemAccess(enabled = true) {
  return useQuery({
    queryKey: ["system", "access"],
    queryFn: systemApi.access,
    staleTime: 5 * 60_000,
    enabled,
  });
}

export function useSystemInfo() {
  return useQuery({ queryKey: ["system", "info"], queryFn: systemApi.info, staleTime: 30_000 });
}

export function useCheckUpdates() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: systemApi.check,
    onSuccess: (info) => client.setQueryData(["system", "info"], info),
  });
}

// Session

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: me, staleTime: Infinity });
}

/** A new session (or none): forget everything cached for the old one, but keep the session
 * query itself, which the app is watching (removing it would leave the app watching a query
 * nothing updates any more). */
function switchSession(client: QueryClient, user: User | null) {
  client.removeQueries({ predicate: (query) => query.queryKey[0] !== keys.me[0] });
  client.setQueryData(keys.me, user);
}

export function useLogIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: logIn,
    onSuccess: (user: User) => switchSession(client, user),
  });
}

export function useSignUp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: signUp,
    onSuccess: (user: User) => switchSession(client, user),
  });
}

export function useLogOut() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: logOut,
    onSuccess: () => switchSession(client, null),
  });
}

/** Follow the session: when it ends (and can't be refreshed), show Log in; while it lasts,
 * refresh it ahead of expiry. */
export function useSessionLifecycle(loggedIn: boolean) {
  const client = useQueryClient();
  useEffect(() => {
    const ended = () => {
      if (client.getQueryData(keys.me)) switchSession(client, null);
    };
    window.addEventListener(LOGGED_OUT, ended);
    return () => window.removeEventListener(LOGGED_OUT, ended);
  }, [client]);
  useEffect(() => (loggedIn ? keepFresh() : undefined), [loggedIn]);
}

export function useAuthConfig() {
  return useQuery({ queryKey: ["auth-config"], queryFn: authConfig, staleTime: Infinity });
}

/** Account edits that change who's logged in (name, email) update the session's user. */
export function useUpdateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: account.update,
    onSuccess: (user: User) => client.setQueryData(keys.me, user),
    onError: (error) => {
      if (error instanceof ApiError && error.conflict)
        void client.invalidateQueries({ queryKey: keys.me });
    },
  });
}

export function useSessions() {
  return useQuery({ queryKey: ["account", "sessions"], queryFn: account.sessions });
}

export function useApiTokens() {
  return useQuery({ queryKey: ["account", "tokens"], queryFn: account.tokens });
}

/** An account change, refreshing what it touched. */
export function useAccountChange<A, R>(fn: (args: A) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => client.invalidateQueries({ queryKey: ["account"] }),
  });
}

/** Delete the account: everything goes, and nobody's logged in. */
export function useDeleteAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: account.delete,
    onSuccess: () => switchSession(client, null),
  });
}

// Books

/** The user's books, oldest first, with their time zones. */
export function useBooks() {
  const me = useMe();
  return useQuery({ queryKey: keys.books, queryFn: appApi.books, enabled: !!me.data });
}

/** The browser's time zone: a new book's, to start with. */
export const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Create a book, in the browser's time zone; with `text` (an export), as a copy of it. */
export function useCreateBook() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ name, text }: { name: string; text?: string }) =>
      appApi.createBook({ name, text, time_zone: browserTimeZone() }),
    onSuccess: (book) =>
      client.setQueryData<BookInfo[]>(keys.books, (books) => [...(books ?? []), book]),
  });
}

/** Delete a book and everything in it, and forget what was cached about it. */
export function useDeleteBook() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (book: BookInfo) => appApi.deleteBook(book.id, book.updated_at),
    onSuccess: (_, book) => {
      client.removeQueries({ queryKey: keys.book(book.id) });
      client.setQueryData<BookInfo[]>(keys.books, (books) =>
        books?.filter((b) => b.id !== book.id)
      );
    },
    onError: (error) => {
      if (error instanceof ApiError && error.conflict)
        void client.invalidateQueries({ queryKey: keys.books });
    },
  });
}

/** Give books without a time zone (made before every book got one) the browser's, once. */
export function useTimeZoneBackfill(books: BookInfo[] | undefined) {
  const client = useQueryClient();
  const done = useRef(new Set<string>());
  useEffect(() => {
    const missing = (books ?? []).filter((b) => !b.time_zone && !done.current.has(b.id));
    if (!missing.length) return;
    missing.forEach((b) => done.current.add(b.id));
    void Promise.all(missing.map((b) => appApi.setTimeZone(b.id, browserTimeZone()))).then(() =>
      client.invalidateQueries({ queryKey: keys.books })
    );
  }, [books, client]);
}

export function useTimeZone(book: string) {
  return useQuery({
    queryKey: [...keys.book(book), "time-zone"],
    queryFn: () => appApi.timeZone(book),
  });
}

export function useSetTimeZone(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (zone: string) => appApi.setTimeZone(book, zone),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.book(book) });
      void client.invalidateQueries({ queryKey: keys.books });
    },
  });
}

export function useRenameBook() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ book, name }: { book: Book; name: string }) =>
      api.renameBook(book.id, name, book.updated_at),
    onSuccess: (renamed) =>
      client.setQueryData<BookInfo[]>(keys.books, (books) =>
        books?.map((b) => (b.id === renamed.id ? { ...b, ...renamed } : b))
      ),
    onError: (error) => {
      if (error instanceof ApiError && error.conflict)
        void client.invalidateQueries({ queryKey: keys.books });
    },
  });
}

// Money accounts, ledgers and imports

/** Accounts with their balances and opening-balance dates, in the order asked. */
export function useSummary(book: string, accounts: string[] | undefined) {
  return useQuery({
    queryKey: keys.summary(book, accounts ?? []),
    queryFn: () => (accounts!.length ? api.summary(book, accounts!) : []),
    enabled: !!accounts,
  });
}

export function useStars(book: string) {
  return useQuery({ queryKey: keys.stars(book), queryFn: () => appApi.stars(book) });
}

export function useSetStar(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ account, starred }: { account: string; starred: boolean }) =>
      appApi.setStar(book, account, starred),
    onSuccess: (stars) => client.setQueryData(keys.stars(book), stars),
  });
}

/** The user's starred funds, budgets and goals alike: home's Budgets and Goals cards. */
export function useFundStars(book: string) {
  return useQuery({ queryKey: keys.fundStars(book), queryFn: () => appApi.fundStars(book) });
}

export function useSetFundStar(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ fund, starred }: { fund: string; starred: boolean }) =>
      appApi.setFundStar(book, fund, starred),
    onSuccess: (stars) => client.setQueryData(keys.fundStars(book), stars),
  });
}

/** The book's active funds the user starred (`kind`: only budgets, or only goals), in the
 * book's order (and the listing). */
export function useStarredFunds(book: string, kind?: "budget" | "goal") {
  const listing = useFunds(book);
  const stars = useFundStars(book);
  const starred = new Set(stars.data?.map((s) => s.toLowerCase()));
  return {
    listing: listing.data,
    funds:
      listing.data && stars.data
        ? listing.data.funds.filter(
            (f) => !f.archived && starred.has(f.name.toLowerCase()) && (!kind || f.kind === kind)
          )
        : undefined,
  };
}

/** The budgets the user starred, each over its own period, in the order they were starred. A
 * star whose budget has no amount now (or is archived) shows nothing. */
export function useStarredBudgets(book: string) {
  const status = useBudgetStatus(book);
  const stars = useFundStars(book);
  const lines = new Map(status.data?.lines.map((l) => [l.fund.toLowerCase(), l]));
  return status.data && stars.data
    ? stars.data.flatMap((fund) => lines.get(fund.toLowerCase()) ?? [])
    : undefined;
}

/** The user's starred accounts, summarized: the home page. */
export function useStarredAccounts(book: string) {
  const stars = useStars(book);
  const summary = useSummary(book, stars.data);
  return {
    data: summary.data,
    isPending: stars.isPending || summary.isPending,
    error: stars.error ?? summary.error,
  };
}

/** Add an account (with an optional opening balance), and star it. */
export function useAddAccount(book: string) {
  const create = useCreateAccount(book);
  const star = useSetStar(book);
  const client = useQueryClient();
  return useMutation({
    /** `star`: on the home page too. */
    mutationFn: async ({ star: starred, ...account }: AccountIn & { star: boolean }) => {
      const created = await create.mutateAsync(account);
      if (starred) await star.mutateAsync({ account: created.name, starred: true });
      return created;
    },
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useLastImports(book: string | undefined) {
  return useQuery({
    queryKey: keys.lastImports(book ?? ""),
    queryFn: () => appApi.lastImports(book!),
    enabled: !!book,
  });
}

/** An account's ledger, newest first, 200 transactions a page, more as you scroll. */
/**
 * An account's ledger, newest first, 200 rows a page: from the newest (the full view), or from
 * `date` back (a partial view). Pages load older below (`fetchNextPage`) and newer above
 * (`fetchPreviousPage`), until the whole ledger is loaded.
 */
export const useAccountLedger = (
  book: string,
  account: string,
  date?: string,
  { reconciled, tags = [], q = "", attached }: JournalFilter = {}
) =>
  usePages(
    [...keys.ledger(book, account), reconciled ?? null, attached ?? null, q.trim(), ...tags],
    (at) => api.accountLedger(book, account, at, { reconciled, tags, q, attached }),
    date
  );

/** The book's journal: every account's transactions, newest first, paged as a ledger is. */
export const useJournal = (book: string, date?: string, filter: JournalFilter = {}) =>
  usePages(
    [
      ...keys.book(book),
      "journal",
      filter.reconciled ?? null,
      filter.tags ?? [],
      filter.q?.trim() ?? "",
      filter.accounts ?? [],
      filter.attached ?? null,
      filter.lens ?? null,
    ],
    (at) => api.journal(book, at, filter),
    date,
    true
  );

/** The book's tags (M17), for pickers and filters. Under the book's key, so every edit
 * refreshes it. */
export const useTags = (book: string) =>
  useQuery({ queryKey: [...keys.book(book), "tags"], queryFn: () => api.tags(book) });

/** The book's budgets and goals: balances, net worth, Unallocated and where it sits, every
 * account's belongs-to and every budget's versions. Under the book's key, so every edit
 * refreshes it. */
export const useFunds = (book: string, enabled = true) =>
  useQuery({ queryKey: [...keys.book(book), "funds"], queryFn: () => api.funds(book), enabled });

/** A fund and its history. */
export const useFundHistory = (book: string, name: string) =>
  useQuery({
    queryKey: [...keys.book(book), "funds", "history", name],
    queryFn: () => api.fundHistory(book, name),
  });

/** A change to funds: everything about the book is refreshed after it. With `settle`, it's
 * pending until what's on screen has been read again (a form that holds until it shows). */
function useFundChange<A, R>(book: string, fn: (args: A) => Promise<R>, settle = false) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      const refreshed = client.invalidateQueries({ queryKey: keys.book(book) });
      if (settle) await refreshed;
    },
  });
}

export const useCreateFund = (book: string) =>
  useFundChange(book, (f: FundIn) => api.createFund(book, f));
export const usePatchFund = (book: string) =>
  useFundChange(book, ({ name, patch }: { name: string; patch: FundPatch }) =>
    api.patchFund(book, name, patch)
  );
export const useRenameFund = (book: string) =>
  useFundChange(
    book,
    ({ name, to, updated_at }: { name: string; to: string; updated_at: string }) =>
      renameFund(book, name, to, updated_at)
  );
export const useArchiveFund = (book: string) =>
  useFundChange(
    book,
    ({ name, ...body }: { name: string; updated_at: string; date?: string; to: string }) =>
      api.archiveFund(book, name, body)
  );
export const useUnarchiveFund = (book: string) =>
  useFundChange(book, ({ name, updated_at }: { name: string; updated_at: string }) =>
    api.unarchiveFund(book, name, updated_at)
  );
export const useDeleteFund = (book: string) =>
  useFundChange(book, ({ name, updated_at }: { name: string; updated_at: string }) =>
    deleteFund(book, name, updated_at)
  );
export const useMoveFunds = (book: string) =>
  useFundChange(book, (m: FundMoveIn) => api.moveFunds(book, m));
/** Several moves at once (a move with several amounts). */
export const useMoveFundsBatch = (book: string) =>
  useFundChange(book, (moves: FundMoveIn[]) => api.moveFundsBatch(book, moves));

/** A commodity's prices, newest first (for turning dollars into shares on a day). */
export const usePrices = (book: string, commodity: string, enabled = true) =>
  useQuery({
    queryKey: [...keys.book(book), "prices", commodity],
    queryFn: () => api.prices(book, commodity),
    enabled: enabled && !!commodity,
  });

/** Transactions that take a share a fund doesn't have (Funds B): what review marks, and puts
 * first. Under the book's key, so every edit refreshes it. */
export const useShort = (book: string) =>
  useQuery({
    queryKey: [...keys.book(book), "funds", "short"],
    queryFn: () => api.shortTransactions(book),
  });

/** The book's notifications (Funds B): the bell's queue. Under the book's key, so every edit
 * refreshes it; and again when the app comes back into view. */
export const useNotifications = (book: string, enabled = true) =>
  useQuery({
    queryKey: [...keys.book(book), "notifications"],
    queryFn: () => appApi.notifications(book),
    enabled,
    refetchOnWindowFocus: true,
  });

/** Dismiss a notification, for the caller (one that can be: a bank feed's problem). Several can
 * go at once: each takes only itself off the queue on screen (the answer to one may be from
 * before another went), which is then read again. */
export function useDismissNotification(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => appApi.dismissNotification(book, id),
    onSuccess: (_, id) => {
      const key = [...keys.book(book), "notifications"];
      client.setQueryData<Notification[]>(key, (queue) => queue?.filter((n) => n.id !== id));
      void client.invalidateQueries({ queryKey: key });
    },
  });
}

/** The days a fund was covered, and by what, oldest first. Under the book's key, so every edit
 * refreshes it. */
export const useCovers = (book: string) =>
  useQuery({
    queryKey: [...keys.book(book), "covers"],
    queryFn: () => appApi.covers(book),
    refetchOnWindowFocus: true,
  });

/** Say Unallocated's covers are right. As with dismissing, several can go at once. */
export function useConfirmCovers(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (covers: BookCover[]) =>
      appApi.confirmCovers(
        book,
        covers.map((c) => ({ fund: c.fund, date: c.date, amount: c.unallocated.number }))
      ),
    onSuccess: (_, confirmed) => {
      const key = [...keys.book(book), "covers"];
      const done = new Set(confirmed.map(coverKey));
      client.setQueryData<BookCover[]>(key, (covers) =>
        covers?.map((c) => (done.has(coverKey(c)) ? { ...c, unconfirmed: false } : c))
      );
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: [...keys.book(book), "notifications"] });
    },
    // It changed since it was read: show what it is now.
    onError: () => void client.invalidateQueries({ queryKey: [...keys.book(book), "covers"] }),
  });
}

/** Belongs-to (managers): made, changed and deleted. */
export const useCreateLink = (book: string) =>
  useFundChange(book, (d: FundAccountIn) => api.createLink(book, d), true);
export const usePatchLink = (book: string) =>
  useFundChange(book, ({ id, patch }: { id: string; patch: FundAccountPatch }) =>
    api.patchLink(book, id, patch)
  );
export const useDeleteLink = (book: string) =>
  useFundChange(book, ({ id, updated_at }: { id: string; updated_at: string }) =>
    api.deleteLink(book, id, updated_at)
  );
export const usePatchMove = (book: string) =>
  useFundChange(book, ({ id, patch }: { id: string; patch: FundMovePatch }) =>
    api.patchMove(book, id, patch)
  );
export const useDeleteMove = (book: string) =>
  useFundChange(book, ({ id, updated_at }: { id: string; updated_at: string }) =>
    api.deleteMove(book, id, updated_at)
  );

/** Keyset pages loading either way: older below (`fetchNextPage`), newer above
 * (`fetchPreviousPage`), from the newest or from `date` back. With `keepShown`, what was shown
 * stays while another key's pages load (a search being typed). */
function usePages<P extends { next_cursor: string | null; prev_cursor: string | null }>(
  key: readonly unknown[],
  fetch: (at: LedgerPageAt) => Promise<P>,
  date?: string,
  keepShown = false
) {
  return useInfiniteQuery({
    queryKey: [...key, date ?? null],
    queryFn: ({ pageParam }) => fetch(pageParam),
    ...(keepShown ? { placeholderData: keepPreviousData } : {}),
    initialPageParam: (date ? { date } : {}) as LedgerPageAt,
    getNextPageParam: (page): LedgerPageAt | undefined =>
      page.next_cursor ? { cursor: page.next_cursor } : undefined,
    getPreviousPageParam: (page): LedgerPageAt | undefined =>
      page.prev_cursor ? { after: page.prev_cursor } : undefined,
  });
}

export function useCreateTransaction(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (transaction: TransactionIn) => api.createTransaction(book, transaction),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useProfiles(book: string, account: string | undefined) {
  return useQuery({
    queryKey: keys.profiles(book, account ?? ""),
    queryFn: () => appApi.profiles(book, account!),
    enabled: !!account,
  });
}

export function useSaveProfile(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      account,
      profile,
      mode,
    }: {
      account: string;
      profile: CsvProfile;
      mode: "replace" | "add";
    }) => appApi.saveProfile(book, account, profile, mode),
    onSuccess: (profiles, { account }) =>
      client.setQueryData(keys.profiles(book, account), profiles),
  });
}

export function useImport(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ account, file }: { account: string; file: File }) =>
      appApi.importFile(book, account, file),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useAccounts(book: string, enabled = true) {
  return useQuery({ queryKey: keys.accounts(book), queryFn: () => api.accounts(book), enabled });
}

/** `fresh`: fetched again on every mount, even if cached (the nav's count keeps it cached, so
 * Review would otherwise show what it was before rules or the AI changed it). */
type Freshness = { enabled?: boolean; fresh?: boolean };
const freshness = ({ enabled = true, fresh = false }: Freshness) => ({
  enabled,
  refetchOnMount: fresh ? ("always" as const) : true,
});

export function useQueue(book: string, options: Freshness = {}) {
  return useQuery({
    queryKey: keys.queue(book),
    queryFn: () => api.staged(book),
    ...freshness(options),
  });
}

/** Transfers paired in review (two imports made one), by their transaction. */
export function useTransfers(book: string) {
  return useQuery({
    queryKey: [...keys.book(book), "transfers"],
    queryFn: () => appApi.transfers(book),
  });
}

/** Reject a paired transfer: the two it was made of come back. */
export function useRejectTransfer(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => appApi.rejectTransfer(book, id),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

/** Import rows whose match is up for review. */
export function useMatches(book: string, options: Freshness = {}) {
  return useQuery({
    queryKey: keys.matches(book),
    queryFn: () => appApi.matches(book),
    ...freshness(options),
  });
}

/** Transactions in review for a proposed match that aren't unconfirmed (one entered by hand). */
function matchedOnly(queue: Transaction[] | undefined, matches: ProposedMatch[] | undefined) {
  const unconfirmed = new Set(queue?.map((t) => t.id));
  return [...new Set(matches?.map((m) => m.transaction_id!) ?? [])].filter(
    (id) => id && !unconfirmed.has(id)
  );
}

/**
 * What review shows: unconfirmed transactions, plus transactions with a proposed match (which may
 * be confirmed already, like one entered by hand), newest first, each with its matches.
 */
export function useReviewQueue(book: string) {
  const queue = useQueue(book, { fresh: true });
  const matches = useMatches(book, { fresh: true });
  const extra = matchedOnly(queue.data, matches.data);
  const fetched = useQueries({
    queries: extra.map((id) => ({
      queryKey: keys.transaction(book, id),
      queryFn: () => api.transaction(book, id),
    })),
  });
  const loading = queue.isPending || matches.isPending || fetched.some((q) => q.isPending);
  const items = loading
    ? undefined
    : // The queue comes oldest first: reversed, the latest entered of a day comes first too.
      [...(queue.data ?? []), ...fetched.flatMap((q) => (q.data ? [q.data] : []))]
        .reverse()
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((transaction) => ({
          transaction,
          matches: matches.data!.filter((m) => m.transaction_id === transaction.id),
        }));
  return { items, error: queue.error ?? matches.error };
}

/** How many transactions review holds (the nav's badge), without fetching the matched ones;
 * undefined while loading or with no book. */
export function useReviewCount(book: string | undefined) {
  const queue = useQueue(book ?? "", { enabled: !!book });
  const matches = useMatches(book ?? "", { enabled: !!book });
  if (!queue.data || !matches.data) return undefined;
  return queue.data.length + matchedOnly(queue.data, matches.data).length;
}

/** After a match changes, everything showing transactions may have. */
function matchesChanged(book: string, matches: ProposedMatch[]) {
  queryClient.setQueryData(keys.matches(book), matches);
  void queryClient.invalidateQueries({ queryKey: keys.queue(book) });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "ledger"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "summary"] });
}

/** Set a row's transaction: a candidate (swapping if another row holds it), or null for new. */
export function useAssign(book: string) {
  return useMutation({
    mutationFn: ({ row, to }: { row: ProposedMatch; to: string | null }) =>
      appApi.assign(book, row, to),
    onSuccess: (matches) => matchesChanged(book, matches),
  });
}

export function useConfirmMatch(book: string) {
  return useMutation({
    mutationFn: (row: ProposedMatch) => appApi.confirmMatch(book, row),
    onSuccess: (matches) => matchesChanged(book, matches),
  });
}

// Investments

export function useHoldings(book: string, account: string, enabled = true) {
  return useQuery({
    queryKey: ["book", book, "holdings", account],
    queryFn: () => api.holdings(book, account),
    enabled,
  });
}

export function useCommodities(book: string) {
  return useQuery({
    queryKey: ["book", book, "commodities"],
    queryFn: () => api.commodities(book),
  });
}

export function useLastPriceFetch(book: string) {
  return useQuery({
    queryKey: ["book", book, "price-fetch"],
    queryFn: () => appApi.lastPriceFetch(book),
  });
}

/** Anything that changes prices or holdings: refresh everything in the book. */
function investmentMutation<T, R>(book: string, fn: (input: T) => Promise<R>) {
  return {
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.book(book) }),
  };
}

export const useSetCommodity = (book: string) =>
  useMutation(
    investmentMutation(book, (c: { currency: string } & Parameters<typeof api.setCommodity>[2]) =>
      api.setCommodity(book, c.currency, c)
    )
  );

export const useAddPrice = (book: string) =>
  useMutation(
    investmentMutation(book, (p: Parameters<typeof api.addPrice>[1]) => api.addPrice(book, p))
  );

export const useRevalue = (book: string, account: string) =>
  useMutation(
    investmentMutation(book, (r: Parameters<typeof api.revalue>[2]) =>
      api.revalue(book, account, r)
    )
  );

export const useSetAccount = (book: string, account: string) =>
  useMutation(
    investmentMutation(book, (p: Parameters<typeof api.setAccount>[2]) =>
      api.setAccount(book, account, p)
    )
  );

/** Set an account as a cashflow account or not, or (null) back to its parent's or the default.
 * Reports change with it, so everything in the book is refreshed. */
export function useSetCashflow(book: string) {
  return useMutation({
    mutationFn: (change: { account: string; updated_at: string; cashflow: boolean | null }) =>
      api.setAccount(book, change.account, {
        updated_at: change.updated_at,
        cashflow: change.cashflow,
      } as Parameters<typeof api.setAccount>[2]),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

/** Count accounts as spending, or stop (Loans step 2): each with the version read. Budgets and
 * reports change with it, so everything in the book is refreshed. */
export function useCountAsSpending(book: string) {
  return useMutation({
    mutationFn: async (
      changes: { account: string; updated_at: string; outflow: string | null }[]
    ) => {
      for (const c of changes)
        await api.setAccount(book, c.account, {
          updated_at: c.updated_at,
          outflow: c.outflow ?? "",
        } as Parameters<typeof api.setAccount>[2]);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export const useTrade = (book: string, account: string) =>
  useMutation(investmentMutation(book, (t: TradeIn) => api.trade(book, account, t)));

export const useFetchPrices = (book: string) =>
  useMutation(investmentMutation(book, () => appApi.fetchPricesNow(book)));

// Categorization

/** Transaction ID to what categorization proposed, for the review queue. */
export function useProposals(book: string) {
  return useQuery({ queryKey: keys.proposals(book), queryFn: () => appApi.proposals(book) });
}

/** Select mode's bulk edits ("also categorize N similar" too): the selection and what to do to
 * it, in one request and one write (`shared/bulk.ts`). Settles once what shows them is read again,
 * so the next edit is made against their new versions. */
export function useBulk(book: string) {
  return useMutation({
    mutationFn: (edit: BulkEdit) => appApi.bulk(book, edit),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useRules(book: string) {
  return useQuery({ queryKey: keys.rules(book), queryFn: () => appApi.rules(book) });
}

export function useRule(book: string, id: string | undefined) {
  return useQuery({
    queryKey: [...keys.rules(book), id ?? ""],
    queryFn: () => appApi.rule(book, id!),
    enabled: !!id,
  });
}

export function useSaveRule(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, rule }: { id?: string; rule: CategoryRuleIn | CategoryRulePatch }) =>
      appApi.saveRule(book, rule, id),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.rules(book) }),
  });
}

export function useDeleteRule(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (rule: CategoryRule) => appApi.deleteRule(book, rule),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.rules(book) }),
  });
}

/** Re-apply a rule to the unconfirmed transactions it covers. */
export function useApplyRule(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => appApi.applyRule(book, id),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useCategorizers(book: string) {
  return useQuery({
    queryKey: [...keys.rules(book), "categorizers"],
    queryFn: () => appApi.categorizers(book),
  });
}

// Schedules

export function useSchedules(book: string) {
  return useQuery({ queryKey: keys.schedules(book), queryFn: () => appApi.schedules(book) });
}

export function useSchedule(book: string, id: string | undefined) {
  return useQuery({
    queryKey: keys.schedule(book, id ?? ""),
    queryFn: () => appApi.schedule(book, id!),
    enabled: !!id,
  });
}

export function useUpcoming(book: string) {
  return useQuery({
    queryKey: [...keys.schedules(book), "upcoming"],
    queryFn: () => appApi.upcoming(book),
  });
}

/** Transaction ID to schedule ID, for marking scheduled transactions. */
export function useScheduled(book: string) {
  return useQuery({
    queryKey: [...keys.schedules(book), "occurrences"],
    queryFn: () => appApi.scheduled(book),
  });
}

/** Saving or deleting a schedule may stage transactions: refresh everything in the book. */
const schedulesChanged = (book: string) =>
  queryClient.invalidateQueries({ queryKey: keys.book(book) });

export function useSaveSchedule(book: string) {
  return useMutation({
    mutationFn: ({ id, schedule }: { id?: string; schedule: ScheduleIn | SchedulePatch }) =>
      id
        ? appApi.editSchedule(book, id, schedule as SchedulePatch)
        : appApi.createSchedule(book, schedule as ScheduleIn),
    onSuccess: () => schedulesChanged(book),
  });
}

export function useDeleteSchedule(book: string) {
  return useMutation({
    mutationFn: (schedule: Schedule) => appApi.deleteSchedule(book, schedule),
    onSuccess: () => schedulesChanged(book),
  });
}

// Loans

export function useLoans(book: string) {
  return useQuery({ queryKey: keys.loans(book), queryFn: () => appApi.loans(book) });
}

export function useLoan(book: string, id: string | undefined) {
  return useQuery({
    queryKey: keys.loan(book, id ?? ""),
    queryFn: () => appApi.loan(book, id!),
    enabled: !!id,
  });
}

/** A loan's changes write and stage transactions: refresh everything in the book. */
export function useSaveLoan(book: string) {
  return useMutation({
    mutationFn: ({ id, loan }: { id?: string; loan: LoanIn | LoanPatch }) =>
      id ? appApi.editLoan(book, id, loan as LoanPatch) : appApi.createLoan(book, loan as LoanIn),
    onSuccess: () => schedulesChanged(book),
  });
}

export function useRebaseLoan(book: string) {
  return useMutation({
    mutationFn: ({ id, rebase }: { id: string; rebase: LoanRebaseIn }) =>
      appApi.rebaseLoan(book, id, rebase),
    onSuccess: () => schedulesChanged(book),
  });
}

export function useExtraPayment(book: string) {
  return useMutation({
    mutationFn: ({
      id,
      payment,
    }: {
      id: string;
      payment: { date: string; amount: string; from?: string | null };
    }) => appApi.extraPayment(book, id, payment),
    onSuccess: () => schedulesChanged(book),
  });
}

export function useDeleteLoan(book: string) {
  return useMutation({
    mutationFn: (loan: LoanView) => appApi.deleteLoan(book, loan),
    onSuccess: () => schedulesChanged(book),
  });
}

/** "Not this time": delete a scheduled occurrence. It doesn't come back, since its schedule
 * already ran for that date. */
export function useDropOccurrence(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (t: Transaction) => api.deleteTransaction(book, t),
    onSuccess: (_, t) => {
      client.setQueryData<Transaction[]>(keys.queue(book), (queue) =>
        queue?.filter((q) => q.id !== t.id)
      );
      void client.invalidateQueries({ queryKey: keys.book(book) });
    },
  });
}

export function useTransaction(book: string, id: string) {
  return useQuery({
    queryKey: keys.transaction(book, id),
    queryFn: () => api.transaction(book, id),
    enabled: !!id,
  });
}

/** The freshest copy we have: the transaction's own query, the queue, or the server. */
async function latest(book: string, id: string): Promise<Transaction> {
  return (
    queryClient.getQueryData<Transaction>(keys.transaction(book, id)) ??
    queryClient.getQueryData<Transaction[]>(keys.queue(book))?.find((t) => t.id === id) ??
    (await api.transaction(book, id))
  );
}

/** Put a saved transaction everywhere it's cached. Confirmed ones leave the queue; one that
 * was unconfirmed has its proposal (if any) settled: was it kept? */
function remember(book: string, saved: Transaction) {
  const wasUnconfirmed =
    queryClient.getQueryData<Transaction[]>(keys.queue(book))?.some((t) => t.id === saved.id) ||
    queryClient.getQueryData<Transaction>(keys.transaction(book, saved.id))?.flag === "!";
  if (saved.flag === "*" && wasUnconfirmed) void appApi.settle(book, saved.id);
  queryClient.setQueryData(keys.transaction(book, saved.id), saved);
  queryClient.setQueryData<Transaction[]>(keys.queue(book), (queue) =>
    queue?.flatMap((t) => (t.id !== saved.id ? [t] : saved.flag === "!" ? [saved] : []))
  );
  void queryClient.invalidateQueries({ queryKey: ["book", book, "summary"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "ledger"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "tree"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "tags"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "funds"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "covers"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "notifications"] });
  void queryClient.invalidateQueries({ queryKey: ["book", book, "journal"] });
}

/** Edit a transaction, its edits in order. An edit is its changes, or (for one that rewrites
 * splits a moment after another may have) how to make them from the latest copy. */
export function useEditTransaction(book: string, id: string) {
  const client = useQueryClient();
  return useMutation({
    scope: { id: `transaction:${book}:${id}` },
    mutationFn: async (changes: TransactionChanges | ((t: Transaction) => TransactionChanges)) => {
      const current = await latest(book, id);
      const made = typeof changes === "function" ? changes(current) : changes;
      return api.patch(book, id, made, current.updated_at);
    },
    onSuccess: (saved) => remember(book, saved),
    onError: (error) => {
      if (error instanceof ApiError && error.conflict) {
        void client.invalidateQueries({ queryKey: keys.book(book) });
      }
    },
  });
}

/** Delete a transaction for good, against the version last read or saved. What showed it is
 * read again; the transaction itself isn't, since it's gone. */
export function useDeleteTransaction(book: string, id: string) {
  const client = useQueryClient();
  return useMutation({
    scope: { id: `transaction:${book}:${id}` },
    mutationFn: async () => api.deleteTransaction(book, await latest(book, id)),
    onSuccess: () => {
      client.setQueryData<Transaction[]>(keys.queue(book), (queue) =>
        queue?.filter((q) => q.id !== id)
      );
      void client.invalidateQueries({
        queryKey: keys.book(book),
        predicate: (query) => query.queryKey[2] !== "transaction" || query.queryKey[3] !== id,
      });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.conflict) {
        void client.invalidateQueries({ queryKey: keys.book(book) });
      }
    },
  });
}

export function useCreateAccount(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (account: AccountIn) => api.createAccount(book, account),
    onSuccess: (account) => {
      client.setQueryData<Account[]>(
        keys.accounts(book),
        (accounts) => accounts && [...accounts.filter((a) => a.name !== account.name), account]
      );
      void client.invalidateQueries({ queryKey: keys.accounts(book) });
    },
  });
}

/** The book's invoice fetches (Attach invoice), asked every 2 seconds while one's fetching; when
 * one's done, the transaction (and review) are read again, holding its file. */
export function useInvoiceFetches(book: string) {
  const client = useQueryClient();
  const fetches = useQuery({
    queryKey: ["book", book, "invoice-fetches"],
    queryFn: () => appApi.invoiceFetches(book),
    refetchInterval: (query) =>
      query.state.data?.some((f) => f.state === "fetching") ? 2000 : false,
  });
  const fetching = (fetches.data ?? [])
    .filter((f) => f.state === "fetching")
    .map((f) => f.transaction_id);
  const was = useRef<string[]>([]);
  useEffect(() => {
    const ended = was.current.filter((id) => !fetching.includes(id));
    was.current = fetching;
    for (const id of ended) void client.invalidateQueries({ queryKey: keys.transaction(book, id) });
    if (ended.length) void client.invalidateQueries({ queryKey: keys.queue(book) });
  }, [book, client, fetching.join(" ")]);
  return fetches;
}

/** Start fetching a transaction's invoice (Attach invoice). */
export function useFetchInvoice(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (transaction: string) => appApi.fetchInvoice(book, transaction),
    onSettled: () => client.invalidateQueries({ queryKey: ["book", book, "invoice-fetches"] }),
  });
}

/** The book's migration from another system (null: not started), checked every 2 seconds while
 * it's suggesting categories in the background. */
export function useMigration(book: string) {
  return useQuery({
    queryKey: ["book", book, "migration"],
    queryFn: async () => (await appApi.migration.get(book)).migration,
    refetchInterval: (query) => {
      const job = query.state.data?.state.suggest;
      return job && job !== "skipped" && job.status === "running" ? 2000 : false;
    },
  });
}

/** Keep a migration the server sent back as the book's. */
export function useRememberMigration(book: string) {
  const client = useQueryClient();
  return (migration: Migration) => client.setQueryData(["book", book, "migration"], migration);
}

/** Open a chart of accounts' accounts, in one write. */
export function useCreateAccounts(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (accounts: AccountIn[]) => api.createAccounts(book, accounts),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

/** "Create account" for a book's pickers, once its accounts have loaded. */
export function useAccountCreation(book: string): AccountCreation | undefined {
  const accounts = useAccounts(book);
  const create = useCreateAccount(book);
  if (!accounts.data) return undefined;
  return {
    accounts: accounts.data,
    submit: (name) => create.mutateAsync({ name, kind: "leaf" }),
  };
}

/** What went wrong, for display, as a sentence. An edit against a version that moved on says
 * so (what it was made against has been read again: every stale 409 reloads the book's data);
 * any other refusal says the server's own reason. */
export function explain(error: unknown): string {
  if (error instanceof ApiError && error.stale)
    return "This changed somewhere else since you opened it, and has been reloaded: look it over, then try again.";
  return sentence((error as Error).message ?? String(error));
}

const skippedKey = (book: string) => `luminous-money:skipped:${book}`;

/** Skipped IDs, last skipped last. They stay skipped for the browser session. */
export function readSkipped(book: string): string[] {
  try {
    return JSON.parse(sessionStorage.getItem(skippedKey(book)) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function writeSkipped(book: string, ids: string[]) {
  sessionStorage.setItem(skippedKey(book), JSON.stringify(ids));
}

// Bank feeds

const bankKeys = {
  /** Every book's (a change in one may show in another: a link, a share). */
  connections: ["bank-feeds"] as const,
  connectionsIn: (book: string) => ["bank-feeds", book] as const,
  status: (book: string) => ["book", book, "bank-status"] as const,
};

/** The connections the book sees: the caller's own, and those shared with it. */
export function useBankConnections(book: string) {
  return useQuery({
    queryKey: bankKeys.connectionsIn(book),
    queryFn: () => bankFeeds.connections(book),
  });
}

/** What each linked account's bank reports, by account. */
export function useBankStatus(book: string) {
  return useQuery({ queryKey: bankKeys.status(book), queryFn: () => bankFeeds.status(book) });
}

/** A bank-feed change: refresh the connections, and (it may have imported) the book. */
function useBankChange<A, R>(fn: (args: A) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: bankKeys.connections });
      void client.invalidateQueries({ queryKey: ["book"] });
    },
  });
}

export const useConnectBank = () => useBankChange(bankFeeds.connect);
export const useDisconnectBank = () => useBankChange(bankFeeds.disconnect);
export const useSyncBank = (book: string) =>
  useBankChange((id: string) => bankFeeds.sync(book, id));
/** Share a connection of the caller's with the book, or change what's shared. */
export const useShareBank = (book: string) =>
  useBankChange((v: { id: string; all: boolean; accounts: string[]; updated_at: string | null }) =>
    bankFeeds.share(book, v.id, { all: v.all, accounts: v.accounts, updated_at: v.updated_at })
  );
export const useUnshareBank = (book: string) =>
  useBankChange((v: { id: string; updated_at: string }) =>
    bankFeeds.unshare(book, v.id, v.updated_at)
  );
export const useLinkBank = (book: string) =>
  useBankChange((link: LinkRequest) => bankFeeds.link(book, link));

/** The book's link attempts; polled while any is still fetching the bank's history. */
export function useBankAttempts(book: string) {
  return useQuery({
    queryKey: ["book", book, "bank-attempts"],
    queryFn: () => bankFeeds.attempts(book),
    refetchInterval: (query) =>
      query.state.data?.some((a) => a.state === "fetching") ? 3000 : false,
  });
}

export const useAttemptLink = (book: string) =>
  useBankChange((link: LinkRequest) => bankFeeds.attempt(book, link));
export const useConfirmLink = (book: string) =>
  useBankChange((id: string) => bankFeeds.confirm(book, id));
export const useCancelLink = (book: string) =>
  useBankChange((id: string) => bankFeeds.cancel(book, id));
export const useUnlinkBank = (book: string) =>
  useBankChange((id: string) => bankFeeds.unlink(book, id));

/** A brokerage link's dividend account: the book's bank status says it again after. */
export function useSetDividends(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; dividends: string | null; updated_at: string }) =>
      bankFeeds.setDividends(book, v.id, v.dividends, v.updated_at),
    onSettled: () => client.invalidateQueries({ queryKey: bankKeys.status(book) }),
  });
}

/** What reading a brokerage link again would do. */
export const useRereadPreview = (book: string) =>
  useMutation({ mutationFn: (id: string) => bankFeeds.rereadPreview(book, id) });

/** Read a brokerage link again: everything about the book may have moved. */
export const useReread = (book: string) =>
  useBankChange((id: string) => bankFeeds.reread(book, id));

// The chart of accounts

export function useAccountTree(book: string) {
  return useQuery({ queryKey: ["book", book, "tree"], queryFn: () => api.accountTree(book) });
}

/** A change to accounts: everything about the book may have moved. */
function useChartChange<A, R>(book: string, fn: (args: A) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

// Sharing (M13)

/** The caller's role in the book (owner, manage, write, read), from the book list. */
export function useRole(book: string): Role | undefined {
  return (useBooks().data?.find((b) => b.id === book)?.role ?? undefined) as Role | undefined;
}

/** Whether the caller may change the book (write or more). Unknown yet counts as yes, so
 * nothing flickers away for the usual case. */
export const useCanWrite = (book: string) => {
  const role = useRole(book);
  return role === undefined || role !== "read";
};

/** Whether the caller manages the book (sets funds up, say). Unknown yet counts as no: managing
 * is the exception. */
export const useCanManage = (book: string) => {
  const role = useRole(book);
  return role === "owner" || role === "manage";
};

export function useMembers(book: string) {
  return useQuery({
    queryKey: [...keys.book(book), "members"],
    queryFn: () => appApi.sharing.members(book),
  });
}

/** A change to who has the book: the members, and the book list (roles, books left). */
function useSharingChange<A, R>(book: string, fn: (args: A) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [...keys.book(book), "members"] });
      void client.invalidateQueries({ queryKey: keys.books });
    },
  });
}

export const useSetRole = (book: string) =>
  useSharingChange(book, (a: { user: string; role: BookInvite["role"]; updatedAt: string }) =>
    appApi.sharing.setRole(book, a.user, a.role, a.updatedAt)
  );
export const useRemoveMember = (book: string) =>
  useSharingChange(book, (user: string) => appApi.sharing.remove(book, user));
export const useInvite = (book: string) =>
  useSharingChange(book, (a: { role: BookInvite["role"]; email: string; label: string }) =>
    appApi.sharing.invite(book, a)
  );
export const useRevokeInvite = (book: string) =>
  useSharingChange(book, (id: string) => appApi.sharing.revoke(book, id));

export function useInvitation(token: string) {
  return useQuery({
    queryKey: ["invitation", token],
    queryFn: () => appApi.sharing.invitation(token),
    retry: false,
  });
}

export function useAcceptInvitation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => appApi.sharing.accept(token),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.books }),
  });
}

// Reports (M12): each refetches when anything in the book changes.

const reportKey = (book: string, name: string, ...rest: unknown[]) =>
  [...keys.book(book), "reports", name, today(), ...rest] as const;

export const useSpendingReport = (book: string) =>
  useQuery({
    queryKey: reportKey(book, "spending"),
    queryFn: () => appApi.reports.spending(book, today()),
  });

export const useCashFlowReport = (book: string, tags: string[] = []) =>
  useQuery({
    queryKey: reportKey(book, "cash-flow", { tags }),
    queryFn: () => appApi.reports.cashFlow(book, today(), tags),
  });

export const useBreakdownReport = (book: string, options: BreakdownOptions) =>
  useQuery({
    queryKey: reportKey(book, "breakdown", options),
    queryFn: () => appApi.reports.breakdown(book, today(), options),
    placeholderData: (previous) => previous, // keep the donut while the next level loads
  });

/** What a Cash flow breakdown counts, split by split (its transactions window). */
export const useFlowSplits = (book: string, options: BreakdownOptions) =>
  useQuery({
    queryKey: reportKey(book, "flow-splits", options),
    queryFn: () => appApi.reports.flowSplits(book, today(), options),
    placeholderData: (previous) => previous, // kept, dimmed, while the next loads
  });

export const useLargestReport = (book: string, reading: ReportReading = {}) =>
  useQuery({
    queryKey: reportKey(book, "largest", reading),
    queryFn: () => appApi.reports.largest(book, today(), reading),
  });

export const useNetWorthReport = (book: string) =>
  useQuery({
    queryKey: reportKey(book, "net-worth"),
    queryFn: () => appApi.reports.netWorth(book, today()),
  });

export const useTypicalReport = (book: string, account: string, enabled = true) =>
  useQuery({
    queryKey: reportKey(book, "typical", account),
    queryFn: () => appApi.reports.typical(book, today(), account),
    enabled,
  });

// Budgets (Budgets and goals): funds that refill, and the monthly total

/** Every budget with an amount today: each over its own period, or all per month; and this
 * month's total, budgets and Other. */
export function useBudgetStatus(book: string, basis: BudgetBasis = "period") {
  const on = today();
  return useQuery({
    queryKey: [...keys.book(book), "budgets", basis, on],
    queryFn: () => api.budgetStatus(book, on, basis),
  });
}

/** Set (or, with 0, end) a budget's amount from a period on. */
export const useSetBudget = (book: string) =>
  useFundChange(book, ({ name, ...b }: FundBudgetIn & { name: string }) =>
    api.setBudget(book, name, b)
  );

/** The monthly total's versions (about what the household spends a month). */
export const useSpendingTotals = (book: string) =>
  useQuery({
    queryKey: [...keys.book(book), "spending-total"],
    queryFn: () => api.spendingTotals(book),
  });

/** Set (or, with 0, end) the monthly total from a month on (managers). */
export const useSetSpendingTotal = (book: string) =>
  useFundChange(book, (t: { start: string; amount: string; updated_at?: string | null }) =>
    api.setSpendingTotal(book, t)
  );

/** The book's settings: its time zone, and the day its weeks start. */
export function useBookSettings(book: string) {
  return useQuery({
    queryKey: [...keys.book(book), "settings"],
    queryFn: () => appApi.settings(book),
  });
}

export function usePatchSettings(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Parameters<typeof appApi.patchSettings>[1]) =>
      appApi.patchSettings(book, patch),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

// AI and receipts (M16)

/** The ai service's health: null when it can't be reached (then nothing AI is offered). */
export function useAiHealth() {
  return useQuery({ queryKey: ["ai", "health"], queryFn: aiApi.health, staleTime: 60_000 });
}

/** What the book's AI has cost this month. */
export function useAiUsage(book: string, enabled = true) {
  return useQuery({
    queryKey: ["book", book, "ai", "usage"],
    queryFn: () => aiApi.usage(book),
    enabled,
    retry: false,
  });
}

export function useAiSettings(book: string, enabled = true) {
  return useQuery({
    queryKey: ["book", book, "ai"],
    queryFn: () => aiApi.settings(book),
    enabled,
    retry: false,
  });
}

/** Whether receipts can be captured into the book: the service up, the book's AI ready, and
 * the caller able to change the book. */
export function useReceiptsReady(book: string | undefined): boolean {
  const health = useAiHealth();
  const settings = useAiSettings(book ?? "", !!book && !!health.data);
  const canWrite = useCanWrite(book ?? "");
  return !!book && !!health.data && !!settings.data?.ready && canWrite;
}

function useAiChange<A>(book: string, fn: (args: A) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (settings) => {
      client.setQueryData(["book", book, "ai"], settings);
      void client.invalidateQueries({ queryKey: ["ai", "keys"] });
    },
  });
}

/** The caller's own AI keys, with the books using each (shared connections). */
export function useAiKeys(enabled = true) {
  return useQuery({ queryKey: ["ai", "keys"], queryFn: aiApi.keys, enabled, retry: false });
}

/** Delete one of the caller's keys: every book using it has none. */
export function useDeleteAiKey() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: aiApi.deleteKey,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["ai", "keys"] });
      void client.invalidateQueries({ queryKey: ["book"] });
    },
  });
}
export const usePatchAi = (book: string) =>
  useAiChange(book, (patch: AiSettingsPatch) => aiApi.patch(book, patch));
export const useSetAiKey = (book: string) =>
  useAiChange(book, (key: { api_key: string } | { credential_id: string }) =>
    aiApi.setKey(book, key)
  );
export const useClearAiKey = (book: string) => useAiChange(book, () => aiApi.clearKey(book));

/** Send a batch of receipts: it's read in the background, landing in review. */
export function useSendReceipts(book: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      files,
      prompt,
      account,
    }: {
      files: { blob: Blob; name: string }[];
      prompt: string | null;
      account: string | null;
    }) => receipts.send(book, files, prompt, account),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

/** A failed batch of receipts (its notification): tried again from where it stopped, or
 * discarded. Either way it leaves the bell. */
export function useFailedBatch(book: string) {
  const client = useQueryClient();
  const done = () => client.invalidateQueries({ queryKey: keys.book(book) });
  return {
    retry: useMutation({
      mutationFn: (batch: string) => receipts.retry(book, batch),
      onSuccess: done,
    }),
    discard: useMutation({
      mutationFn: (batch: string) => receipts.discard(book, batch),
      onSuccess: done,
    }),
  };
}

export function useAttachments(book: string, transaction: string, enabled = true) {
  return useQuery({
    queryKey: [...keys.transaction(book, transaction), "attachments"],
    queryFn: () => api.attachments(book, transaction),
    enabled: enabled && !!transaction,
  });
}

export function useAttach(book: string, transaction: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ file, filename }: { file: Blob; filename: string }) =>
      appAttachments.add(book, transaction, file, filename),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.transaction(book, transaction) });
      // A review card says when it has none (an HSA one's receipt).
      void client.invalidateQueries({ queryKey: keys.queue(book) });
    },
  });
}

/** Read a receipt the transaction holds into it (M16): it's back in review, its splits the
 * receipt's. */
export function useReadReceipt(book: string, transaction: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      attachment,
      onStep,
    }: {
      attachment: string;
      onStep?: (step: ReceiptStep) => void;
    }) => receipts.readInto(book, transaction, attachment, onStep),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useDetach(book: string, transaction: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (attachment: string) => api.detach(book, attachment),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.transaction(book, transaction) }),
  });
}

// Reconciliation (M14)

const reconcileKey = (book: string, account: string) =>
  ["book", book, "reconcile", account] as const;

/** The Reconcile screen's view: the list runs to 14 days past `through`. */
export function useReconcileView(book: string, account: string, through?: string) {
  return useQuery({
    queryKey: [...reconcileKey(book, account), through ?? null],
    queryFn: () => reconciling.view(book, account, through),
    placeholderData: (previous) => previous, // keep the list while the date changes
  });
}

/** The account's reconciliations, newest first: what it's reconciled through, and any broken. */
export function useReconciliations(book: string, account: string, enabled = true) {
  return useQuery({
    queryKey: ["book", book, "reconciliations", account],
    queryFn: () => api.reconciliations(book, account),
    enabled,
  });
}

export function useSaveReconcileDraft(book: string, account: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (draft: Parameters<typeof reconciling.saveDraft>[2]) =>
      reconciling.saveDraft(book, account, draft),
    onSettled: () => client.invalidateQueries({ queryKey: reconcileKey(book, account) }),
  });
}

export function useDiscardReconcileDraft(book: string, account: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => reconciling.discardDraft(book, account),
    onSuccess: () => client.invalidateQueries({ queryKey: reconcileKey(book, account) }),
  });
}

/** Finishing, or undoing the latest: either changes ledgers, balances and review. */
export function useFinishReconcile(book: string, account: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (statement: Parameters<typeof reconciling.finish>[2]) =>
      reconciling.finish(book, account, statement),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export function useUndoReconciliation(book: string, account: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (statementDate: string) => api.undoReconciliation(book, account, statementDate),
    onSuccess: () => client.invalidateQueries({ queryKey: keys.book(book) }),
  });
}

export const useRenameAccount = (book: string, account: string) =>
  useChartChange(book, ({ to, updated_at }: { to: string; updated_at?: string }) =>
    accountChanges.rename(book, account, to, updated_at)
  );
export const useArchiveAccount = (book: string, account: string) =>
  useChartChange(book, (a: { date?: string; transfer_to?: string; updated_at?: string }) =>
    accountChanges.archive(book, account, a)
  );
export const useUnarchiveAccount = (book: string, account: string) =>
  useChartChange(book, () => accountChanges.unarchive(book, account));
export const useRemoveAccount = (book: string, account: string) =>
  useChartChange(book, (substitute: string | undefined) =>
    accountChanges.remove(book, account, substitute)
  );

/** What deleting an account with its transactions would do (asked only when it's chosen). */
export const usePurgePreview = (book: string, account: string, enabled: boolean) =>
  useQuery({
    queryKey: [...keys.book(book), "purge", account],
    queryFn: () => accountChanges.purgePreview(book, account),
    enabled,
  });

export const usePurgeAccount = (book: string, account: string) =>
  useChartChange(book, (updatedAt: string | undefined) =>
    accountChanges.purge(book, account, updatedAt)
  );
