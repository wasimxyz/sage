/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Chat's address in a packaged build. `make package-local` sets it. */
  readonly VITE_SAGE_CHAT_ORIGIN?: string;
}
