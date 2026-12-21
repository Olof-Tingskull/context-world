"use client";
import { createContext, useContext } from "react";
import type { Me } from "./api";
import type { Chat, ProviderInfo } from "./chat";

export interface ChatShell {
  me: Me;
  chats: Chat[] | null;
  reloadChats: () => void;
  catalog: ProviderInfo[] | null;
}

export const ChatShellContext = createContext<ChatShell | null>(null);
export const useChatShell = () => useContext(ChatShellContext)!;
