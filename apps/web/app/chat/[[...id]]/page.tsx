"use client";
import { useParams, useRouter } from "next/navigation";
import { Conversation } from "@/components/Conversation";
import { useChatShell } from "@/lib/chat-shell";

/** One conversation, or a new one at /chat. */
export default function ChatPage() {
  const router = useRouter();
  const chatId = useParams<{ id?: string[] }>().id?.[0] ?? null;
  return <Conversation {...useChatShell()} chatId={chatId} onChatId={(id) => router.replace(id ? `/chat/${id}` : "/chat")} />;
}
