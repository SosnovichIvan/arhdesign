// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectChatMessage, ProjectChatPage as ChatPage } from "../model/types";
import { ProjectChatPage } from "./projectChatPage";
import { ProjectChatPins, ProjectChatThread } from "./projectChatPanels";

const projectId = "project";
const chatId = "topic";
const imageId = "photo";
const messageId = "first";
const chatURL = `/api/v1/projects/${projectId}/chats/${chatId}`;
const author = { userId: "member", firstName: "Анна", lastName: null, login: "anna" };
const photoMessage: ProjectChatMessage = {
  author, body: "Фото гостиной", chatId, createdAt: "2026-12-10T10:00:00Z", deletedAt: null, editedAt: null,
  id: messageId, projectId, version: 1, imageId, imageName: "Гостиная.png", imageCanDelete: true, replyCount: 0,
};
const reply: ProjectChatMessage = {
  author, body: "Подходит", chatId, createdAt: "2026-12-10T10:10:00Z", deletedAt: null, editedAt: null,
  id: "reply", projectId, version: 1,
};
const topic = { id: chatId, name: "Визуализации", canManage: false, kind: "project", memberCount: 2, unreadCount: 0 };
const blank: ChatPage = { chatId, projectId, canSend: true, currentUserId: "member", messages: [], hasMore: false, nextCursor: null };
const image = () => new File(["photo"], "Гостиная.png", { type: "image/png" });

function chatApi(handle?: (url: URL, init?: RequestInit) => Response | Promise<Response> | undefined) {
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), window.location.origin);
    const response = handle?.(url, init);
    if (response) return response;
    if (url.pathname === chatURL) {
      if (url.searchParams.has("photoThread")) return Response.json({
        ...blank, threadPhoto: { id: imageId, name: "Гостиная.png", caption: "Фото гостиной", deleted: false },
      });
      if (url.searchParams.has("pinned")) return Response.json(blank);
      return Response.json({ ...blank, messages: [photoMessage] });
    }
    if (url.pathname.endsWith("/read")) return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/chats")) return Response.json({ items: [topic], canCreate: false });
    if (url.pathname === "/api/v1/projects") return Response.json({ items: [{ id: projectId, name: "Проект" }], nextCursor: null });
    return Response.json({ id: projectId, name: "Проект" });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  document.cookie = "arhdesign_csrf=csrf-token; path=/";
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mount = (photoId?: string) => render(<ProjectChatPage chatId={chatId} photoId={photoId} projectId={projectId} />);

