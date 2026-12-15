import type { Metadata } from "next";

import { ProjectChatPage } from "@/features/accountProjects";

export const metadata: Metadata = { title: "Обсуждение проекта — личный кабинет" };

export default async function AccountProjectContextChatPage({ params, searchParams }: Readonly<{
  params: Promise<{ chatId: string; projectId: string }>;
  searchParams: Promise<{ photo?: string | string[] }>;
}>) {
  const { chatId, projectId } = await params;
  const { photo } = await searchParams;
  const photoId = typeof photo === "string" ? photo : undefined;
  return <ProjectChatPage chatId={chatId} key={`${projectId}:${chatId}:${photoId ?? ""}`} photoId={photoId} projectId={projectId} />;
}
