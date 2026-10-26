import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, type RenderHookOptions, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { http, HttpHandler } from "msw";
import { MemoryRouter } from "react-router-dom";
import { AuthProvider, useAuth } from "src/app/contexts/AuthContext.js";
import { CampaignSelectionProvider } from "src/app/contexts/CampaignSelectionContext.js";
import type { CampaignDTO, CampaignPartyMemberDTO } from "shared/DTO/campaigns/types.js";
import type { User } from "src/api/types.js";
import { json } from "./msw/handlers.js";
import { server } from "./msw/server.js";
import { initQueryClient } from "src/pages/SoundManager/services/AudioService/queryClient.js";

export interface ProviderOptions {
  /** Initial location for the MemoryRouter, for example `/compendium`. */
  route?: string;
  /** Stores a session token so API modules send `Authorization`. */
  sessionToken?: string;
  /**
   * Signs this user in: wraps the tree in the real `AuthProvider` and answers
   * `GET /api/auth/user-session` with them. Implies a session token. `useAuth()` is loading until
   * that request resolves, so wait for UI that depends on the user.
   */
  user?: User;
  /**
   * Mounts the shell's campaign selection for the signed-in user, as the router does, and answers
   * `GET /api/campaigns` with these campaigns. A sole campaign is selected.
   */
  campaigns?: CampaignDTO[];
  /** With `campaigns`: every campaign's party, as `GET /api/campaigns/:id/party` answers (default none). */
  party?: Record<number, CampaignPartyMemberDTO[]>;
}

export const testCampaign = (overrides: Partial<CampaignDTO> = {}): CampaignDTO => ({
  id: 1,
  name: "Test campaign",
  description: "",
  driveUrl: null,
  archived: false,
  ...overrides,
});

/**
 * The shell's campaign selection, for the signed-in user once there is one. Unlike `router.tsx` it is
 * mounted at once and not keyed by account, so a page under test renders during sign-in and stays
 * mounted across an account switch, and its own account-scope guards are what the test sees.
 */
const CampaignSelection = ({ children }: { children: ReactNode }) => {
  const { currentUser } = useAuth();
  return <CampaignSelectionProvider userId={currentUser?.id ?? 0}>{children}</CampaignSelectionProvider>;
};

export const testUser = (overrides: Partial<User> = {}): User => ({
  id: 1,
  username: "gm",
  isGm: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastLogin: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

/** A client with the app's caching rules (`staleTime: Infinity`) and no retries. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false },
      mutations: { retry: false },
    },
  });
}

function makeWrapper({ route = "/", sessionToken, user, campaigns, party = {} }: ProviderOptions) {
  const token = sessionToken ?? (user ? "test-session-token" : undefined);
  if (token) localStorage.setItem("sessionToken", token);
  if (user) {
    server.use(
      http.get("/api/auth/user-session", () =>
        json({ user, session: { token: token ?? "", createdAt: user.createdAt, expiresAt: "2999-01-01T00:00:00.000Z" } })
      )
    );
  }
  if (campaigns) {
    // Defaults only: a test that already serves one of these keeps its own handler.
    const served = new Set(server.listHandlers().map(handler => (handler instanceof HttpHandler ? String(handler.info.path) : "")));
    const defaults = [
      http.get("/api/campaigns", () => json({ campaigns })),
      http.get("/api/campaigns/:id/party", ({ params }) => json({ party: party[Number(params.id)] ?? [] })),
    ].filter(handler => !served.has(String(handler.info.path)));
    if (defaults.length > 0) server.use(...defaults);
  }
  const queryClient = createTestQueryClient();
  // The audio service reads the cache through a module-level client; point it at this one.
  initQueryClient(queryClient);
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        {user ? (
          <AuthProvider>{campaigns ? <CampaignSelection>{children}</CampaignSelection> : children}</AuthProvider>
        ) : children}
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { queryClient, Wrapper };
}

export function renderWithProviders(ui: ReactElement, options: ProviderOptions & Omit<RenderOptions, "wrapper"> = {}) {
  const { route, sessionToken, user, campaigns, party, ...renderOptions } = options;
  const { queryClient, Wrapper } = makeWrapper({ route, sessionToken, user, campaigns, party });
  return { queryClient, ...render(ui, { wrapper: Wrapper, ...renderOptions }) };
}

export function renderHookWithProviders<Result, Props>(
  hook: (props: Props) => Result,
  options: ProviderOptions & Omit<RenderHookOptions<Props>, "wrapper"> = {}
) {
  const { route, sessionToken, user, campaigns, party, ...hookOptions } = options;
  const { queryClient, Wrapper } = makeWrapper({ route, sessionToken, user, campaigns, party });
  return { queryClient, ...renderHook(hook, { wrapper: Wrapper, ...hookOptions }) };
}
