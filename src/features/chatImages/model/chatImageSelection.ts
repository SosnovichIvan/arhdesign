import { isChatImageFile } from "../api/chatImages";

export type ChatImageUpload = { file: File; key: string };

export function prepareChatImageSelection(files: FileList | null) {
  const uploads: ChatImageUpload[] = [];
  const rejected: string[] = [];
  for (const file of Array.from(files ?? [])) {
    if (isChatImageFile(file)) uploads.push({ file, key: crypto.randomUUID() });
    else rejected.push(file.name);
  }
  return { uploads, rejected };
}
