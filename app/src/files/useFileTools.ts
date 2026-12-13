import { DragEvent, useEffect, useRef, useState } from "react";
import {
  desktop,
  FileMode,
  Job,
  SelectedFile,
  size,
  Toast,
  useWorkspace,
} from "../workspace";

export const units = (count: number) => (count === 1 ? "file" : "files");
// FileTools remounts per mode, so remember the last one to slide the mode switch from it.
let lastMode: FileMode | null = null;

export function useFileTools({ mode }: { mode: FileMode }) {
  const {
      request,
      notify,
      job,
      results,
      queues,
      setQueue,
      settings,
      updateSettings,
      openSecurity,
      keyState,
      keyChecking,
      keyError,
      refreshKey,
      go,
    } = useWorkspace(),
    [passes, setPasses] = useState<3 | 7>(() =>
      sessionStorage.getItem("auracrypt_shred_passes") === "7" ? 7 : 3,
    ),
    [pin, setPin] = useState(""),
    [dragging, setDragging] = useState(false),
    [confirming, setConfirming] = useState(false),
    [confirmation, setConfirmation] = useState(""),
    [error, setError] = useState(""),
    [showKeyProgress, setShowKeyProgress] = useState(false),
    [hiddenResult, setHiddenResult] = useState<Job | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [slideMode] = useState(() => lastMode !== null && lastMode !== mode && lastMode !== "shredding");
  useEffect(() => { lastMode = mode; }, [mode]);
  const pendingRun = useRef(false);
  const resultsRef = useRef<HTMLElement>(null);
  const toastContext = useRef({ mode, passes, notify, go, request });
  toastContext.current = { mode, passes, notify, go, request };

  useEffect(() => {
    if (mode === "encrypt" || mode === "decrypt")
      void refreshKey().catch(() => {});
  }, [refreshKey, mode]);
  useEffect(() => {
    setShowKeyProgress(false);
    if (!keyChecking || keyState || mode === "shredding") return;
    const timer = setTimeout(() => setShowKeyProgress(true), 400);
    return () => clearTimeout(timer);
  }, [keyChecking, keyState, mode]);
  const files = queues[mode],
    result = results[mode],
    total = files.reduce((sum, file) => sum + file.size, 0),
    working = job.running || submitting,
    isShred = mode === "shredding";

  useEffect(() => {
    setHiddenResult(null);
  }, [result]);

  useEffect(() => {
    if (!result || !pendingRun.current) return;
    pendingRun.current = false;
    const ctx = toastContext.current;
    const done = result.results.filter((item) => item.success).length;
    const failed = result.total - done;
    const warning = result.results.find((item) => item.warning)?.warning;
    const shred = ctx.mode === "shredding";
    const verb =
      ctx.mode === "encrypt"
        ? "encrypted"
        : ctx.mode === "decrypt"
          ? "decrypted"
          : "shredded";
    const title = failed
      ? `${done} of ${result.total} files ${verb}`
      : `${done} ${units(done)} ${verb}`;
    let body: string;
    if (warning) body = warning;
    else if (shred)
      body = failed
        ? `${failed} ${units(failed)} couldn’t be removed. Review ${failed === 1 ? "it" : "them"} below.`
        : `Overwritten ${ctx.passes} times, then deleted. They can’t be recovered.`;
    else if (ctx.mode === "decrypt") {
      if (!failed) body = "Restored beside the encrypted copies.";
      else if (failed === 1) body = "1 file isn’t an encrypted file. Review it below.";
      else body = `${failed} files aren’t encrypted files. Review them below.`;
    }
    else
      body = failed
        ? `${failed} ${units(failed)} couldn’t be encrypted. Review ${failed === 1 ? "it" : "them"} below.`
        : "Encrypted copies are saved beside the originals.";
    const showInFolder = (target: string) => {
      void ctx.request("reveal-path", target).catch((e) =>
        ctx.notify((e as Error).message),
      );
    };
    const output = result.results.find(
      (item) => item.success && item.output,
    )?.output;
    let action;
    if (shred) action = { label: "View in Activity", onClick: () => ctx.go("activity") };
    else if (ctx.mode === "decrypt" || failed)
      action = { label: "Review", onClick: () => resultsRef.current?.scrollIntoView() };
    else action = { label: "Show in folder", onClick: () => output && showInFolder(output) };
    let severity: Toast["severity"] = "success";
    if (done === 0) severity = "error";
    else if (failed || warning) severity = "warning";
    ctx.notify("", severity, { title, body, action });
  }, [result]);

  const add = (items: SelectedFile[]) => {
    setQueue(mode, (current) => [
      ...new Map(
        [...current, ...items].map((file) => [file.path, file]),
      ).values(),
    ]);
    setError("");
  };
  const pick = async () => {
    try {
      add(await request<SelectedFile[]>("files-pick", { mode }));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const drop = async (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (working) return;
    try {
      add(
        await request<SelectedFile[]>(
          "files-add",
          desktop?.takeDroppedPaths() || [],
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const run = async () => {
    if (!files.length || working) return;
    setSubmitting(true);
    pendingRun.current = true;
    try {
      setError("");
      await request("files-run", {
        action: mode,
        paths: files.map((file) => file.path),
        selectionTokens: files.map((file) => file.selectionToken),
        passes,
        pin,
        keepOriginals: settings.keepOriginals,
        confirmed: mode !== "shredding" || confirmation === "SHRED",
      });
      setPin("");
      setConfirming(false);
      setConfirmation("");
    } catch (e) {
      pendingRun.current = false;
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };
  const retry = (path: string) => {
    if (working || !files.some((file) => file.path === path)) return;
    if (mode === "shredding") setConfirming(true);
    else void run();
  };
  const reveal = async (path: string) => {
    try {
      await request("reveal-path", path);
    } catch (e) {
      notify((e as Error).message);
    }
  };
  const displayName = (name: string) =>
    settings.showExtensions ? name : name.replace(/\.[^.]+$/, "");

  const title = isShred
      ? "Remove files for good"
      : mode === "encrypt"
        ? "Encrypt files"
        : "Decrypt files",
    sub = isShred
      ? "Each file is overwritten, then deleted. It skips the Recycle Bin and can't be undone."
      : mode === "encrypt"
        ? "Each file gets an encrypted copy beside it, under a random name. Nothing is overwritten."
        : "Each file is restored beside its encrypted copy, with its original name, using your file key.",
    dropText = isShred
      ? "Add files one by one. Folders aren't shredded."
      : mode === "encrypt"
        ? "Drop files here, or add them from a folder."
        : "Drop .AuraCrypt files here, or add them from a folder.",
    resultTitle = isShred
      ? "Latest shredding"
      : mode === "encrypt"
        ? "Latest encryption"
        : "Latest decryption",
    doneCount = result
      ? result.results.filter((item) => item.success).length
      : 0;
  const modeVerb = mode === "encrypt" ? "Encrypt" : "Decrypt";
  let cta = `${modeVerb} files`;
  if (isShred) cta = "Review and shred";
  else if (files.length) cta = `${modeVerb} ${files.length} ${units(files.length)}`;
  let footer = "No files yet";
  if (showKeyProgress) footer = "Preparing file tools…";
  else if (files.length && isShred) footer = `${files.length} ${units(files.length)} · ${size(total)} · ${passes} passes`;
  else if (files.length) footer = `${files.length} ${units(files.length)} · ${size(total)}`;
  return {
    confirmation, confirming, cta, displayName, doneCount, dragging, drop, dropText, error, files,
    footer, go, hiddenResult, isShred, job, keyChecking, keyError, keyState, openSecurity, passes,
    pick, pin, refreshKey, result, resultTitle, resultsRef, retry, reveal, run, setConfirmation,
    setConfirming, setDragging, setHiddenResult, setPasses, setPin, setQueue, settings, slideMode,
    sub, submitting, title, total, updateSettings, working,
  };
}
