import { useState, useEffect, useRef } from "react";
import { Toaster, toast } from "sonner";
import { NavRail, type Route } from "@/components/NavRail";
import { useAppearance } from "@/hooks/useAppearance";
import { TopBar } from "@/components/TopBar";
import { ProductTour } from "@/components/ProductTour";
import { WhatsNewDialog } from "@/components/WhatsNewDialog";
import { ConflictDialog } from "@/components/ConflictDialog";
import { AnalyticsConsent } from "@/components/AnalyticsConsent";
import { Login } from "@/routes/auth/Login";
import { SignUp } from "@/routes/auth/SignUp";
import { RequestsRoute } from "@/routes/requests";
import { EnvironmentsRoute } from "@/routes/environments";
import { HistoryRoute } from "@/routes/history";
import { TestsRoute } from "@/routes/tests";
import { SettingsRoute } from "@/routes/settings";
import { CompareRoute } from "@/routes/compare";
import { WebSocketRoute } from "@/routes/websocket";
import { SseRoute } from "@/routes/sse";
import { LoadTestRoute } from "@/routes/loadtest";
import { MockRoute } from "@/routes/mock";
import { GrpcRoute } from "@/routes/grpc";
import { GitHubModal } from "@/routes/github";
import { supabase } from "@/lib/supabase";
import { useUserStore } from "@/stores/user";
import { useSettingsStore } from "@/stores/settings";
import { loadSession, saveSession, clearSessionDb, pruneHistory } from "@/lib/tauri";
import { initCrashReporting, trackEvent, flushEvents } from "@/lib/analytics";
import { checkForUpdates, installAndRestart, type Update } from "@/lib/updater";
import { syncOnLogin, stopSettingsSync, stopEnvironmentsSync } from "@/lib/sync";
import { useNavStore } from "@/stores/nav";
import { stopWorkspaces } from "@/lib/workspaceSync";
import { JoinWorkspaceDialog } from "@/components/workspaces/JoinWorkspaceDialog";
import { isLocalMode, setLocalMode } from "@/lib/localMode";
import { initDeepLinks } from "@/lib/deepLink";

type AuthScreen = "loading" | "login" | "signup" | "app";