describe("project chat media", () => {
  it("offers a thread for the photo and sends replies separately", async () => {
    let replyCount = 0;
    const api = chatApi((url, init) => {
      if (url.pathname.endsWith("/messages") && init?.method === "POST") {
        replyCount++;
        expect(JSON.parse(String(init.body))).toMatchObject({ body: reply.body, replyToImageId: imageId });
        return Response.json(reply, { status: 201 });
      }
      if (url.pathname === chatURL && !url.searchParams.has("photoThread")) return Response.json({ ...blank, messages: [{ ...photoMessage, replyCount }] });
    });
    mount();
    expect(await screen.findByText("Фото гостиной")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Создать тему" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Открыть фото «Гостиная.png»" }));
    const preview = screen.getByRole("dialog", { name: "Просмотр фото" });
    fireEvent.click(within(preview).getByRole("button", { name: "Обсудить фото" }));
    const thread = await screen.findByRole("dialog", { name: "Обсуждение фото" });
    await within(thread).findByText("Ответов пока нет.");
    fireEvent.change(within(thread).getByRole("textbox", { name: "Ответ на фото" }), { target: { value: reply.body } });
    fireEvent.click(within(thread).getByRole("button", { name: "Ответить" }));
    expect(await within(thread).findByText(reply.body)).toBeTruthy();
    fireEvent.click(within(thread).getByRole("button", { name: "Закрыть обсуждение" }));
    await screen.findByRole("button", { name: "Обсудить · 1" });
    expect(screen.queryByText(reply.body)).toBeNull();
    expect(api.mock.calls.some(([input]) => String(input).includes("photoThread=photo"))).toBe(true);
  });

  it("posts a photo without a caption using one key across a network retry", async () => {
    const keys: FormDataEntryValue[] = [];
    chatApi((url, init) => {
      if (!url.pathname.endsWith("/messages") || init?.method !== "POST") return;
      const data = init.body as FormData;
      expect(data.get("body")).toBe("");
      expect(data.get("photo")).toBeInstanceOf(File);
      keys.push(data.get("clientMessageId")!);
      return keys.length === 1 ? Response.json({ error: { message: "Попробуйте ещё раз" } }, { status: 503 }) :
        Response.json({ ...photoMessage, id: "uploaded", body: "", imageName: "Кухня.png" }, { status: 201 });
    });
    const { container } = mount();
    const send = await screen.findByRole("button", { name: "Отправить сообщение" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["bad"], "plan.txt", { type: "text/plain" })] } });
    expect(screen.getByRole("alert").textContent).toContain("JPEG");
    fireEvent.change(input, { target: { files: [image()] } });
    fireEvent.click(screen.getByRole("button", { name: "Убрать фото «Гостиная.png»" }));
    expect((send as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Прикрепить фото" }));
    fireEvent.change(input, { target: { files: [image()] } });
    fireEvent.click(send);
    await screen.findByText("Попробуйте ещё раз");
    fireEvent.click(send);
    await screen.findByRole("button", { name: "Открыть фото «Кухня.png»" });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("keeps selected photos in order and retries the remaining files with their original keys", async () => {
    const calls: { name: string; caption: string; key: string }[] = [];
    let fail = true;
    chatApi((url, init) => {
      if (!url.pathname.endsWith("/messages")) return;
      const data = init?.body as FormData;
      const file = data.get("photo") as File;
      const caption = String(data.get("body"));
      const key = String(data.get("clientMessageId"));
      calls.push({ name: file.name, caption, key });
      if (fail && file.name === "Кухня.png") return Response.json({ error: { message: "Загрузка прервалась" } }, { status: 503 });
      return Response.json({ ...photoMessage, id: key, imageId: key, imageName: file.name, body: caption }, { status: 201 });
    });
    mount();
    const input = await screen.findByLabelText<HTMLInputElement>("Выбрать файлы фото");
    expect(input.multiple).toBe(true);
    const file = (name: string) => new File(["photo"], name, { type: "image/png" });
    fireEvent.change(input, { target: { files: [file("План.png"), file("Кухня.png"), new File(["bad"], "info.txt")] } });
    const selection = screen.getByRole("list", { name: "Прикреплённые фото" });
    expect(within(selection).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toContain("info.txt");
    fireEvent.change(input, { target: { files: [file("Фасад.png"), file("Лишнее.png")] } });
    fireEvent.click(within(selection).getByRole("button", { name: "Убрать фото «Лишнее.png»" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Прикрепить фото" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Сообщение" }), { target: { value: "Для согласования" } });
    const send = screen.getByRole("button", { name: "Отправить сообщение" });
    fireEvent.click(send);
    await screen.findByText("Загрузка прервалась");
    expect(await screen.findByRole("button", { name: "Открыть фото «План.png»" })).toBeTruthy();
    expect(within(selection).getAllByRole("listitem")).toHaveLength(2);
    expect(calls.map(({ name, caption }) => [name, caption])).toEqual([["План.png", "Для согласования"], ["Кухня.png", ""]]);

    fail = false;
    fireEvent.click(send);
    await screen.findByRole("button", { name: "Открыть фото «Фасад.png»" });
    expect(calls.map(call => call.name)).toEqual(["План.png", "Кухня.png", "Кухня.png", "Фасад.png"]);
    expect(calls[2].key).toBe(calls[1].key);
    expect(new Set(calls.map(call => call.key)).size).toBe(3);
    expect(screen.queryByRole("list", { name: "Прикреплённые фото" })).toBeNull();
  });

  it("stops the upload queue when switching to another chat", async () => {
    let signal: AbortSignal | undefined;
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    const api = chatApi((url, init) => {
      if (url.pathname.endsWith("/chats")) return Response.json({ items: [topic, { ...topic, id: "other", name: "Материалы" }], canCreate: false });
      if (url.pathname.endsWith("/other")) return Response.json({ ...blank, chatId: "other" });
      if (init?.method !== "POST" || !url.pathname.endsWith("/messages")) return;
      signal = init.signal ?? undefined;
      return pending;
    });
    mount();
    const input = await screen.findByLabelText("Выбрать файлы фото");
    fireEvent.change(input, { target: { files: [image(), new File(["photo"], "Схема.png")] } });
    fireEvent.click(screen.getByRole("button", { name: "Отправить сообщение" }));
    expect(signal?.aborted).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: /Материалы/ }));
    await screen.findByRole("heading", { name: "Материалы" });
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(Response.json(photoMessage)));
    expect(api.mock.calls.filter(([url, init]) => String(url).endsWith("/messages") && init?.method === "POST")).toHaveLength(1);
    expect(screen.queryByRole("list", { name: "Прикреплённые фото" })).toBeNull();
  });

  it("opens a photo discussion directly, retries loading and keeps replies to a deleted photo", async () => {
    let attempt = 0;
    chatApi(url => {
      if (url.pathname !== chatURL || !url.searchParams.has("photoThread")) return;
      attempt++;
      if (attempt === 1) return Response.json({ error: { message: "Обсуждение недоступно" } }, { status: 503 });
      return Response.json({
        ...blank, messages: [reply], threadPhoto: { id: imageId, name: "old.png", caption: "", deleted: true },
      });
    });
    window.history.replaceState({}, "", "?photo=photo");
    mount(imageId);
    await screen.findByText("Обсуждение недоступно");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    const thread = screen.getByRole("dialog", { name: "Обсуждение фото" });
    await within(thread).findByText("Фото удалено");
    expect(within(thread).getByText(reply.body)).toBeTruthy();
    fireEvent.click(within(thread).getByRole("button", { name: "Закрыть обсуждение" }));
    expect(window.location.search).toBe("");
  });

  it("pins and unpins photo messages, opens the list and returns to a message", async () => {
    let pinned = false;
    chatApi((url, init) => {
      if (url.pathname.endsWith("/pin") && init?.method === "PUT") {
        pinned = JSON.parse(String(init.body)).pinned;
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== chatURL) return;
      const message = pinned ? { ...photoMessage, pinnedByUserId: author.userId, pinnedAt: photoMessage.createdAt } : photoMessage;
      return Response.json({
        ...blank, messages: url.searchParams.has("pinned") && !pinned ? [] : [message],
        latestPin: pinned ? message : undefined,
      });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Закрепить" }));
    await screen.findByRole("button", { name: /Закреплено: Фото гостиной/ });
    fireEvent.click(screen.getByRole("button", { name: "Закрепы" }));
    const dialog = screen.getByRole("dialog", { name: "Закреплённые сообщения" });
    fireEvent.click(await within(dialog).findByRole("button", { name: "К сообщению" }));
    fireEvent.click(screen.getByRole("button", { name: "Открепить" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Закреплено: Фото гостиной/ })).toBeNull());
  });

  it("confirms photo deletion and shows the placeholder instead of bytes", async () => {
    let deleted = false;
    chatApi((url, init) => {
      if (url.pathname.startsWith("/api/v1/chat-images/") && init?.method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (url.pathname === chatURL) return Response.json({ ...blank, messages: [{ ...photoMessage, imageDeleted: deleted }] });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Удалить фото" }));
    const dialog = screen.getByRole("dialog", { name: "Удалить фото" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Отмена" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить фото" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Удалить фото" })).getByRole("button", { name: "Удалить" }));
    await screen.findByText("Фото удалено");
    expect(screen.queryByRole("button", { name: "Открыть фото «Гостиная.png»" })).toBeNull();
    expect(screen.getByRole("button", { name: "Обсудить" })).toBeTruthy();
  });

  it("shows a read-only general topic and prevents changing its project membership", async () => {
    chatApi(url => {
      if (url.pathname === chatURL) return Response.json({
        ...blank, canSend: false, messages: [{
          ...photoMessage, author: { ...author, firstName: "", userId: "other" }, body: "", imageName: undefined,
          pinnedAt: photoMessage.createdAt, pinnedByUserId: "other", imageCanDelete: false,
        }],
      });
      if (url.pathname.endsWith("/chats")) return Response.json({ items: [{ ...topic, isGeneral: true }], canCreate: false });
    });
    mount();
    expect(await screen.findByText("@anna")).toBeTruthy();
    expect(screen.getByText("Закреплено")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Открепить" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Удалить фото" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Сообщение" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Открыть фото «Фото»" }));
    fireEvent.error(within(screen.getByRole("dialog", { name: "Просмотр фото" })).getByRole("img", { name: "Фото" }));
    expect(screen.getByRole("alert").textContent).toContain("Фото недоступно");
    fireEvent.click(screen.getByRole("button", { name: "Закрыть фото" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("reports failed pin and delete commands without hiding the image", async () => {
    chatApi((url, init) => {
      if (init?.method === "PUT" || init?.method === "DELETE") return Response.json({ error: { message: "Нет доступа" } }, { status: 403 });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Закрепить" }));
    await screen.findByText("Нет доступа");
    fireEvent.click(screen.getByRole("button", { name: "Удалить фото" }));
    const removing = screen.getByRole("dialog", { name: "Удалить фото" });
    fireEvent.click(within(removing).getByRole("button", { name: "Удалить" }));
    await within(removing).findByText("Нет доступа");
    fireEvent.click(within(removing).getByRole("button", { name: "Закрыть форму" }));
    expect(screen.getByRole("button", { name: "Открыть фото «Гостиная.png»" })).toBeTruthy();
  });

  it("discards a late conversation response after selecting another topic", async () => {
    let finish: (value: Response) => void = () => undefined;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    vi.stubGlobal("fetch", vi.fn((input: string) => {
      const url = new URL(input, window.location.origin);
      if (url.pathname.endsWith("/chats")) return Promise.resolve(Response.json({
        canCreate: false, items: [topic, { ...topic, id: "slow", name: "Смета" }, { ...topic, id: "fast", name: "Материалы" }],
      }));
      if (url.pathname.endsWith("/slow")) return delayed;
      if (url.pathname.endsWith("/fast")) return Promise.resolve(Response.json({ ...blank, chatId: "fast" }));
      if (url.pathname === chatURL) return Promise.resolve(Response.json(blank));
      return Promise.resolve(Response.json({ id: projectId, name: "Проект" }));
    }));
    mount();
    await screen.findByRole("heading", { name: "Визуализации" });
    fireEvent.click(screen.getByRole("link", { name: /Смета/ }));
    fireEvent.click(screen.getByRole("link", { name: /Материалы/ }));
    await screen.findByRole("heading", { name: "Материалы" });
    await act(async () => finish(Response.json({ ...blank, chatId: "slow", messages: [photoMessage] })));
    expect(screen.getByRole("heading", { name: "Материалы" })).toBeTruthy();
    expect(screen.queryByText(photoMessage.body)).toBeNull();
  });

  it.each(["list", "conversation"])("closes a private photo discussion on %s revocation", async (boundary) => {
    let revoked = false;
    chatApi(url => {
      if (url.pathname.endsWith("/chats") && revoked && boundary === "list") return Response.json({ items: [], canCreate: false });
      if (url.pathname === chatURL && revoked) return Response.json(null, { status: 404 });
    });
    mount(imageId);
    await screen.findByText("Ответов пока нет.");
    revoked = true;
    fireEvent(window, new Event("focus"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Обсуждение фото" })).toBeNull());
    expect(screen.queryByText(photoMessage.body)).toBeNull();
    if (boundary === "list") expect(screen.getByText("Вам пока недоступны темы проекта.")).toBeTruthy();
    else expect(screen.getByText(/Этот чат недоступен/)).toBeTruthy();
  });

  it.each(["Гостиная.png", undefined])("shows a photo-only pin and jumps to an older message (%s)", async (name) => {
    chatApi(url => {
      if (url.pathname !== chatURL) return;
      return Response.json({
        ...blank, latestPin: { ...photoMessage, body: "", imageName: name, pinnedAt: photoMessage.createdAt },
      });
    });
    mount();
    const pinned = await screen.findByRole("button", { name: `Закреплено: ${name ?? "Фото"}` });
    fireEvent.click(pinned);
    await screen.findByRole("button", { name: `Открыть фото «${name ?? "Фото"}»` });
  });

  it("uses the media gallery for discussing older standalone photos", async () => {
    let deleted = false;
    chatApi((url, init) => {
      if (url.pathname.startsWith("/api/v1/chat-images/") && init?.method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      if (url.pathname.startsWith("/api/v1/chat-images/")) return Response.json({
        items: deleted ? [] : [{ id: imageId, name: "Старый план.png", width: 10, height: 10, pinned: false, canDelete: true }],
      });
      if (url.pathname === chatURL && !url.searchParams.has("photoThread")) return Response.json(blank);
    });
    const { container } = mount();
    await screen.findByText("Сообщений пока нет");
    const details = container.querySelector<HTMLDetailsElement>('[data-cy="chat-images"]')!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    fireEvent.click(await screen.findByRole("button", { name: "Обсудить Старый план.png" }));
    await screen.findByText("Ответов пока нет.");
    fireEvent.click(screen.getByRole("button", { name: "Закрыть обсуждение" }));
    fireEvent.click(screen.getByRole("button", { name: "Удалить Старый план.png" }));
    const dialog = screen.getByRole("dialog", { name: "Удаление изображения" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await screen.findByText("Изображений пока нет");
  });

  it("retains the open discussion after a temporary refresh error", async () => {
    let failing = false;
    chatApi(url => {
      if (url.pathname.endsWith("/chats") && failing) return Response.json(null, { status: 503 });
      if (url.pathname === chatURL && !url.searchParams.has("photoThread")) return Response.json({
        ...blank, messages: [photoMessage], nextCursor: "earlier", hasMore: true,
      });
    });
    mount(imageId);
    await screen.findByText("Ответов пока нет.");
    failing = true;
    await act(async () => fireEvent(window, new Event("focus")));
    expect(screen.getByRole("dialog", { name: "Обсуждение фото" })).toBeTruthy();
  });

  it("reports history request errors and leaves the loaded conversation readable", async () => {
    chatApi(url => {
      if (url.pathname !== chatURL) return;
      if (url.searchParams.has("before")) return Response.json({ error: { message: "История временно недоступна" } }, { status: 503 });
      return Response.json({ ...blank, messages: [photoMessage], nextCursor: "earlier", hasMore: true });
    });
    const { container } = mount();
    fireEvent.click(await screen.findByRole("button", { name: "Показать предыдущие" }));
    await screen.findByText("История временно недоступна");
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [] } });
    expect(screen.getByText(photoMessage.body)).toBeTruthy();
  });

  it("retries opening the selected topic after a temporary failure", async () => {
    let attempts = 0;
    chatApi(url => {
      if (url.pathname === chatURL && ++attempts === 1) {
        return Response.json({ error: { message: "Тема временно недоступна" } }, { status: 503 });
      }
    });
    mount();
    await screen.findByText("Тема временно недоступна");
    fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByText(photoMessage.body);
    expect(screen.queryByText("Тема временно недоступна")).toBeNull();
  });

  it("continues from the oldest loaded page after a polling refresh", async () => {
    const older = { ...reply, id: "older", body: "Предыдущее сообщение" };
    const oldest = { ...reply, id: "oldest", body: "Первое сообщение темы" };
    let refreshes = 0;
    chatApi(url => {
      if (url.pathname !== chatURL) return;
      const before = url.searchParams.get("before");
      if (before === older.id) return Response.json({ ...blank, messages: [oldest] });
      if (before === photoMessage.id) {
        return Response.json({ ...blank, messages: [older], hasMore: true, nextCursor: older.id });
      }
      const messages = refreshes++ ? [photoMessage, { ...reply, body: "Новое сообщение" }] : [photoMessage];
      return Response.json({ ...blank, messages, hasMore: true, nextCursor: photoMessage.id });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Показать предыдущие" }));
    await screen.findByText(older.body);
    await act(async () => fireEvent(window, new Event("focus")));
    await screen.findByText("Новое сообщение");
    fireEvent.click(screen.getByRole("button", { name: "Показать предыдущие" }));
    await screen.findByText(oldest.body);
    expect(screen.queryByRole("button", { name: "Показать предыдущие" })).toBeNull();
  });

  it("lets a project administrator inspect the general topic's fixed roster", async () => {
    chatApi(url => {
      if (url.pathname.endsWith("/chats")) return Response.json({ items: [{ ...topic, isGeneral: true, canManage: true }], canCreate: true });
      if (url.pathname.endsWith("/members")) return Response.json({ canManage: true, items: [{ ...author, removable: true }] });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Настроить чат «Визуализации»" }));
    const settings = screen.getByRole("dialog", { name: "Настройки чата" });
    await within(settings).findByText(/@anna/);
    expect(within(settings).queryByRole("textbox", { name: "Добавить участника проекта" })).toBeNull();
    expect(within(settings).queryByRole("button", { name: "Удалить Анна из чата" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Удалить чат «Визуализации»" })).toBeNull();
  });

  it("updates a pin whose original message is older than the loaded timeline", async () => {
    let pinned = true;
    chatApi((url, init) => {
      if (url.pathname.endsWith("/pin") && init?.method === "PUT") {
        pinned = false;
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== chatURL) return;
      return Response.json({ ...blank, latestPin: pinned ? {
        ...photoMessage, pinnedAt: photoMessage.createdAt, pinnedByUserId: author.userId,
      } : undefined });
    });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Закреплено:/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Открепить" }));
    await screen.findByRole("button", { name: "Закрепить" });
    await waitFor(() => expect(screen.queryByRole("button", { name: /Закреплено:/ })).toBeNull());
  });
});

describe("chat side panels", () => {
  const close = vi.fn();
  const discuss = vi.fn();
  const jump = vi.fn();

  it("loads previous photo replies, retains the draft on error and refreshes on focus", async () => {
    const earlier = { ...reply, id: "earlier", body: "Ранний ответ" };
    const newer = { ...reply, id: "newer", body: "Новый ответ коллеги" };
    const photo = { id: imageId, name: "Фото.png", caption: "Исходное фото", deleted: false };
    let olderFailures = 0;
    let focused = false;
    let sendAttempts = 0;
    chatApi((url, init) => {
      if (url.pathname.endsWith("/messages") && init?.method === "POST") {
        return ++sendAttempts === 1 ? Response.json({ error: { message: "Ответ не доставлен" } }, { status: 503 }) : Response.json({ ...reply, id: "posted", body: "Мой ответ" }, { status: 201 });
      }
      if (url.pathname !== chatURL) return;
      if (url.searchParams.has("before")) {
        return ++olderFailures === 1 ? Response.json({ error: { message: "История недоступна" } }, { status: 503 }) :
          Response.json({ ...blank, messages: [earlier], threadPhoto: photo });
      }
      return Response.json({ ...blank, messages: focused ? [reply, newer] : [reply], nextCursor: "earlier", threadPhoto: photo });
    });
    render(<ProjectChatThread chatId={chatId} onClose={close} onReply={discuss} photoId={imageId} projectId={projectId} />);
    fireEvent.click(await screen.findByRole("button", { name: "Предыдущие ответы" }));
    await screen.findByText("История недоступна");
    fireEvent.click(screen.getByRole("button", { name: "Предыдущие ответы" }));
    await screen.findByText(earlier.body);
    const input = screen.getByRole("textbox", { name: "Ответ на фото" });
    fireEvent.change(input, { target: { value: "Мой ответ" } });
    fireEvent.click(screen.getByRole("button", { name: "Ответить" }));
    await screen.findByText("Ответ не доставлен");
    expect((input as HTMLTextAreaElement).value).toBe("Мой ответ");
    fireEvent.click(screen.getByRole("button", { name: "Ответить" }));
    await screen.findByText("Мой ответ");
    focused = true;
    fireEvent(window, new Event("focus"));
    await screen.findByText(newer.body);
    expect(screen.getByText(earlier.body)).toBeTruthy();
  });

  it("shows an empty pin list or opens a photo discussion from a paginated pin", async () => {
    let empty = true;
    chatApi(url => {
      if (url.pathname !== chatURL) return;
      if (empty) return Response.json(blank);
      if (url.searchParams.has("before")) return Response.json({ ...blank, messages: [{ ...reply, body: "Старый закреп" }] });
      return Response.json({ ...blank, messages: [photoMessage], nextCursor: "before" });
    });
    const pinnedPanel = () => <ProjectChatPins chatId={chatId} onClose={close} onDiscuss={discuss} onJump={jump} projectId={projectId} />;
    const first = render(pinnedPanel());
    await screen.findByText("В этой теме пока нет закрепов.");
    first.unmount();
    empty = false;
    render(pinnedPanel());
    fireEvent.click(await screen.findByRole("button", { name: "Показать ещё" }));
    await screen.findByText("Старый закреп");
    fireEvent.click(screen.getByRole("button", { name: "Обсудить" }));
    expect(discuss).toHaveBeenLastCalledWith(imageId);
  });

  it("shows replies in a read-only discussion without offering to send", async () => {
    chatApi(url => url.searchParams.has("photoThread") ? Response.json({
      ...blank, canSend: false, messages: [reply],
      threadPhoto: { id: imageId, name: "Фото.png", caption: "", deleted: false },
    }) : undefined);
    render(<ProjectChatThread chatId={chatId} onClose={close} onReply={discuss} photoId={imageId} projectId={projectId} />);
    await screen.findByText(reply.body);
    expect(screen.queryByRole("button", { name: "Ответить" })).toBeNull();
  });
});
