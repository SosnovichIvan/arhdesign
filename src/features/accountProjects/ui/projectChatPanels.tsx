"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

import { chatImageURL } from "@/features/chatImages";
import { Button, Dialog, Textarea } from "@/shared/ui";

import { loadProjectContextChat, sendProjectContextChatMessage } from "../api/projects";
import type { ProjectChatMessage, ProjectChatPage } from "../model/types";
import { mergeProjectChatMessages, ProjectChatMessageItem } from "./projectChatMessages";

type ChatLocation = { chatId: string; projectId: string; onClose: () => void };

function useChatPanel(projectId: string, chatId: string, photoId?: string) {
  const [page, setPage] = useState<ProjectChatPage | null>(null);
  const [error, setError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [revision, setRevision] = useState(0);
  const read = useCallback((before?: string, signal?: AbortSignal) =>
    loadProjectContextChat(projectId, chatId, before, signal, photoId ? { photoThread: photoId } : { pinned: true }),
  [projectId, chatId, photoId]);

  useEffect(() => {
    const controller = new AbortController();
    void read(undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить сообщения");
    });
    return () => controller.abort();
  }, [read, revision]);

  useEffect(() => {
    if (!photoId) return;
    let active: AbortController | undefined;
    const refresh = () => {
      active?.abort();
      const request = new AbortController();
      active = request;
      void read(undefined, request.signal).then(result => {
        if (request.signal.aborted) return;
        setPage(current => current ? { ...current, threadPhoto: result.threadPhoto, messages: mergeProjectChatMessages(current.messages, result.messages) } : result);
      }).catch(() => undefined);
    };
    const interval = window.setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    return () => { active?.abort(); window.clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, [photoId, read]);

  async function loadMore() {
    if (!page?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const earlier = await read(page.nextCursor);
      setPage(current => current ? { ...current, messages: [...earlier.messages, ...current.messages], nextCursor: earlier.nextCursor } : earlier);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось загрузить ещё сообщения");
    } finally { setLoadingMore(false); }
  }
  return { page, setPage, error, loadingMore, loadMore, retry: () => { setError(""); setRevision(value => value + 1); } };
}

export function ProjectChatThread({ projectId, chatId, photoId, onClose, onReply }: Readonly<ChatLocation & { photoId: string; onReply: (imageId: string) => void }>) {
  const panel = useChatPanel(projectId, chatId, photoId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const key = useRef<string | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim() || sending || !panel.page?.canSend) return;
    setSending(true);
    setSendError("");
    key.current ??= crypto.randomUUID();
    try {
      const reply = await sendProjectContextChatMessage(projectId, chatId, draft.trim(), key.current, { replyToImageId: photoId });
      panel.setPage(page => page ? { ...page, messages: mergeProjectChatMessages(page.messages, [reply]) } : page);
      setDraft("");
      key.current = null;
      onReply(photoId);
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : "Не удалось отправить ответ");
    } finally { setSending(false); }
  }

  const photo = panel.page?.threadPhoto;
  return <Dialog closeLabel="Закрыть обсуждение" isOpen label="Обсуждение фото" onClose={onClose}>
    <h2 className="font-display text-4xl">Обсуждение фото</h2>
    <PanelStatus error={panel.error} loading={!panel.page} onRetry={panel.retry} />
    {panel.page && photo ? <>
      <div className="mt-4 border-b border-border pb-4">
        {photo.deleted ? <p className="text-sm text-secondary">Фото удалено</p> :
          <div className="relative aspect-[16/10] max-w-80 overflow-hidden bg-page">
            <Image alt={photo.name} className="object-contain" fill sizes="320px" src={chatImageURL({ projectId, chatId }, photo.id)} unoptimized />
          </div>}
        {photo.caption ? <p className="mt-2 wrap-anywhere text-sm">{photo.caption}</p> : null}
      </div>
      {panel.page.nextCursor ? <Button className="mt-3" disabled={panel.loadingMore} onClick={() => void panel.loadMore()} type="button" variant="secondary">Предыдущие ответы</Button> : null}
      {panel.page.messages.length === 0 ? <p className="mt-4 text-sm text-secondary">Ответов пока нет.</p> :
        <div aria-label="Ответы на фото" aria-live="polite" role="log"><ol className="mt-4 grid gap-3">
          {panel.page.messages.map(message => <ProjectChatMessageItem currentUserId={panel.page!.currentUserId} key={message.id} message={message} />)}
        </ol></div>}
      {panel.page.canSend ? <form className="mt-5 grid gap-2" onSubmit={send}>
        <Textarea aria-label="Ответ на фото" disabled={sending} maxLength={5000} onChange={(event) => { setDraft(event.target.value); key.current = null; }} placeholder="Ответить на фото…" rows={2} value={draft} />
        {sendError ? <p className="text-sm text-danger" role="alert">{sendError}</p> : null}
        <Button className="justify-self-start" disabled={sending || !draft.trim()} type="submit">Ответить</Button>
      </form> : null}
    </> : null}
  </Dialog>;
}

export function ProjectChatPins({ projectId, chatId, onClose, onDiscuss, onJump }: Readonly<ChatLocation & {
  onDiscuss: (imageId: string) => void;
  onJump: (message: ProjectChatMessage) => void;
}>) {
  const panel = useChatPanel(projectId, chatId);
  return <Dialog closeLabel="Закрыть закрепы" isOpen label="Закреплённые сообщения" onClose={onClose}>
    <h2 className="font-display text-4xl">Закрепы</h2>
    <PanelStatus error={panel.error} loading={!panel.page} onRetry={panel.retry} />
    {panel.page?.messages.length === 0 ? <p className="mt-4 text-sm text-secondary">В этой теме пока нет закрепов.</p> : null}
    {panel.page?.messages.length ? <ul className="mt-4 grid gap-3">
      {[...panel.page.messages].reverse().map(message => <li className="border-b border-border pb-3" key={message.id}>
        <ol><ProjectChatMessageItem currentUserId={panel.page!.currentUserId} message={message} onDiscuss={(id) => { onClose(); onDiscuss(id); }} /></ol>
        <Button onClick={() => { onClose(); onJump(message); }} type="button" variant="text">К сообщению</Button>
      </li>)}
    </ul> : null}
    {panel.page?.nextCursor ? <Button className="mt-3" disabled={panel.loadingMore} onClick={() => void panel.loadMore()} type="button" variant="secondary">Показать ещё</Button> : null}
  </Dialog>;
}

function PanelStatus({ error, loading, onRetry }: Readonly<{ error: string; loading: boolean; onRetry: () => void }>) {
  if (error) return <div className="mt-4"><p className="text-sm text-danger" role="alert">{error}</p><Button onClick={onRetry} type="button" variant="text">Повторить</Button></div>;
  return loading ? <p className="mt-4 text-sm text-secondary" role="status">Загружаем сообщения…</p> : null;
}