function AppShell({ update }: { update: Update | null }) {
  const [route, setRoute] = useState<Route>("requests");
  const [githubOpen, setGithubOpen] = useState(false);
  const tourSeen = useSettingsStore(s => s.tourSeen);
  const [showTour, setShowTour] = useState(() => !useSettingsStore.getState().tourSeen);
  useAppearance();

  function handleNavigate(r: Route) {
    if (r === "github") { setGithubOpen(true); return; }
    setRoute(r);
  }

  const { pendingRoute, clearPending } = useNavStore();
  useEffect(() => {
    if (pendingRoute) { setRoute(pendingRoute); clearPending(); }
  }, [pendingRoute, clearPending]);

  // Apply the history retention setting once per launch
  useEffect(() => {
    const days = useSettingsStore.getState().historyRetentionDays;
    if (days > 0) pruneHistory(days).catch(() => { /* no bloquea el arranque */ });
  }, []);

  // Qué partes de Flux se usan de verdad. Medirlo aquí y no en cada ruta cubre
  // gRPC, SSE, WebSocket, load test y mock de una vez, y evita que añadir una
  // ruta nueva signifique acordarse de instrumentarla.
  useEffect(() => {
    trackEvent("route_view", { route });
  }, [route]);

  // La comprobación se hace en App, también desde el login; aquí solo se avisa.
  useEffect(() => {
    if (!update) return;
    toast(`v${update.version} available`, {
      description: update.body ?? "A new version of Flux is ready.",
      action: {
        label: "Update & Restart",
        onClick: () => {
          // Cuánta gente acepta actualizar frente a cuánta lo ignora: sin
          // esto no hay forma de saber si una release llega a la base.
          trackEvent("update_installed", { to: update.version });
          void flushEvents(true); // la app se reinicia justo después
          installAndRestart(update);
        },
      },
      duration: Infinity,
    });
  }, [update]);

  // Re-open tour when tourSeen is reset to false (e.g. "Launch Tour" from Settings)
  useEffect(() => {
    if (!tourSeen) setShowTour(true);
  }, [tourSeen]);

  // Navigate to requests so all tour targets are in the DOM
  useEffect(() => {
    if (showTour) setRoute("requests");
  }, [showTour]);

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: "var(--color-bg)" }}>
      <Toaster
        theme="dark"
        position="bottom-right"
        toastOptions={{
          style: { background: "#1A1A1A", border: "1px solid #27272A", color: "#FFFFFF" },
        }}
      />
      <TopBar onNavigate={handleNavigate} />
      <div className="flex flex-1 overflow-hidden">
        <NavRail active={route} onChange={handleNavigate} />
        <main className="flex flex-1 overflow-hidden">
          {route === "requests"     && <RequestsRoute />}
          {route === "collections"  && <RequestsRoute />}
          {route === "environments" && <EnvironmentsRoute />}
          {route === "tests"        && <TestsRoute />}
          {route === "history"      && <HistoryRoute />}
          {route === "compare"      && <CompareRoute />}
          {route === "websocket"    && <WebSocketRoute />}
          {route === "sse"          && <SseRoute />}
          {route === "loadtest"     && <LoadTestRoute />}
          {route === "mock"         && <MockRoute />}
          {route === "grpc"         && <GrpcRoute />}
          {route === "settings"     && <SettingsRoute />}
        </main>
      </div>
      <GitHubModal open={githubOpen} onClose={() => setGithubOpen(false)} />
      <ProductTour open={showTour} onDone={() => setShowTour(false)} />
      {!showTour && <WhatsNewDialog onNavigate={setRoute} />}
      {!showTour && <AnalyticsConsent />}
      <JoinWorkspaceDialog />
      <ConflictDialog />
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState<AuthScreen>("loading");
  /**
   * `app_open` se dispara al arrancar, antes de saber si hay sesion, asi que no
   * dice donde acabo el usuario. `app_ready` se manda una sola vez cuando la
   * pantalla ya esta decidida, y con eso se puede separar cuanta gente entra con
   * cuenta, cuanta sin ella, y cuanta se queda en el login.
   */
  const readyReported = useRef(false);
  const { setSession, clearSession } = useUserStore();
  const [update, setUpdate] = useState<Update | null>(null);

  // Se comprueba aquí y no en AppShell para que cuente también quien se queda
  // en la pantalla de login: cada comprobación es la señal de instalaciones
  // activas, y antes esas aperturas no se veían. 4 s después de arrancar para
  // no competir con la carga inicial.
  useEffect(() => {
    const t = setTimeout(async () => {
      setUpdate(await checkForUpdates());
    }, 4000);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (screen === "loading" || readyReported.current) return;
    readyReported.current = true;
    trackEvent("app_ready", {
      mode: screen === "app" ? (isLocalMode() ? "local" : "account") : "signin",
    });
  }, [screen]);

  useEffect(() => {
    initCrashReporting();
    // Aqui y no en AppShell: un link que arranca Flux en la pantalla de login
    // tiene que quedar esperando hasta que la barra lateral exista.
    void initDeepLinks();
    trackEvent("app_open");

    async function restoreSession() {
      const { rememberMe } = useSettingsStore.getState();

      // Quien eligio usar Flux sin cuenta entra directo. Se comprueba antes que
      // nada: no hay sesion que restaurar ni servidor al que preguntar.
      if (isLocalMode()) {
        setScreen("app");
        return;
      }

      // If "remember me" is off, always start at login. No session restore
      if (!rememberMe) {
        await clearSessionDb().catch(() => {});
        await supabase.auth.signOut({ scope: "local" }).catch(() => {});
        setScreen("login");
        return;
      }

      // 1. Check if Supabase already has a valid session (from its own storage)
      const { data: { session } } = await supabase.auth.getSession();
      if (session) {
        setSession(session);
        syncOnLogin(session.user.id).catch(() => {});
        setScreen("app");
        return;
      }

      // 2. Fallback: try SQLite local backup
      try {
        const row = await loadSession();
        if (row) {
          const { data, error } = await supabase.auth.setSession({
            access_token: row.accessToken,
            refresh_token: row.refreshToken ?? "",
          });
          if (!error && data.session) {
            setSession(data.session);
            await saveSession({
              accessToken: data.session.access_token,
              refreshToken: data.session.refresh_token,
              expiresAt: data.session.expires_at,
              userId: data.session.user.id,
              userEmail: data.session.user.email,
              userName: data.session.user.user_metadata?.full_name,
              userAvatar: data.session.user.user_metadata?.avatar_url,
            });
            syncOnLogin(data.session.user.id).catch(() => {});
            setScreen("app");
            return;
          }
          // Token expired and couldn't refresh. Clear backup
          await clearSessionDb();
        }
      } catch {
        // SQLite not ready yet (first launch), continue to login
      }

      setScreen("login");
    }

    restoreSession();

    // Lock on sleep: sign out when waking from a long absence (>2 min)
    let hiddenAt: number | null = null;
    function handleVisibility() {
      if (document.hidden) {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null) {
        const awayMs = Date.now() - hiddenAt;
        hiddenAt = null;
        // En modo local no hay sesion que cerrar, y cerrarla mandaria al muro
        // de login a alguien que eligio no tener cuenta.
        if (!isLocalMode() && useSettingsStore.getState().lockOnSleep && awayMs > 120_000) {
          supabase.auth.signOut();
        }
      }
    }
    document.addEventListener("visibilitychange", handleVisibility);

    // Listen for auth state changes (token refresh, logout)
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === "SIGNED_OUT") {
        stopSettingsSync();
        stopEnvironmentsSync();
        stopWorkspaces();
        clearSession();
        await clearSessionDb();
        setScreen("login");
      } else if (session && (event === "TOKEN_REFRESHED" || event === "SIGNED_IN")) {
        setSession(session);
        if (event === "SIGNED_IN") {
          // Ya hay cuenta: la proxima vez se restaura la sesion, no el modo local.
          setLocalMode(false);
          syncOnLogin(session.user.id).catch(() => {});
        }
        if (useSettingsStore.getState().rememberMe) {
          await saveSession({
            accessToken: session.access_token,
            refreshToken: session.refresh_token,
            expiresAt: session.expires_at,
            userId: session.user.id,
            userEmail: session.user.email,
            userName: session.user.user_metadata?.full_name,
            userAvatar: session.user.user_metadata?.avatar_url,
          });
        }
      }
    });

    return () => {
      subscription.unsubscribe();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  if (screen === "loading") {
    return (
      <div className="flex items-center justify-center w-full h-full" style={{ background: "#0A0A0A" }}>
        <div className="w-6 h-6 rounded-full border-2 border-[#A855F7] border-t-transparent animate-spin" />
      </div>
    );
  }

  if (screen === "login") {
    return (
      <div className="h-full w-full">
        <Login
          onLogin={() => setScreen("app")}
          onGoSignUp={() => setScreen("signup")}
          onUseLocally={() => { setLocalMode(true); setScreen("app"); }}
        />
      </div>
    );
  }

  if (screen === "signup") {
    return (
      <div className="h-full w-full">
        <SignUp onSignUp={() => setScreen("app")} onGoLogin={() => setScreen("login")} />
      </div>
    );
  }

  return <AppShell update={update} />;
}
