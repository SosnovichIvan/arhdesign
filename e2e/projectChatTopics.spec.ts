import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const projectId = "00000000-0000-0000-0000-000000000010";
const chatId = "00000000-0000-0000-0000-000000000020";
const photoId = "00000000-0000-0000-0000-000000000030";
const authorId = "00000000-0000-0000-0000-000000000040";
const photoMessageId = "00000000-0000-0000-0000-000000000050";
const uri = `/account/projects/${projectId}/chat/${chatId}`;
const endpoint = `/api/v1/projects/${projectId}/chats/${chatId}`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2GQAAAAASUVORK5CYII=", "base64");

test("project photo threads, pins and topic permissions work in the cabinet", async ({ page, isMobile }) => {
  const theme = isMobile ? "dark" : "light";
  const member = { id: authorId, login: "anna", firstName: "Анна" };
  const author = { userId: authorId, login: member.login, firstName: member.firstName };
  const message = {
    id: photoMessageId, chatId, projectId, imageId: photoId, imageName: "Гостиная.png",
    body: "Первый вариант гостиной", author, createdAt: "2026-12-10T10:00:00Z", version: 1,
  };
  const uploadedPhoto = {
    ...message, id: "uploaded-message", imageId: "uploaded-photo", imageName: "План.png", body: "",
    createdAt: "2026-12-10T10:02:00Z",
  };
  const secondPhoto = { ...uploadedPhoto, id: "second-message", imageId: "second-photo", imageName: "Разрез.png", createdAt: "2026-12-10T10:03:00Z" };
  const sentPhotos: typeof uploadedPhoto[] = [];
  const view = { chatId, projectId, canSend: true, currentUserId: authorId, hasMore: false, nextCursor: null };
  let replySent = false;
  let pinned = false;
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === "/api/v1/me") return route.fulfill({ json: member });
    if (url.pathname === "/api/v1/settings") return route.fulfill({ json: { theme } });
    if (url.pathname.endsWith("/read")) return route.fulfill({ status: 204 });
    if (url.pathname === "/api/v1/notifications") return route.fulfill({ json: {
      items: [{ id: "notification-1", title: "Новый ответ на фото", body: "Визуализации", href: `${uri}?photo=${photoId}`, createdAt: message.createdAt, readAt: null }],
      unreadCount: 1,
    } });
    if (url.pathname === "/api/v1/release-notes") return route.fulfill({ json: [] });
    if (url.pathname.startsWith("/api/v1/chat-images/")) return route.fulfill({ contentType: "image/png", body: png });
    if (url.pathname === `/api/v1/projects/${projectId}`) return route.fulfill({ json: { id: projectId, name: "Квартира", status: "active" } });
    if (url.pathname === `/api/v1/projects/${projectId}/chats`) return route.fulfill({ json: {
      canCreate: false, items: [{ id: chatId, projectId, name: "Визуализации", kind: "project", memberCount: 2, unreadCount: 0 }],
    } });
    if (url.pathname === `${endpoint}/messages/${message.id}/pin` && method === "PUT") {
      pinned = Boolean(route.request().postDataJSON().pinned);
      return route.fulfill({ status: 204 });
    }
    const reply = { ...view, id: "answer", body: "Согласовано", author, createdAt: "2026-12-10T10:01:00Z", version: 1 };
    if (url.pathname === `${endpoint}/messages` && method === "POST") {
      if (route.request().headers()["content-type"]?.startsWith("multipart/form-data;")) {
        const multipart = route.request().postDataBuffer();
        expect(multipart?.includes(png)).toBe(true);
        expect(multipart?.toString()).toContain('name="clientMessageId"');
        const uploaded = [uploadedPhoto, secondPhoto][sentPhotos.length];
        expect(multipart?.toString()).toContain(`filename="${uploaded.imageName}"`);
        sentPhotos.push(uploaded);
        return route.fulfill({ status: 201, json: uploaded });
      }
      expect(route.request().postDataJSON()).toMatchObject({ replyToImageId: photoId, body: reply.body });
      replySent = true;
      return route.fulfill({ status: 201, json: reply });
    }
    if (url.pathname === endpoint) {
      if (url.searchParams.get("photoThread") === photoId) return route.fulfill({ json: {
        ...view, threadPhoto: { id: photoId, name: message.imageName, caption: message.body, deleted: false }, messages: replySent ? [reply] : [],
      } });
      const row = { ...message, replyCount: replySent ? 1 : 0, pinnedAt: pinned ? message.createdAt : undefined, pinnedByUserId: pinned ? authorId : undefined };
      return route.fulfill({ json: {
        ...view, messages: url.searchParams.has("pinned") ? (pinned ? [row] : []) : [row, ...sentPhotos],
        latestPin: pinned ? row : undefined,
      } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(uri);
  await expect(page.getByRole("heading", { name: "Визуализации", exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expect(page.getByRole("button", { name: "Создать тему" })).toHaveCount(0);
  await page.getByRole("button", { name: "Закрепить", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Закреплено:/ })).toBeVisible();

  await page.getByRole("button", { name: /Уведомления, непрочитанных/ }).click();
  await page.getByRole("link", { name: /Новый ответ на фото/ }).click();
  await expect(page).toHaveURL(new RegExp(`photo=${photoId}`));
  const dialog = page.getByRole("dialog", { name: "Обсуждение фото" });
  await expect(dialog.getByText(message.body)).toBeVisible();
  await dialog.getByRole("textbox", { name: "Ответ на фото" }).fill("Согласовано");
  await dialog.getByRole("button", { name: "Ответить", exact: true }).click();
  await expect(dialog.getByText("Согласовано")).toBeVisible();
  const bounds = await dialog.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  const accessibility = await new AxeBuilder({ page }).include('[aria-label="Обсуждение фото"]').analyze();
  expect(accessibility.violations).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Обсудить · 1" })).toBeVisible();

  await page.getByLabel("Выбрать файлы фото").setInputFiles([uploadedPhoto, secondPhoto].map(({ imageName }) => ({ name: imageName, mimeType: "image/png", buffer: png })));
  await expect(page.getByRole("list", { name: "Прикреплённые фото" }).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "Отправить сообщение" }).click();
  await expect(page.getByRole("button", { name: `Открыть фото «${secondPhoto.imageName}»` })).toBeVisible();
  await page.getByRole("button", { name: `Открыть фото «${uploadedPhoto.imageName}»` }).click();
  const preview = page.getByRole("dialog", { name: "Просмотр фото" });
  await expect(preview.getByRole("img", { name: uploadedPhoto.imageName })).toBeVisible();
  await expect.poll(() => preview.getByRole("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
