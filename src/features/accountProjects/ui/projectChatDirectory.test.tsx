// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ProjectChatDirectory, ProjectChatSwitcher } from "./projectChatDirectory";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("retries a failed load and links to each visible project's chats with pagination", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "first", name: "Дом", chatUnreadCount: 2 }], nextCursor: "next" }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "first", name: /^Дом/ }, { id: "second", name: "Студия" }], nextCursor: null }));
  vi.stubGlobal("fetch", fetchMock);
  render(<ProjectChatDirectory />);
  expect(screen.getByRole("status")).toBeTruthy();
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect((await screen.findByRole("link", { name: /^Дом/ })).getAttribute("href")).toBe("/account/projects/first/chat");
  expect(screen.getByLabelText("Непрочитанных сообщений: 2").textContent).toBe("2");
  fireEvent.click(screen.getByRole("button", { name: "Показать ещё" }));
  expect((await screen.findByRole("link", { name: "Студия" })).getAttribute("href")).toBe("/account/projects/second/chat");
  expect(screen.getAllByRole("link", { name: /^Дом/ })).toHaveLength(1);
  expect(fetchMock.mock.calls[2][0]).toBe("/api/v1/projects?pageSize=50&cursor=next&chatUnread=true");
});

it("explains when there are no visible projects", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ items: [], nextCursor: null })));
  render(<ProjectChatDirectory />);
  expect(await screen.findByText("У вас пока нет доступных проектов.")).toBeTruthy();
});

it("loads project choices on demand, retries and paginates without mixing projects", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "current", name: "Текущий" }], nextCursor: "next" }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: "other", name: "Другой" }], nextCursor: null }));
  vi.stubGlobal("fetch", fetchMock);
  const { container } = render(<ProjectChatSwitcher projectId="current" name="Текущий проект" />);
  expect(fetchMock).not.toHaveBeenCalled();
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  fireEvent.click(await screen.findByRole("button", { name: "Повторить загрузку проектов" }));
  expect((await screen.findByRole("link", { name: "Текущий" })).getAttribute("aria-current")).toBe("page");
  fireEvent.click(screen.getByRole("button", { name: "Показать ещё проекты" }));
  expect((await screen.findByRole("link", { name: "Другой" })).getAttribute("href")).toBe("/account/projects/other/chat");
  details.open = false;
  fireEvent(details, new Event("toggle"));
  expect(screen.queryByRole("link", { name: "Другой" })).toBeNull();
});
