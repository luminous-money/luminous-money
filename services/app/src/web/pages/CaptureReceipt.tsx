/**
 * Capture receipt (M16; a batch with a prompt, 2026-12-18): the live camera on top, each shot
 * (or file uploaded) added to a numbered strip below it, in order; a tap on one shows it full
 * size, to look at it, close it (× top left) or remove it (the trash, top right). Below the
 * strip, one optional prompt for the whole batch ("the 2nd is split with Jess's card: leave out
 * the wine"), which the categorizer follows, and Send. Sending goes back to
 * where you came from at once, saying the receipts are being read and will be in review; the
 * batch is kept in the server's queue until it's made, and one that fails says so in
 * Notifications, to try again.
 *
 * Shared to the installed app (`?shared=1`, lib/shared.ts), it opens with the files shared, and
 * the book to put them in can be changed here: it's the one you'd start in.
 */
import { FileText, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";

import { CameraView, prepared, useHasCamera } from "../components/Camera.js";
import { useBack, useParam } from "../lib/navigation.js";
import { explain, useAiSettings, useBooks, useSendReceipts } from "../lib/queries.js";
import { forgetShared, sharedFiles } from "../lib/shared.js";

/** As many as a batch takes (the server's `BATCH_FILES`). */
const MOST = 10;

type Shot = { blob: Blob; name: string; url: string };

const isPdf = (s: Shot) => s.blob.type === "application/pdf";

export function CaptureReceipt({ book }: { book: string }) {
  const [, navigate] = useLocation();
  const back = useBack(`/books/${book}`);
  const preset = useParam("account");
  const shared = useParam("shared") === "1";
  const books = useBooks();
  const writable = (books.data ?? []).filter((b) => b.role !== "read");
  const settings = useAiSettings(book);
  const send = useSendReceipts(book);
  const hasCamera = useHasCamera();
  const input = useRef<HTMLInputElement>(null);

  const [shots, setShots] = useState<Shot[]>([]);
  const [viewing, setViewing] = useState<number | null>(null);
  const [prompt, setPrompt] = useState("");
  // Shared, and nothing kept: the service worker wasn't there to take them, or they're used.
  const [lost, setLost] = useState(false);

  const add = (more: { blob: Blob; name: string }[]) =>
    setShots((had) => [
      ...had,
      ...more.slice(0, MOST - had.length).map((m) => ({ ...m, url: URL.createObjectURL(m.blob) })),
    ]);
  const remove = (i: number) => {
    setShots((had) => {
      URL.revokeObjectURL(had[i]!.url);
      return had.filter((_, j) => j !== i);
    });
    setViewing(null);
  };
  // Each preview's URL goes with the page.
  const kept = useRef(shots);
  kept.current = shots;
  useEffect(() => () => kept.current.forEach((s) => URL.revokeObjectURL(s.url)), []);

  useEffect(() => {
    if (!shared) return;
    let live = true;
    void sharedFiles().then(async (files) => {
      if (!live) return;
      if (files.length) add(await Promise.all(files.map(prepared)));
      else setLost(true);
    });
    return () => {
      live = false;
    };
  }, [shared]);

  useEffect(() => {
    if (viewing === null) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setViewing(null);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [viewing]);

  const full = shots.length >= MOST;
  const submit = async () => {
    if (!shots.length) return;
    try {
      await send.mutateAsync({
        files: shots.map(({ blob, name }) => ({ blob, name })),
        prompt: prompt.trim() || null,
        account: preset,
      });
      if (shared) await forgetShared();
      const n = shots.length;
      toast.success(n === 1 ? "Receipt received" : `${n} receipts received`, {
        description: `${n === 1 ? "It's" : "They're"} being read, and will be in Review when ${n === 1 ? "it's" : "they're"} ready.`,
      });
      navigate(back);
    } catch {
      // shown from the mutation's error
    }
  };

  const shown = viewing === null ? null : shots[viewing];
  return (
    <main className="capture">
      <div className="capture-view">
        {hasCamera ? (
          full ? (
            <p className="capture-file small">
              That&apos;s {MOST}, as many as one send takes: send these, then the rest.
            </p>
          ) : (
            <CameraView
              onShot={(blob) => add([{ blob, name: `receipt-${Date.now()}.jpg` }])}
              label={shots.length ? "Take another" : "Take photo"}
            />
          )
        ) : (
          <p className="capture-file small">
            {hasCamera === null
              ? "Looking for a camera…"
              : "No camera here: upload the receipts instead."}
          </p>
        )}
      </div>

      <section className="capture-form" aria-label="Receipts">
        {shots.length > 0 && (
          <ol className="receipt-thumbs" aria-label="Receipts to send">
            {shots.map((s, i) => (
              <li key={s.url}>
                <button
                  type="button"
                  aria-label={`Receipt ${i + 1}: show it`}
                  onClick={() => setViewing(i)}
                >
                  {isPdf(s) ? (
                    <span className="receipt-thumb-file">
                      <FileText aria-hidden="true" />
                    </span>
                  ) : (
                    <img src={s.url} alt="" />
                  )}
                  <span className="receipt-thumb-number" aria-hidden="true">
                    {i + 1}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
        <form
          className="editor"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="row-between">
            <Link href={back} className="small">
              ‹ Back
            </Link>
            <button
              type="button"
              className="plain"
              disabled={full}
              onClick={() => input.current?.click()}
            >
              Upload
            </button>
            <input
              ref={input}
              type="file"
              hidden
              multiple
              accept="image/*,.heic,.heif,application/pdf"
              aria-label="Upload receipts"
              onChange={async (e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                if (files.length) add(await Promise.all(files.map(prepared)));
              }}
            />
          </div>
          {lost && (
            <p className="small muted" role="status">
              The shared files didn&apos;t arrive: share them again, or upload them.
            </p>
          )}
          {shared && writable.length > 1 && (
            <label>
              Book
              <select
                aria-label="Book"
                value={book}
                onChange={(e) =>
                  navigate(`/books/${encodeURIComponent(e.target.value)}/receipt?shared=1`, {
                    replace: true,
                  })
                }
              >
                {writable.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Anything to know about them?
            <textarea
              aria-label="Prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                shots.length > 1
                  ? "Optional. Like: the 2nd is split with Jess's card; leave out the wine."
                  : "Optional. Like: split with Jess's card; leave out the wine."
              }
            />
          </label>
          {settings.data && !settings.data.ready && (
            <p className="small muted">
              The book&apos;s AI isn&apos;t set up, so each file is made as it is, for you to fill
              in. <Link href={`/books/${book}/ai`}>Set it up</Link>
            </p>
          )}
          {send.error && (
            <p className="error" role="alert">
              {explain(send.error)}
            </p>
          )}
          <div className="actions">
            <button type="submit" className="primary" disabled={!shots.length || send.isPending}>
              {send.isPending
                ? "Sending…"
                : shots.length > 1
                  ? `Send ${shots.length} receipts`
                  : "Send receipt"}
            </button>
          </div>
        </form>
      </section>

      {shown && (
        <div
          className="receipt-full"
          role="dialog"
          aria-modal="true"
          aria-label={`Receipt ${viewing! + 1} of ${shots.length}`}
        >
          <button
            type="button"
            className="icon receipt-full-close"
            aria-label="Close"
            onClick={() => setViewing(null)}
          >
            <X aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon receipt-full-remove"
            aria-label={`Remove receipt ${viewing! + 1}`}
            onClick={() => remove(viewing!)}
          >
            <Trash2 aria-hidden="true" />
          </button>
          {isPdf(shown) ? (
            <p className="capture-file">
              <FileText aria-hidden="true" /> {shown.name}
            </p>
          ) : (
            <img src={shown.url} alt={`Receipt ${viewing! + 1}`} />
          )}
        </div>
      )}
    </main>
  );
}
