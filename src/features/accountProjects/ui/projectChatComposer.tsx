"use client";

import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from "react";

import { prepareChatImageSelection, type ChatImageUpload } from "@/features/chatImages";
import { Button, IconButton, Textarea } from "@/shared/ui";

import { sendProjectContextChatMessage } from "../api/projects";
import type { ProjectChatMessage } from "../model/types";

type ProjectChatComposerProps = {
  chatId: string;
  projectId: string;
  onSent: (messages: ProjectChatMessage[]) => void;
};

export function ProjectChatComposer({ chatId, projectId, onSent }: ProjectChatComposerProps) {
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<ChatImageUpload[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const messageKey = useRef<string | null>(null);
  const activeSend = useRef<AbortController | null>(null);

  useEffect(() => () => activeSend.current?.abort(), []);

  function pickPhotos(event: ChangeEvent<HTMLInputElement>) {
    const { uploads, rejected } = prepareChatImageSelection(event.currentTarget.files);
    event.currentTarget.value = "";
    if (uploads.length === 0 && rejected.length === 0) return;
    if (uploads.length > 0) {
      if (attachments.length === 0) messageKey.current = null;
      setAttachments(current => [...current, ...uploads]);
    }
    setError(rejected.length > 0 ? `Пропущены файлы «${rejected.join("», «")}». Выберите JPEG, PNG или GIF размером до 10 МБ.` : "");
  }

  function removePhoto(key: string) {
    if (attachments[0]?.key === key) messageKey.current = null;
    setAttachments(current => current.filter(photo => photo.key !== key));
    setError("");
    triggerRef.current?.focus();
  }

  function changeDraft(event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.currentTarget.value;
    if (messageKey.current && value.trim() !== draft.trim()) messageKey.current = crypto.randomUUID();
    setDraft(value);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    let body = draft.trim();
    if (activeSend.current || (!body && attachments.length === 0)) return;
    const controller = new AbortController();
    activeSend.current = controller;
    setSending(true);
    setError("");

    const sent: ProjectChatMessage[] = [];
    try {
      for (const attachment of attachments.length > 0 ? attachments : [undefined]) {
        messageKey.current ??= attachment?.key ?? crypto.randomUUID();
        const message = await sendProjectContextChatMessage(projectId, chatId, body, messageKey.current, {
          photo: attachment?.file,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        sent.push(message);
        messageKey.current = null;
        body = "";
        setDraft("");
        if (attachment) setAttachments(current => current.slice(1));
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось отправить сообщение");
    } finally {
      activeSend.current = null;
      if (!controller.signal.aborted) {
        setSending(false);
        if (sent.length > 0) onSent(sent);
      }
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  const placeholder = attachments.length > 1 ? "Подпись к первому фото…" : attachments.length === 1 ? "Добавьте подпись…" : "Напишите сообщение…";

  return (
    <form className="border-t border-border p-3 tablet:p-4" onSubmit={submit}>
      {attachments.length > 0 ? (
        <ul aria-label="Прикреплённые фото" className="mb-2 grid max-h-48 gap-1 overflow-y-auto">
          {attachments.map(({ file, key }) => (
            <li className="flex min-w-0 items-center justify-between gap-2 text-sm" key={key}>
              <span className="min-w-0 wrap-anywhere">{file.name}</span>
              <Button aria-label={`Убрать фото «${file.name}»`} className="min-h-11 shrink-0" disabled={sending} onClick={() => removePhoto(key)} type="button" variant="text">Убрать</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-end gap-1 border border-border bg-page px-2 py-2 focus-within:border-field-focus tablet:gap-3">
        <input accept="image/jpeg,image/png,image/gif" aria-label="Выбрать файлы фото" className="hidden" disabled={sending} multiple onChange={pickPhotos} ref={inputRef} type="file" />
        <IconButton aria-label="Прикрепить фото" className="size-11 shrink-0" disabled={sending} onClick={() => inputRef.current?.click()} ref={triggerRef} tooltip="Прикрепить фото"><PlusIcon /></IconButton>
        <Textarea aria-label="Сообщение" className="min-h-12 min-w-0 flex-1 resize-none border-0 px-1 py-2" data-cy="project-chat-message" disabled={sending} maxLength={5000} onChange={changeDraft} onKeyDown={handleKeyDown} placeholder={placeholder} rows={2} value={draft} />
        <IconButton aria-label="Отправить сообщение" className="size-11 shrink-0 border-icon-button-border bg-icon-button text-icon-button-text" data-cy="send-project-chat" disabled={sending || (!draft.trim() && attachments.length === 0)} tooltip="Отправить" type="submit"><SendIcon /></IconButton>
      </div>
      {sending ? <p className="mt-2 text-xs text-secondary" role="status">Отправляем…</p> : null}
      {error ? <p className="mt-3 wrap-anywhere text-sm text-danger" role="alert">{error}</p> : null}
    </form>
  );
}

function PlusIcon() {
  return <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 20 20"><path d="M10 4v12M4 10h12" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" /></svg>;
}

function SendIcon() {
  return <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 24 24"><path d="m4 5 16 7-16 7 3-7-3-7Z" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.6" /><path d="M7 12h13" stroke="currentColor" strokeLinecap="round" strokeWidth="1.6" /></svg>;
}
