"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Button } from "@/shared/ui";

import { loadProjects } from "../api/projects";
import type { ProjectView } from "../model/types";

function useProjectChatDirectory(enabled = true) {
  const [projects, setProjects] = useState<ProjectView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void loadProjects(controller.signal, cursor, true).then((page) => {
      if (controller.signal.aborted) return;
      setProjects((current) => [...current, ...page.items.filter((item) => !current.some((project) => project.id === item.id))]);
      setNextCursor(page.nextCursor);
      setState("ready");
    }).catch(() => {
      if (!controller.signal.aborted) setState("error");
    });
    return () => controller.abort();
  }, [attempt, cursor, enabled]);

  return {
    projects, nextCursor, state,
    retry: () => { setState("loading"); setAttempt((value) => value + 1); },
    more: () => { if (nextCursor) { setState("loading"); setCursor(nextCursor); } },
  };
}

export function ProjectChatSwitcher({ projectId, name }: Readonly<{ projectId: string; name: string }>) {
  const [open, setOpen] = useState(false);
  const { projects, state, retry, more, nextCursor } = useProjectChatDirectory(open);
  return <details className="min-w-0 flex-1" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="min-h-10 cursor-pointer wrap-anywhere text-sm font-medium">{name}</summary>
    {open ? <div className="grid gap-1">
      {projects.map(project => <Link aria-current={project.id === projectId ? "page" : undefined} className="py-2 text-sm text-action underline" href={`/account/projects/${encodeURIComponent(project.id)}/chat`} key={project.id}>{project.name}</Link>)}
      {state === "loading" ? <span className="text-sm text-secondary" role="status">Загружаем проекты…</span> : null}
      {state === "error" ? <Button onClick={retry} type="button" variant="text">Повторить загрузку проектов</Button> : null}
      {nextCursor && state === "ready" ? <Button onClick={more} type="button" variant="text">Показать ещё проекты</Button> : null}
    </div> : null}
  </details>;
}

export function ProjectChatDirectory() {
  const { projects, state, retry, more, nextCursor } = useProjectChatDirectory();

  return <section aria-labelledby="project-chats-title">
    <h1 className="font-display text-4xl tablet:text-5xl" id="project-chats-title">Чаты</h1>
    <nav aria-label="Разделы чатов" className="mt-4 flex flex-wrap gap-2">
      <Link aria-current="page" className="inline-flex min-h-11 items-center border border-action bg-action/10 px-4 text-sm font-medium" href="/account/chats/projects">Проекты</Link>
      <Link className="inline-flex min-h-11 items-center border border-border px-4 text-sm font-medium hover:bg-surface" href="/account/chats">Личные и групповые чаты</Link>
    </nav>
    {projects.length > 0 ? <ul className="mt-6 divide-y divide-border border border-border bg-surface">
      {projects.map((project) => <li key={project.id}><Link className="flex min-h-11 items-center gap-3 px-4 py-3 text-sm font-medium hover:bg-page" href={`/account/projects/${encodeURIComponent(project.id)}/chat`}><span className="flex-1 wrap-anywhere">{project.name}</span>{project.chatUnreadCount ? <span aria-label={`Непрочитанных сообщений: ${project.chatUnreadCount}`} className="shrink-0 rounded-full bg-action px-2 py-0.5 text-xs text-inverse-text">{project.chatUnreadCount > 99 ? "99+" : project.chatUnreadCount}</span> : null}<span aria-hidden="true">→</span></Link></li>)}
    </ul> : null}
    {state === "loading" ? <p className="mt-5 text-sm text-secondary" role="status">Загружаем проекты…</p> : null}
    {state === "error" ? <div className="mt-5 space-y-3" role="alert"><p>Не удалось загрузить проекты.</p><Button onClick={retry} variant="secondary">Повторить</Button></div> : null}
    {state === "ready" && projects.length === 0 ? <p className="mt-5 text-sm text-secondary">У вас пока нет доступных проектов.</p> : null}
    {state === "ready" && nextCursor ? <Button className="mt-5" onClick={more} variant="secondary">Показать ещё</Button> : null}
  </section>;
}
