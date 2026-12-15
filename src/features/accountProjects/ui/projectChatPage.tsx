"use client";

import Link from "next/link";
import { ChatImages, deleteChatImage, isChatImageFile } from "@/features/chatImages";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";

import { Autocomplete, Button, Dialog, IconButton, Input, Textarea, type AutocompleteOption } from "@/shared/ui";

import { addProjectChatMember, createProjectChat, deleteProjectChat, loadProject, loadProjectChatMembers, loadProjectChats, loadProjectContextChat, loadProjectMembers, markProjectChatRead, ProjectApiError, removeProjectChatMember, sendProjectContextChatMessage, setProjectChatMessagePin, updateProjectChat } from "../api/projects";
import type { ProjectChatMemberList, ProjectChatMessage, ProjectChatPage as ChatPageData, ProjectChatSummary, ProjectMember, ProjectView } from "../model/types";
import { ProjectChatSwitcher } from "./projectChatDirectory";
import { mergeProjectChatMessages, ProjectChatMessageItem } from "./projectChatMessages";
import { ProjectChatPins, ProjectChatThread } from "./projectChatPanels";
import { ProjectDocumentDiscussionPreview } from "./projectDocumentDiscussionPreview";

export function ProjectChatPage({ chatId, photoId, projectId }: Readonly<{ chatId?: string; photoId?: string; projectId: string }>) {
  const [project, setProject] = useState<ProjectView | null>(null);
  const [chats, setChats] = useState<ProjectChatSummary[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [selectedId, setSelectedId] = useState(chatId ?? "");
  const [chat, setChat] = useState<ChatPageData | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [mediaRevision, setMediaRevision] = useState(0);
  const [thread, setThread] = useState<string | null>(photoId ?? null);
  const [showPins, setShowPins] = useState(false);
  const [removingPhoto, setRemovingPhoto] = useState<{ id: string; name: string } | null>(null);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
	const [settingsChatId, setSettingsChatId] = useState("");
	const [deletingChatId, setDeletingChatId] = useState("");
  const [arrivalNotice, setArrivalNotice] = useState("");
  const [unavailableChat, setUnavailableChat] = useState(false);
  const [mobileDetail, setMobileDetail] = useState(Boolean(chatId));
  const bottomRef = useRef<HTMLDivElement>(null);
  const uploadRef = useRef<HTMLInputElement>(null);
  const messageKeyRef = useRef<string | null>(null);
  const activeChatRef = useRef(chatId ?? "");
  const selectionVersion = useRef(0);
  const workspaceKeyRef = useRef("");
  const workspaceRequestRef = useRef(0);

  const selected = useMemo(() => chats.find((item) => item.id === selectedId) ?? null, [chats, selectedId]);
	const settingsChat = useMemo(() => chats.find((item) => item.id === settingsChatId) ?? null, [chats, settingsChatId]);
  const loadConversation = useCallback(async (id: string, before?: string, signal?: AbortSignal) => {
    const page = await loadProjectContextChat(projectId, id, before, signal);
    if (!before && page.messages.length > 0) {
      await markProjectChatRead(projectId, id, page.messages.at(-1)!.id).catch(() => undefined);
    }
    return page;
  }, [projectId]);

  const loadWorkspace = useCallback(async () => {
    const requestID = workspaceRequestRef.current + 1;
    workspaceRequestRef.current = requestID;
    setState("loading"); setError("");
    try {
      const [projectValue, list] = await Promise.all([loadProject(projectId), loadProjectChats(projectId)]);
      const visibleChat = !chatId || list.items.some((item) => item.id === chatId);
      let nextID = visibleChat ? chatId ?? list.items[0]?.id ?? "" : "";
      let page: ChatPageData | null = null;
      let missing = !visibleChat;
      if (nextID) {
        try {
          page = await loadConversation(nextID);
        } catch (reason) {
          if (!(reason instanceof ProjectApiError) || reason.status !== 404) throw reason;
          missing = true;
          nextID = "";
        }
      }
      if (workspaceRequestRef.current !== requestID) return;
      setUnavailableChat(missing);
      if (missing) setMobileDetail(false);
      activeChatRef.current = nextID;
      setProject(projectValue); setChats(list.items); setCanCreate(list.canCreate); setSelectedId(nextID); setChat(page); setState("ready");
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ block: "end" }));
    } catch (reason) {
      if (workspaceRequestRef.current !== requestID) return;
      setError(reason instanceof ProjectApiError && reason.status === 404 ? "Проект или чат не найден" : reason instanceof Error ? reason.message : "Не удалось загрузить чаты проекта"); setState("error");
    }
  }, [chatId, loadConversation, projectId]);

  useEffect(() => {
    const workspaceKey = `${projectId}:${chatId ?? ""}`;
    if (workspaceKeyRef.current === workspaceKey) return;
    workspaceKeyRef.current = workspaceKey;
    void loadWorkspace();
  }, [chatId, loadWorkspace, projectId]);

  useEffect(() => {
    if (state !== "ready") return;
    let cancelled = false;
    const refresh = async () => {
      if (activeChatRef.current !== selectedId) return;
      const selection = selectionVersion.current;
      try {
        const list = await loadProjectChats(projectId);
        if (cancelled || selection !== selectionVersion.current) return;
        setCanCreate(list.canCreate);
        setChats(list.items.map((item) => item.id === selectedId ? { ...item, unreadCount: 0 } : item));
        if (!selectedId) return;
        if (!list.items.some((item) => item.id === selectedId)) {
          activeChatRef.current = "";
          setChat(null);
          setSelectedId("");
          setThread(null);
          setShowPins(false);
          setMobileDetail(false);
          return;
        }
        const page = await loadConversation(selectedId);
        if (cancelled || selection !== selectionVersion.current) return;
        setChat((current) => {
          const known = new Set(current?.messages.map((message) => message.id) ?? []);
          const incoming = page.messages.filter((message) => !known.has(message.id) && message.author.userId !== page.currentUserId);
          if (incoming.length > 0) setArrivalNotice(incoming.length === 1 ? "В чат пришло новое сообщение" : `В чат пришло новых сообщений: ${incoming.length}`);
          return current ? {
            ...page,
            messages: mergeProjectChatMessages(current.messages, page.messages),
            hasMore: current.hasMore,
            nextCursor: current.nextCursor,
          } : page;
        });
      } catch (reason) {
        if (!cancelled && selection === selectionVersion.current && reason instanceof ProjectApiError && reason.status === 404) {
          activeChatRef.current = "";
          setChat(null); setSelectedId(""); setMobileDetail(false);
          setThread(null); setShowPins(false); setUnavailableChat(true);
        }
      }
    };
    const interval = window.setInterval(() => void refresh(), 10000);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { cancelled = true; window.clearInterval(interval); window.removeEventListener("focus", onFocus); };
  }, [loadConversation, projectId, selectedId, state]);

  async function selectChat(id: string) {
    const selection = ++selectionVersion.current;
    activeChatRef.current = id;
    setSelectedId(id); setChat(null); setSendError(""); setMediaError(""); setMobileDetail(true);
    setThread(null); setShowPins(false); setRemovingPhoto(null); setDraft(""); setAttachment(null);
    messageKeyRef.current = null;
    try {
      const page = await loadConversation(id);
      if (selection !== selectionVersion.current) return;
      setChat(page); setUnavailableChat(false);
      setChats((items) => items.map((item) => item.id === id ? { ...item, unreadCount: 0 } : item));
      window.history.pushState(window.history.state, "", chatPath(projectId, id));
    } catch (reason) {
      if (selection === selectionVersion.current) setSendError(reason instanceof Error ? reason.message : "Не удалось открыть чат");
    }
  }

  function discuss(photo: string) {
    setShowPins(false);
    setThread(photo);
  }

  function closeDiscussion() {
    setThread(null);
    const url = new URL(window.location.href);
    if (url.searchParams.has("photo")) {
      url.searchParams.delete("photo");
      window.history.replaceState(window.history.state, "", url);
    }
  }

  function jumpToMessage(message: ProjectChatMessage) {
    setChat(current => current && current.chatId === message.chatId
      ? { ...current, messages: mergeProjectChatMessages(current.messages, [message]) } : current);
    requestAnimationFrame(() => {
      const item = document.getElementById(`project-chat-message-${message.id}`);
      item?.scrollIntoView({ block: "nearest" });
      item?.focus({ preventScroll: true });
    });
  }

  async function reloadTimeline(id: string) {
    const page = await loadConversation(id);
    if (activeChatRef.current !== id) return;
    setChat(current => current?.chatId === id ? {
      ...page, messages: mergeProjectChatMessages(current.messages, page.messages),
      nextCursor: current.nextCursor, hasMore: current.hasMore,
    } : page);
  }

  function updateMessage(id: string, update: (message: ProjectChatMessage) => ProjectChatMessage, matchPhoto = false) {
    setChat(current => current ? { ...current, messages: current.messages.map(message =>
      (matchPhoto ? message.imageId : message.id) === id ? update(message) : message,
    ) } : current);
  }

  function hidePhoto(id: string) {
    updateMessage(id, message => ({ ...message, imageDeleted: true, imageCanDelete: false }), true);
  }

  async function changeMedia(action: () => Promise<void>, fallback: string, afterSuccess: () => void) {
    if (mediaBusy || !selectedId) return;
    const id = selectedId;
    setMediaBusy(true);
    setMediaError("");
    try {
      await action();
      if (activeChatRef.current !== id) return;
      setRemovingPhoto(null);
      afterSuccess();
      await reloadTimeline(id);
    } catch (reason) {
      if (activeChatRef.current === id) setMediaError(reason instanceof Error ? reason.message : fallback);
    } finally { setMediaBusy(false); }
  }

  function togglePin(message: ProjectChatMessage) {
    const pinned = !message.pinnedAt;
    void changeMedia(
      () => setProjectChatMessagePin(projectId, message.chatId, message.id, pinned), "Не удалось изменить закреп",
      () => updateMessage(message.id, current => ({
        ...current, pinnedAt: pinned ? new Date().toISOString() : undefined, pinnedByUserId: pinned ? chat?.currentUserId : undefined,
      })),
    );
  }

  function pickPhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    messageKeyRef.current = null;
    if (!isChatImageFile(file)) {
      setAttachment(null);
      setSendError("Выберите фото JPEG, PNG или GIF размером до 10 МБ.");
      return;
    }
    setSendError("");
    setAttachment(file);
  }

	function openChatSettings(item: ProjectChatSummary) {
		setSettingsChatId(item.id);
		setSettingsOpen(true);
	}

	async function removeChatFromList(item: ProjectChatSummary) {
		if (!window.confirm(`Удалить чат «${item.name}»? История будет скрыта для всех участников.`)) return;
		setDeletingChatId(item.id);
		setError("");
		try {
			await deleteProjectChat(projectId, item.id, item.version);
			const remaining = chats.filter((chatItem) => chatItem.id !== item.id);
			setChats(remaining);
			if (settingsChatId === item.id) { setSettingsOpen(false); setSettingsChatId(""); }
			if (selectedId === item.id) {
				const next = remaining[0];
				if (next) await selectChat(next.id);
				else {
					activeChatRef.current = "";
					setSelectedId(""); setChat(null); setMobileDetail(false);
					window.history.pushState(window.history.state, "", `/account/projects/${encodeURIComponent(projectId)}/chat`);
				}
			}
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Не удалось удалить чат");
		} finally {
			setDeletingChatId("");
		}
	}

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = draft.trim();
    const id = selectedId;
    if ((!body && !attachment) || sending || !chat?.canSend || !id) return;
    setSending(true); setSendError("");
    messageKeyRef.current ??= crypto.randomUUID();
    try {
      const message = attachment
        ? await sendProjectContextChatMessage(projectId, id, body, messageKeyRef.current, { photo: attachment })
        : await sendProjectContextChatMessage(projectId, id, body, messageKeyRef.current);
      if (activeChatRef.current !== id) return;
      setChat(current => current?.chatId === id ? { ...current, messages: mergeProjectChatMessages(current.messages, [message]) } : current);
      setDraft(""); setAttachment(null); messageKeyRef.current = null;
      if (attachment) setMediaRevision(value => value + 1);
      requestAnimationFrame(() => bottomRef.current?.scrollIntoView({ block: "end" }));
    } catch (reason) {
      if (activeChatRef.current === id) setSendError(reason instanceof Error ? reason.message : "Не удалось отправить сообщение");
    } finally { setSending(false); }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }
  async function loadOlder() {
    if (!chat?.nextCursor || !selectedId) return;
    try {
      const older = await loadConversation(selectedId, chat.nextCursor);
      setChat(current => current?.chatId === older.chatId ? { ...current, messages: mergeProjectChatMessages(older.messages, current.messages), hasMore: older.hasMore, nextCursor: older.nextCursor } : current);
    } catch (reason) { setMediaError(reason instanceof Error ? reason.message : "Не удалось загрузить историю"); }
  }

  if (state === "loading") return <div aria-label="Загрузка чатов проекта" className="h-[640px] animate-pulse border border-border bg-surface" role="status" />;
  if (state === "error" || !project) return <div className="border border-danger/40 bg-surface p-8" role="alert"><h1 className="font-display text-4xl">Чаты не открылись</h1><p className="mt-3 text-secondary">{error}</p><Button className="mt-6" onClick={() => void loadWorkspace()}>Повторить</Button></div>;

  return <section aria-label="Чаты проекта" data-cy="project-chat-page">
    <nav aria-label="Хлебные крошки" className="flex flex-wrap items-center gap-2 text-xs text-secondary"><Link className="hover:text-primary" href="/account/chats/projects">Чаты проектов</Link><span>/</span><Link className="truncate hover:text-primary" href={`/account/projects/${encodeURIComponent(projectId)}`}>{project.name}</Link><span>/</span><span aria-current="page">Чаты</span></nav>
    <p aria-atomic="true" className="sr-only" role="status">{arrivalNotice}</p>
		{error ? <p className="mt-5 border border-danger/40 bg-surface p-3 text-sm text-danger" role="alert">{error}</p> : null}
		{sendError && !chat ? <p className="mt-5 border border-danger/40 bg-surface p-3 text-sm text-danger" role="alert">{sendError}</p> : null}
    <div className="mt-7 grid min-h-[680px] overflow-hidden border border-border bg-surface tablet:grid-cols-[280px_minmax(0,1fr)] desktop:grid-cols-[300px_minmax(0,1fr)]">
      <aside className={`${mobileDetail ? "hidden" : "block"} border-b border-border tablet:block tablet:border-b-0 tablet:border-r`} aria-label="Список чатов">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
          <div className="min-w-0"><h1 className="text-xl font-medium">Темы</h1></div>
          {canCreate ? <Button data-cy="create-project-chat" onClick={() => setCreateOpen(true)} type="button" variant="secondary">Создать тему</Button> : null}
          <div className="w-full"><ProjectChatSwitcher name={project.name} projectId={projectId} /></div>
        </div>
        {unavailableChat ? <p className="border-b border-border px-4 py-3 text-sm text-secondary" role="status">Этот чат недоступен. Здесь показаны чаты, которые вы можете открыть.</p> : null}
		<div className="max-h-[610px] overflow-y-auto p-2">{chats.length === 0 ? <p className="p-4 text-sm text-secondary">{canCreate ? "Создайте тему проекта." : "Вам пока недоступны темы проекта."}</p> : chats.map((item) => <div className={`flex items-center border-b border-border transition-colors ${selectedId === item.id ? "bg-action/10" : "hover:bg-page"}`} data-cy={`chat-list-item-${item.id}`} key={item.id}><Link aria-current={selectedId === item.id ? "page" : undefined} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-4 text-left" href={`/account/projects/${encodeURIComponent(projectId)}/chat/${encodeURIComponent(item.id)}`} onClick={(event) => { event.preventDefault(); void selectChat(item.id); }} scroll={false}><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{item.name}</span><span className="mt-1 block truncate text-xs text-secondary">{item.contextType ? `${contextTypeLabel(item.contextType)}${item.contextTitle ? ` · ${item.contextTitle}` : ""}` : "Проект"} · {item.memberCount} участн.</span></span>{item.unreadCount > 0 ? <span aria-label={`Непрочитанных сообщений: ${item.unreadCount}`} className="inline-flex min-w-6 shrink-0 items-center justify-center rounded-full bg-action px-2 py-0.5 text-xs font-semibold text-inverse-text">{item.unreadCount > 99 ? "99+" : item.unreadCount}</span> : null}</Link>{item.canManage ? <span className="flex shrink-0 items-center gap-1 pr-2"><IconButton aria-label={`Настроить чат «${item.name}»`} className="size-7 border-icon-button-border bg-icon-button text-icon-button-text hover:bg-icon-button-hover" onClick={() => openChatSettings(item)} tooltip="Настроить чат"><SettingsIcon /></IconButton>{!item.isGeneral ? <IconButton aria-label={`Удалить чат «${item.name}»`} className="size-7 border-danger/40 bg-icon-button text-danger hover:bg-icon-button-hover" disabled={deletingChatId === item.id} onClick={() => void removeChatFromList(item)} tooltip="Удалить чат"><TrashIcon /></IconButton> : null}</span> : null}</div>)}</div>
      </aside>
	  <div className={`${mobileDetail ? "flex" : "hidden"} min-w-0 flex-col tablet:flex`} data-cy="project-chat-detail">
        {selected && chat?.chatId === selected.id ? <>
          <header className="flex min-w-0 items-start gap-3 border-b border-border p-3">
            <Link aria-label="Вернуться к списку чатов" className="inline-flex size-11 shrink-0 items-center justify-center border border-border hover:bg-page tablet:hidden" href={`/account/projects/${encodeURIComponent(projectId)}/chat`}><BackIcon /></Link>
            <div className="min-w-0">
              <h2 className="wrap-anywhere text-lg font-medium">{selected.name}</h2>
              {chat.context ? <Link className="wrap-anywhere text-sm text-secondary underline underline-offset-4" href={`/account/projects/${encodeURIComponent(projectId)}/${contextSegment[chat.context.contextType]}`}>{contextTypeLabel(chat.context.contextType)} · {chat.context.contextTitle}</Link> : null}
            </div>
            <Button className="ml-auto shrink-0" onClick={() => setShowPins(true)} type="button" variant="secondary">Закрепы</Button>
          </header>
          {chat.latestPin ? <button aria-label={`Закреплено: ${chat.latestPin.body || chat.latestPin.imageName || "Фото"}`} className="flex min-h-11 w-full items-center gap-3 border-b border-border bg-action/10 px-4 py-2 text-left text-sm" onClick={() => jumpToMessage(chat.latestPin!)} type="button"><strong className="shrink-0 text-action">Закреплено</strong><span className="min-w-0 truncate">{chat.latestPin.body || chat.latestPin.imageName || "Фото"}</span></button> : null}
          <ChatImages chatId={selected.id} key={selected.id} mediaRevision={mediaRevision} onDeleted={hidePhoto} onDiscuss={discuss} projectId={projectId} />
          <div className="min-h-[350px] flex-1 overflow-y-auto px-3 py-5 tablet:px-5" data-cy="project-chat-history">
            {chat.hasMore ? <div className="mb-5 text-center"><Button onClick={() => void loadOlder()} variant="secondary">Показать предыдущие</Button></div> : null}
            {chat.context?.contextType === "document" ? <ProjectDocumentDiscussionPreview documentId={chat.context.contextId} name={chat.context.contextTitle} projectId={projectId} /> : null}
            {chat.messages.length === 0 ? <div className="grid min-h-60 place-items-center text-center"><div><ChatIcon /><h3 className="mt-4 text-lg font-medium">Сообщений пока нет</h3></div></div> :
              <div aria-label="Переписка" aria-live="polite" role="log"><ol className="grid gap-5">{chat.messages.map((message) =>
                <ProjectChatMessageItem busy={mediaBusy} canManage={selected.canManage} currentUserId={chat.currentUserId} key={message.id} message={message} onDeletePhoto={(photo) => { setMediaError(""); setRemovingPhoto(photo); }} onDiscuss={discuss} onPin={togglePin} />)}</ol></div>}
            <div ref={bottomRef} />
          </div>
          {mediaError && !removingPhoto ? <p className="px-4 pb-2 text-sm text-danger" role="alert">{mediaError}</p> : null}
          {chat.canSend ? <form className="border-t border-border p-3 tablet:p-4" onSubmit={submit}>
            {attachment ? <div className="mb-2 flex items-center justify-between gap-2 text-sm"><span className="wrap-anywhere">{attachment.name}</span><Button disabled={sending} onClick={() => { setAttachment(null); messageKeyRef.current = null; }} type="button" variant="text">Убрать фото</Button></div> : null}
            <div className="flex items-end gap-1 border border-border bg-page px-2 py-2 focus-within:border-field-focus tablet:gap-3">
              <input accept="image/jpeg,image/png,image/gif" aria-label="Выбрать файл фото" className="hidden" onChange={pickPhoto} ref={uploadRef} type="file" />
              <IconButton aria-label="Прикрепить фото" className="size-11 shrink-0" disabled={sending} onClick={() => uploadRef.current?.click()} tooltip="Прикрепить фото"><PlusIcon /></IconButton>
              <Textarea aria-label="Сообщение" className="min-h-12 min-w-0 flex-1 resize-none border-0 px-1 py-2" data-cy="project-chat-message" disabled={sending} maxLength={5000} onChange={(event) => { setDraft(event.target.value); messageKeyRef.current = null; }} onKeyDown={handleKeyDown} placeholder={attachment ? "Добавьте подпись…" : "Напишите сообщение…"} rows={2} value={draft} />
              <IconButton aria-label="Отправить сообщение" className="size-11 shrink-0 border-icon-button-border bg-icon-button text-icon-button-text" data-cy="send-project-chat" disabled={(!draft.trim() && !attachment) || sending} tooltip="Отправить" type="submit"><SendIcon /></IconButton>
            </div>
            {sendError ? <p className="mt-3 text-sm text-danger" role="alert">{sendError}</p> : null}
          </form> : null}
          {thread ? <ProjectChatThread chatId={selected.id} key={thread} onClose={closeDiscussion} onReply={() => void reloadTimeline(selected.id).catch(() => undefined)} photoId={thread} projectId={projectId} /> : null}
          {showPins ? <ProjectChatPins chatId={selected.id} onClose={() => setShowPins(false)} onDiscuss={discuss} onJump={jumpToMessage} projectId={projectId} /> : null}
          {removingPhoto ? <Dialog isOpen label="Удалить фото" onClose={() => { if (!mediaBusy) setRemovingPhoto(null); }}>
            <h2 className="font-display text-4xl">Удалить фото?</h2>
            <p className="mt-3 text-sm text-secondary">Ответы в обсуждении сохранятся.</p>
            {mediaError ? <p className="mt-3 text-sm text-danger" role="alert">{mediaError}</p> : null}
            <div className="mt-5 flex flex-wrap gap-3">
              <Button data-dialog-initial-focus disabled={mediaBusy} onClick={() => setRemovingPhoto(null)} type="button" variant="secondary">Отмена</Button>
              <Button disabled={mediaBusy} onClick={() => void changeMedia(
                () => deleteChatImage({ projectId, chatId: selected.id }, removingPhoto.id),
                "Не удалось удалить фото",
                () => { hidePhoto(removingPhoto.id); setMediaRevision(value => value + 1); },
              )} type="button">Удалить</Button>
            </div>
          </Dialog> : null}
        </> : <div className="grid flex-1 place-items-center p-8 text-center"><div><ChatIcon /><h2 className="mt-4 text-xl font-medium">Выберите тему</h2><p className="mt-2 text-sm text-secondary">Обсуждения задач, материалов и расходов собраны здесь.</p></div></div>}
      </div>
    </div>
    <CreateChatDialog isOpen={createOpen && canCreate} onClose={() => setCreateOpen(false)} onCreated={(created) => { setChats((items) => [...items, created]); setCreateOpen(false); void selectChat(created.id); }} projectId={projectId} />
	{settingsChat ? <ChatSettingsDialog chat={settingsChat} isOpen={settingsOpen} onChanged={(changed) => setChats((items) => items.map((item) => item.id === changed.id ? changed : item))} onClose={() => { setSettingsOpen(false); setSettingsChatId(""); }} projectId={projectId} /> : null}
  </section>;
}

function CreateChatDialog({ isOpen, onClose, onCreated, projectId }: Readonly<{ isOpen: boolean; onClose: () => void; onCreated: (chat: ProjectChatSummary) => void; projectId: string }>) {
	const [name, setName] = useState("");
	const [members, setMembers] = useState<ProjectMember[]>([]);
	const [selected, setSelected] = useState<ProjectMember[]>([]);
	const [query, setQuery] = useState("");
	const [error, setError] = useState("");
	const [loadingMembers, setLoadingMembers] = useState(false);
	const [pending, setPending] = useState(false);

	useEffect(() => {
		if (!isOpen) return;
		let cancelled = false;
		queueMicrotask(() => {
			if (cancelled) return;
			setLoadingMembers(true); setError(""); setQuery("");
			void loadProjectMembers(projectId)
				.then((value) => { if (!cancelled) setMembers(value.items); })
				.catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Не удалось загрузить участников проекта"); })
				.finally(() => { if (!cancelled) setLoadingMembers(false); });
		});
		return () => { cancelled = true; };
	}, [isOpen, projectId]);

	const options: (AutocompleteOption & { member: ProjectMember })[] = members
		.filter((member) => !selected.some((item) => item.userId === member.userId))
		.filter((member) => `${member.firstName} ${member.lastName ?? ""} ${member.login}`.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru")))
		.map((member) => ({ id: member.userId, label: `${member.firstName} ${member.lastName ?? ""}`.trim(), description: `@${member.login}`, member }));

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (name.trim().length < 2) { setError("Название должно содержать не менее двух символов"); return; }
		setPending(true); setError("");
		try {
			onCreated(await createProjectChat(projectId, name.trim(), selected.map((member) => member.userId)));
			setName(""); setSelected([]); setQuery("");
		} catch (reason) {
			setError(reason instanceof Error ? reason.message : "Не удалось создать чат");
		} finally { setPending(false); }
	}

	return <Dialog isOpen={isOpen} label="Создать тему" onClose={onClose}><form onSubmit={submit}><h2 className="font-display text-4xl">Создать тему</h2><label className="mt-7 block text-sm" htmlFor="chat-name">Название *</label><Input data-cy="chat-name" id="chat-name" maxLength={200} onChange={(event) => setName(event.target.value)} placeholder="Например, Согласование кухни" value={name}/><div className="mt-6"><Autocomplete emptyText="Доступные участники проекта не найдены" label="Добавить участников" loading={loadingMembers} onSelect={(option) => { setSelected((items) => [...items, option.member]); setQuery(""); }} onValueChange={setQuery} options={options} placeholder="Имя или логин" value={query}/>{!loadingMembers && members.length === 0 ? <p className="mt-3 text-sm text-secondary">В проекте пока нет участников. Сначала <Link className="text-action underline" href={`/account/projects/${encodeURIComponent(projectId)}`}>добавьте их в проект</Link>, затем они станут доступны для выбора в чате.</p> : null}{selected.length > 0 ? <ul aria-label="Выбранные участники" className="mt-4 grid gap-2">{selected.map((member) => <li className="flex items-center gap-3 border border-border px-3 py-2" key={member.userId}><span className="min-w-0 flex-1 truncate text-sm">{member.firstName} {member.lastName ?? ""} <span className="text-secondary">@{member.login}</span></span><button aria-label={`Убрать ${member.firstName} из создаваемого чата`} className="inline-flex min-h-11 items-center text-xs text-danger underline" onClick={() => setSelected((items) => items.filter((item) => item.userId !== member.userId))} type="button">Убрать</button></li>)}</ul> : null}<p className="mt-2 text-xs text-secondary">Вы автоматически будете добавлены в чат.</p></div>{error ? <p className="mt-4 text-sm text-danger" role="alert">{error}</p> : null}<div className="mt-7 flex gap-3"><Button disabled={pending || loadingMembers} type="submit">{pending ? "Создаём…" : "Создать тему"}</Button><Button onClick={onClose} type="button" variant="secondary">Отмена</Button></div></form></Dialog>;
}

function ChatSettingsDialog({chat,isOpen,onChanged,onClose,projectId}:Readonly<{chat:ProjectChatSummary;isOpen:boolean;onChanged:(chat:ProjectChatSummary)=>void;onClose:()=>void;projectId:string}>){
  const [name,setName]=useState(chat.name);const [data,setData]=useState<ProjectChatMemberList|null>(null);const [projectMembers,setProjectMembers]=useState<ProjectMember[]>([]);const [query,setQuery]=useState("");const [error,setError]=useState("");const [pendingMemberId,setPendingMemberId]=useState("");
  useEffect(()=>{let cancelled=false;queueMicrotask(()=>{if(cancelled)return;setName(chat.name);setData(null);setProjectMembers([]);setQuery("");setError("");if(isOpen)void Promise.all([loadProjectChatMembers(projectId,chat.id),loadProjectMembers(projectId)]).then(([members,projectList])=>{if(!cancelled){setData(members);setProjectMembers(projectList.items)}}).catch((reason)=>{if(!cancelled)setError(reason instanceof Error?reason.message:"Не удалось загрузить настройки")})});return()=>{cancelled=true}},[chat.id,chat.name,chat.version,isOpen,projectId]);
  const available=projectMembers.filter((candidate)=>!data?.items.some((member)=>member.userId===candidate.userId));
  const options:(AutocompleteOption&{member:ProjectMember})[]=available.filter((member)=>`${member.firstName} ${member.lastName??""} ${member.login}`.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru"))).map((member)=>({id:member.userId,label:`${member.firstName} ${member.lastName??""}`.trim(),description:`@${member.login}`,member}));
  async function rename(){try{const changed=await updateProjectChat(projectId,chat.id,name.trim(),chat.version);onChanged(changed);setError("")}catch(reason){setError(reason instanceof Error?reason.message:"Не удалось сохранить название")}}
  async function add(userId:string){setPendingMemberId(userId);try{const member=await addProjectChatMember(projectId,chat.id,userId);setData((current)=>current?{...current,items:[...current.items,member]}:current);onChanged({...chat,memberCount:(data?.items.length??chat.memberCount)+1});setQuery("");setError("")}catch(reason){setError(reason instanceof Error?reason.message:"Не удалось добавить участника")}finally{setPendingMemberId("")}}
  async function remove(userId:string){setPendingMemberId(userId);try{await removeProjectChatMember(projectId,chat.id,userId);setData((current)=>current?{...current,items:current.items.filter((item)=>item.userId!==userId)}:current);onChanged({...chat,memberCount:Math.max(1,(data?.items.length??chat.memberCount)-1)});setError("")}catch(reason){setError(reason instanceof Error?reason.message:"Не удалось удалить участника")}finally{setPendingMemberId("")}}
	return <Dialog isOpen={isOpen} label="Настройки чата" onClose={onClose}><p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-action">Настройки</p><h2 className="mt-3 font-display text-4xl">Чат и участники</h2><label className="mt-7 block text-sm" htmlFor="rename-chat">Название</label><div className="flex items-end gap-3"><Input id="rename-chat" maxLength={200} onChange={(event)=>setName(event.target.value)} value={name}/><Button disabled={name.trim().length<2||name.trim()===chat.name} onClick={()=>void rename()} type="button">Сохранить</Button></div><h3 className="mt-8 text-sm font-medium">Участники чата</h3>{data ? <div className="mt-3 border border-border">{data.items.map((member)=><div className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0" key={member.userId}><span className="min-w-0 flex-1 truncate text-sm">{member.firstName} {member.lastName??""} <span className="text-secondary">@{member.login}</span></span>{data.canManage&&member.removable&&!chat.isGeneral?<button aria-label={`Удалить ${member.firstName} из чата`} className="min-h-11 text-xs text-danger underline" disabled={pendingMemberId===member.userId} onClick={()=>void remove(member.userId)} type="button">{pendingMemberId===member.userId?"Удаляем…":"Удалить"}</button>:null}</div>)}</div> : <p className="mt-3 text-sm text-secondary" role="status">Загружаем участников…</p>}{data?.canManage&&!chat.isGeneral?<div className="mt-5">{available.length>0?<Autocomplete disabled={Boolean(pendingMemberId)} emptyText="Участники проекта не найдены" label="Добавить участника проекта" onSelect={(option)=>void add(option.member.userId)} onValueChange={setQuery} options={options} placeholder="Имя или логин" value={query}/>:<p className="text-sm text-secondary">{projectMembers.length===0?"В проекте пока нет участников.":"Все участники проекта уже добавлены в этот чат."} <Link className="text-action underline" href={`/account/projects/${encodeURIComponent(projectId)}`}>Управлять участниками проекта</Link>.</p>}</div>:null}{error?<p className="mt-4 text-sm text-danger" role="alert">{error}</p>:null}</Dialog>
}

