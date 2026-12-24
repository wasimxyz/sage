import "./dispose-shim";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { chatRelayBridge } from "@/bridge";
import App from "@/components/app";
import { preloadChatLayout } from "@/components/chat-layout-loader";
import { installChatRelay } from "@/lib/chat/chat-relay";
import "./index.css";

// `make dev` reaches Chat through the Vite proxy instead.
if (!import.meta.env.DEV) {
  installChatRelay(chatRelayBridge);
}

// Sage opens on a new chat. Chat's module starts loading now, beside the
// lock and setup checks, so it is here when the app first draws and Chat
// shows without a spinner.
preloadChatLayout().catch(() => undefined);

const rootElement = document.querySelector("#root");
if (!rootElement) {
  throw new Error("Could not find the root element.");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
