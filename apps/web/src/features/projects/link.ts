import { toast } from "sonner";

export async function copyText(text: string, done: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error("The browser did not allow copying");
  }
}

export const copyProjectLink = (projectId: string): Promise<void> =>
  copyText(`${window.location.origin}/projects/${projectId}`, "Link copied");