function chatPath(projectId: string, chatId: string) {
  return `/account/projects/${encodeURIComponent(projectId)}/chat/${encodeURIComponent(chatId)}`;
}

const contextSegment = { task: "tasks", material: "materials", expense: "finances", document: "documents" } as const;

function contextTypeLabel(type?:"task"|"material"|"expense"|"document"){return type?({document:"Документ",expense:"Расход",material:"Материал",task:"Задача"})[type]:"Проект"}
function PlusIcon(){return <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 20 20"><path d="M10 4v12M4 10h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5"/></svg>}
function SettingsIcon(){return <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 20 20"><path d="M8.6 3.2h2.8l.5 1.7 1.4.8 1.8-.4 1.4 2.4-1.2 1.3v1.9l1.2 1.3-1.4 2.4-1.8-.4-1.4.8-.5 1.7H8.6L8.1 15l-1.4-.8-1.8.4-1.4-2.4 1.2-1.3V9L3.5 7.7l1.4-2.4 1.8.4 1.4-.8.5-1.7Z" stroke="currentColor"/><circle cx="10" cy="10" r="2.3" stroke="currentColor"/></svg>}
function TrashIcon(){return <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 20 20"><path d="M4.5 6h11M8 3.5h4M6.5 6l.6 10h5.8l.6-10M8.5 8.5v5M11.5 8.5v5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.4"/></svg>}
function ChatIcon(){return <svg aria-hidden="true" className="mx-auto size-8 text-secondary" fill="none" viewBox="0 0 32 32"><path d="M5 6.5h22v15H14l-7 5v-5H5z" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5"/></svg>}
function SendIcon(){return <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 24 24"><path d="m4 5 16 7-16 7 3-7-3-7Z" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.6"/><path d="M7 12h13" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6"/></svg>}
function BackIcon(){return <svg aria-hidden="true" className="size-5" fill="none" viewBox="0 0 20 20"><path d="m12.5 4.5-5.5 5.5 5.5 5.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5"/></svg>}
