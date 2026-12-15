"use client";

import Image from "next/image";
import { useState } from "react";

import { chatImageURL } from "@/features/chatImages";
import { Button, Dialog } from "@/shared/ui";

import type { ProjectChatMessage } from "../model/types";

const messageTime = new Intl.DateTimeFormat("ru-RU", { day: "numeric", hour: "2-digit", minute: "2-digit", month: "short" });

export function mergeProjectChatMessages(...groups: ProjectChatMessage[][]) {
  const values = new Map(groups.flat().map((message) => [message.id, message]));
  return [...values.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

type ChatPhoto = { id: string; name: string };

export function ProjectChatMessageItem({ currentUserId, message, canManage, onDiscuss, onPin, onDeletePhoto, busy }: Readonly<{
  currentUserId: string;
  message: ProjectChatMessage;
  canManage?: boolean;
  onDiscuss?: (id: string) => void;
  onPin?: (message: ProjectChatMessage) => void;
  onDeletePhoto?: (photo: ChatPhoto) => void;
  busy?: boolean;
}>) {
  const [preview, setPreview] = useState(false);
  const own = message.author.userId === currentUserId;
  const author = [message.author.firstName, message.author.lastName].filter(Boolean).join(" ") || `@${message.author.login}`;
  const imageId = message.deletedAt ? undefined : message.imageId;
  const photo = imageId ? { id: imageId, name: message.imageName ?? "Фото" } : null;
  const canUnpin = message.pinnedByUserId === currentUserId || canManage;
  const location = { chatId: message.chatId, projectId: message.projectId };
  return <li className={`min-w-0 max-w-[94%] tablet:max-w-[82%] ${own ? "ml-auto text-right" : "mr-auto"}`} data-cy={`chat-message-${message.id}`} id={onPin ? `project-chat-message-${message.id}` : undefined} tabIndex={onPin ? -1 : undefined}>
    <strong className="text-xs">{own ? "Вы" : author}</strong>
    <div className={`mt-2 border p-3 text-left ${own ? "border-action/40 bg-action/10" : "border-border bg-page"}`}>
      {photo ? (message.imageDeleted
        ? <p className="text-sm text-secondary">Фото удалено</p>
        : <button aria-label={`Открыть фото «${photo.name}»`} className="relative block aspect-[16/10] w-[min(22rem,65vw)] max-w-full overflow-hidden bg-surface" onClick={() => setPreview(true)} type="button">
          <Image alt={photo.name} className="object-cover" fill sizes="(min-width: 768px) 352px, 65vw" src={chatImageURL(location, photo.id)} unoptimized />
        </button>) : null}
      {message.body ? <p className={`whitespace-pre-wrap wrap-anywhere text-sm leading-6 ${photo ? "mt-2" : ""}`}>{message.body}</p> : null}
      {(onDiscuss && photo) || onPin || (onDeletePhoto && photo) ? <div className="flex flex-wrap gap-x-3">
        {onDiscuss && photo ? <Button onClick={() => onDiscuss(photo.id)} type="button" variant="text">Обсудить{message.replyCount ? ` · ${message.replyCount}` : ""}</Button> : null}
        {onPin && !message.deletedAt && (!message.pinnedAt || canUnpin) ? <Button disabled={busy} onClick={() => onPin(message)} type="button" variant="text">{message.pinnedAt ? "Открепить" : "Закрепить"}</Button> : null}
        {onPin && message.pinnedAt && !canUnpin ? <span className="self-center text-xs text-secondary">Закреплено</span> : null}
        {onDeletePhoto && photo && message.imageCanDelete && !message.imageDeleted ? <Button className="text-danger" disabled={busy} onClick={() => onDeletePhoto(photo)} type="button" variant="text">Удалить фото</Button> : null}
      </div> : null}
    </div>
    <time className="mt-1.5 block text-xs text-secondary" dateTime={message.createdAt}>{messageTime.format(new Date(message.createdAt))}</time>
    {preview && photo && !message.imageDeleted ? <ProjectChatPhoto projectId={message.projectId} chatId={message.chatId} photo={photo} onClose={() => setPreview(false)} onDiscuss={onDiscuss} /> : null}
  </li>;
}

export function ProjectChatPhoto({ projectId, chatId, photo, onClose, onDiscuss }: Readonly<{
  projectId: string;
  chatId: string;
  photo: ChatPhoto;
  onClose: () => void;
  onDiscuss?: (id: string) => void;
}>) {
  const [failed, setFailed] = useState(false);
  return <Dialog className="max-w-5xl" closeLabel="Закрыть фото" isOpen label="Просмотр фото" onClose={onClose}>
    <h2 className="wrap-anywhere font-display text-3xl">{photo.name}</h2>
    {failed ? <p className="mt-3 text-sm text-danger" role="alert">Фото недоступно или было удалено.</p> :
      <div className="relative mt-3 h-[min(65dvh,38rem)]">
        <Image alt={photo.name} className="object-contain" fill onError={() => setFailed(true)} sizes="(min-width: 1024px) 960px, 92vw" src={chatImageURL({ chatId, projectId }, photo.id)} unoptimized />
      </div>}
    {onDiscuss ? <Button className="mt-4" onClick={() => { onClose(); onDiscuss(photo.id); }} type="button" variant="secondary">Обсудить фото</Button> : null}
  </Dialog>;
}
