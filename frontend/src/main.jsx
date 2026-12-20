import React, { lazy, Suspense, useCallback, useEffect, useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Bell, BookOpen, Calendar, ChevronDown, CircleHelp, LifeBuoy, LogOut, Menu, Newspaper, PanelLeftClose, PanelLeftOpen, Plus, Settings as SettingsIcon, Sparkles, UserRound } from "lucide-react";
import "./styles.css";
import "./styles/topnav.css";
import "./styles/landing.css";
import "./styles/legal.css";
import "./styles/auth.css";
import "./styles/directory.css";
import "./styles/settings.css";
// Por último de propósito: é a camada que define o layout do shell autenticado.
import "./styles/appshell.css";
import "./styles/catalog-v2.css";
// Ajustes responsivos específicos das telas internas; carregado por último para
// manter a adaptação de cada módulo coesa sem aumentar o CSS legado global.
import "./styles/operations-responsive.css";
// Última camada: invariantes responsivas compartilhadas por todo o produto.
import "./styles/responsive.css";
import { Sidebar } from "./components/layout/Sidebar";
import { Loading } from "./components/common/Feedback";
import { ConnectionStatus } from "./components/common/ConnectionStatus";
import { AppErrorBoundary } from "./components/common/AppErrorBoundary";
import { asArray, asNumber } from "./lib/utils";
import { ACCESS_SESSION_ENDED_EVENT, API_ORIGIN, apiFetch,
  clearAccessSession, readStoredSession,
  storeAccessSession,
} from "./lib/api";
import { queryClient } from "./lib/queryClient";
import { installGlobalErrorReporting } from "./lib/errorReporter";
import { canAccessPage, defaultPageForRole, pageTitle, resolveAccessiblePage } from "./lib/permissions";
import { roleLabel } from "./features/shared/helpers";
import { applyUiTheme, readUiTheme, saveUiTheme } from "./lib/uiTheme";
import { appPathForPage, isAppPath, pageForAppPath } from "./lib/appRoutes";
import { appPageById, publicPageForPath } from "./lib/appPages";

if (typeof __AURA_BUILD__ !== "undefined") {
  console.info("Aura Clinic", __AURA_BUILD__);
}

const AlertsPopup = lazy(() => import("./features/dashboard/Dashboard").then((m) => ({ default: m.AlertsPopup })));

function App() {
  const [sessionMessage, setSessionMessage] = useState("");
  const [session, setSession] = useState(readStoredSession);
  const [page, setPage] = useState(() => pageForAppPath() || "dashboard");
  const [agendaTarget, setAgendaTarget] = useState(null);
  const [navigationTarget, setNavigationTarget] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Preferência de menu recolhido é por usuário e persiste entre sessões.
  const [navCollapsed, setNavCollapsed] = useState(() => {
    try { return localStorage.getItem("aura-nav-collapsed") === "true"; } catch { return false; }
  });
  function toggleNav() {
    // Em telas estreitas o menu é gaveta: o mesmo botão abre a gaveta.
    if (window.matchMedia("(max-width: 900px)").matches) return setSidebarOpen((open) => !open);
    setNavCollapsed((collapsed) => {
      const next = !collapsed;
      try { localStorage.setItem("aura-nav-collapsed", String(next)); } catch { /* storage indisponível */ }
      return next;
    });
  }
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [quickCreate, setQuickCreate] = useState({ page: "", signal: 0 });
  const [alertsData, setAlertsData] = useState({ count: 0, items: [] });
  const [alertsLoading, setAlertsLoading] = useState(false);
  // Identidade da clínica logada (nome + logo), para o app exibir a marca do
  // tenant atual em vez de "Aura" fixo. Vem de GET /api/store-identity.
  const [identity, setIdentity] = useState(null);
  // Assinatura (plano/features/dias de trial) e catálogo de planos — para o
  // gating por plano, o banner de trial e a tela "Meu plano".
  const [subscription, setSubscription] = useState(null);
  const [plans, setPlans] = useState([]);
  const [uiTheme, setUiTheme] = useState(() => readUiTheme(session?.user?.id));

  // Verificação de autenticação administrativa
  const isAdminAuthenticated = Boolean(session?.user?.id);
  const planFeatures = Array.isArray(subscription?.features) ? subscription.features : [];
  const trialDays = subscription?.status === "trial_active" ? Number(subscription?.days_left ?? 0) : null;
  const subscriptionInactive = !!subscription && subscription.access_active === false;
  const subscriptionInGrace = subscription?.status === "overdue" && subscription?.access_active !== false;

  // Monta a URL do logo do tenant (arquivos em /uploads são servidos pelo backend).
  const brandLogoUrl = identity?.logo_url
    ? identity.logo_url.startsWith("/uploads") ? `${API_ORIGIN}${identity.logo_url}` : identity.logo_url
    : "";
  const brandName = identity?.store_name || "Aura Clinic Piercing";
  
  // Verificar pathname atual (para renderizar apenas login em /login)
  const currentPathname = window.location.pathname;
  const publicRoute = publicPageForPath(currentPathname);
  const isLoginPath = publicRoute?.id === "login";
  const isPublicCatalog = publicRoute?.id === "public-catalog";
  const isPublicBooking = publicRoute?.id === "public-booking";
  const isPublicCheckout = publicRoute?.id === "public-checkout";
  const isSignup = publicRoute?.id === "signup";
  const isAbout = publicRoute?.id === "about";
  const isPlansPage = publicRoute?.id === "plans";
  const isNewsPage = publicRoute?.id === "news";
  const legalDocumentKey = publicRoute?.documentKey || null;
  const isLegalPage = Boolean(legalDocumentKey);
  const isPlatform = publicRoute?.id === "platform";
  const isPublicTerm = ["public-term","public-tattoo"].includes(publicRoute?.id);
  const isInternalApp = isAppPath(currentPathname);
  // Landing de marketing: raiz "/" sem sessão. Com sessão, "/" é o app.
  const isLanding = publicRoute?.id === "landing";
  
  const normalizedSession = session?.user ? session : session ? { user: session } : null;

  useEffect(() => {
    setUiTheme(applyUiTheme(readUiTheme(normalizedSession?.user?.id)));
  }, [normalizedSession?.user?.id]);

  useEffect(() => {
    const syncStoredSession = (event) => {
      if (event.type === ACCESS_SESSION_ENDED_EVENT)
        setSessionMessage("Sua sessão expirou ou foi encerrada. Entre novamente para continuar.");
      setSession(readStoredSession());
    };
    window.addEventListener(ACCESS_SESSION_ENDED_EVENT, syncStoredSession);
    window.addEventListener("storage", syncStoredSession);
    return () => {
      window.removeEventListener(ACCESS_SESSION_ENDED_EVENT, syncStoredSession);
      window.removeEventListener("storage", syncStoredSession);
    };
  }, []);

  function changeUiTheme(nextTheme) {
    setUiTheme(saveUiTheme(normalizedSession?.user?.id, nextTheme));
  }

  function changeNavCollapsed(next) {
    setNavCollapsed(next);
    try { localStorage.setItem("aura-nav-collapsed", String(next)); } catch { /* storage indisponível */ }
  }

  function changeUser(nextUser, nextToken) {
    const nextSession = {
      ...normalizedSession,
      ...(nextToken ? { token: nextToken } : {}),
      user: { ...normalizedSession.user, ...nextUser }
    };
    try {
      storeAccessSession(nextSession); } catch { /* sessão atual segue em memória */ }
    setSession(nextSession);
  }

  function handleLogout() {
    // Revoga também o refresh HttpOnly da sessão ativa. A limpeza local
    // continua imediata, então o usuário não espera a rede para sair.
    void apiFetch("/auth/logout", { method: "POST" }).catch(() => {});
    clearAccessSession();
    localStorage.removeItem("aura-admin-authenticated");
    setSession(null);
  }

  async function openAlerts() {
    setAlertsOpen(true);
    setAlertsLoading(true);
    try {
      const response = await apiFetch("/alerts");
      const payload = await response.json().catch(() => ({}));
      setAlertsData(response.ok ? {
        count: asNumber(payload?.count),
        items: asArray(payload?.items)
      } : { count: 0, items: [] });
    } catch (error) {
      console.error("Não foi possível carregar os alertas:", error);
      setAlertsData({ count: 0, items: [] });
    } finally {
      setAlertsLoading(false);
    }
  }

  // O selo do sino precisa chegar antes do clique. Carregamos os alertas ao
  // entrar no painel e mantemos a mesma carga para a central quando ela abre.
  useEffect(() => {
    if (!isAdminAuthenticated || isPlatform || normalizedSession?.user?.role === "tattoo") {
      setAlertsData({ count: 0, items: [] });
      return undefined;
    }
    let active = true;
    (async () => {
      try {
        const response = await apiFetch("/alerts");
        const payload = await response.json().catch(() => ({}));
        if (active) setAlertsData(response.ok ? {
          count: asNumber(payload?.count),
          items: asArray(payload?.items)
        } : { count: 0, items: [] });
      } catch {
        if (active) setAlertsData({ count: 0, items: [] });
      }
    })();
    return () => { active = false; };
  }, [isAdminAuthenticated, isPlatform, normalizedSession?.user?.id, normalizedSession?.user?.role]);

  const navigate = useCallback((nextPage, { replace = false, target = null } = {}) => {
    const destination = appPathForPage(nextPage);
    if (window.location.pathname !== destination) {
      window.history[replace ? "replaceState" : "pushState"]({ auraPage: nextPage }, "", destination);
    }
    setNavigationTarget(target);
    setPage(nextPage);
  }, []);

  const openQuickCreate = useCallback((nextPage) => {
    setQuickCreate({ page: nextPage, signal: Date.now() });
    navigate(nextPage);
  }, [navigate]);

  useEffect(() => {
    const onPopState = () => {
      const nextPage = pageForAppPath();
      if (nextPage) setPage(nextPage);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!normalizedSession) return;
    // Enquanto a assinatura ainda carrega, não expulsamos o usuário da rota:
    // isso evita um redirecionamento falso causado pelo array inicial vazio.
    const destination = resolveAccessiblePage(normalizedSession.user, page, planFeatures, subscription !== null);
    if (destination === page) return;
    navigate(destination, { replace: true });
  }, [normalizedSession, navigate, page, subscription]);

  // Sessões antigas ainda podiam cair em `/`; quem abre um deep link inválido
  // também recebe uma tela válida, sem criar uma entrada extra no histórico.
  useEffect(() => {
    if (!normalizedSession || (!isLanding && !isInternalApp)) return;
    const accessiblePage = resolveAccessiblePage(normalizedSession.user, page, planFeatures, subscription !== null);
    const pageDaUrl = pageForAppPath();
    const canonicalPath = appPathForPage(accessiblePage);
    if (!pageDaUrl || pageDaUrl !== accessiblePage || window.location.pathname !== canonicalPath) navigate(accessiblePage, { replace: true });
  }, [isInternalApp, isLanding, navigate, normalizedSession, page, subscription]);

  // Carrega identidade (nome/logo) + assinatura (plano/trial) + catálogo de
  // planos da clínica logada. Reutilizável para recarregar após troca de plano.
  const loadStoreIdentity = React.useCallback(async () => {
    try {
      const response = await apiFetch("/store-identity");
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) return;
      setIdentity(payload.identity || null);
      setSubscription(payload.subscription || null);
      setPlans(Array.isArray(payload.plans) ? payload.plans : []);
    } catch { /* mantém fallback "Aura" */ }
  }, []);

  useEffect(() => {
    if (!isAdminAuthenticated) {
      setIdentity(null);
      setSubscription(null);
      return;
    }
    loadStoreIdentity();
  }, [isAdminAuthenticated, loadStoreIdentity]);

  // Se está em /login mas já autenticado, redirecionar para home
  useEffect(() => {
    if (isLoginPath && isAdminAuthenticated) {
      window.location.href = appPathForPage(defaultPageForRole(normalizedSession?.user));
    }
  }, [isLoginPath, isAdminAuthenticated, normalizedSession?.user]);

  // Se não tem sessão e não está em rota pública (nem na landing "/"),
  // redireciona para login.
  useEffect(() => {
    if (!normalizedSession && !isLanding && !isAbout && !isPlansPage && !isNewsPage && !isPublicCatalog && !isPublicBooking && !isPublicCheckout && !isSignup && !isPlatform && !isLegalPage && !isPublicTerm && !isLoginPath) {
      window.location.href = "/login";
    }
  }, [normalizedSession, isLanding, isAbout, isPlansPage, isNewsPage, isPublicCatalog, isPublicBooking, isPublicCheckout, isSignup, isPlatform, isLegalPage, isPublicTerm, isLoginPath]);

  // Landing pública na raiz "/" quando não há sessão.
  if (isLanding && !normalizedSession) {
    const LandingPage = publicRoute.component;
    return (
      <Suspense fallback={<Loading />}><LandingPage /></Suspense>
    );
  }
  if (isAbout) {
    const AboutPage = publicRoute.component;
    return (
      <Suspense fallback={<Loading />}><AboutPage /></Suspense>
    );
  }
  // Planos faz parte da landing. Mantemos a URL antiga apenas como atalho para
  // não quebrar links já compartilhados, sem sustentar uma tela separada.
  if (isPlansPage) {
    window.location.replace(publicRoute.redirect);
    return <Loading />;
  }

  // Se está em /login, renderizar APENAS login (sem app shell)
  if (isLoginPath) {
    const LoginPage = publicRoute.component;
    return (
      <Suspense fallback={<Loading />}><LoginPage
          sessionMessage={sessionMessage}
          onLogin={(next) => {
            setSessionMessage("");
            setSession(next);
          }} /></Suspense>
    );
  }

  // Rotas públicas: sempre acessíveis (carregadas sob demanda).
  // /catalogo SEM ?t=<slug> → diretório de clínicas (busca); com ?t → catálogo da clínica.
  if (isPublicCatalog) {
    const params = new URLSearchParams(window.location.search);
    const hasTenant = ["t", "tenant", "clinic"].some((key) => params.get(key));
    const CatalogPage = hasTenant ? publicRoute.component : appPageById("catalog-directory").component;
    return (
      <Suspense fallback={<Loading />}><CatalogPage /></Suspense>
    );
  }
  // /agendar SEM ?t=<slug> → diretório de clínicas com agendamento online;
  // com ?t → a agenda daquela clínica.
  if (isPublicBooking) {
    const params = new URLSearchParams(window.location.search);
    const hasTenant = ["t", "tenant", "clinic"].some((key) => params.get(key));
    const BookingPage = hasTenant ? publicRoute.component : appPageById("booking-directory").component;
    return (
      <Suspense fallback={<Loading />}><BookingPage /></Suspense>
    );
  }
  if (isPublicCheckout || isSignup || isPlatform || isNewsPage || legalDocumentKey || isPublicTerm) {
    const PublicPage = publicRoute.component;
    return (
      <Suspense fallback={<Loading />}><PublicPage {...(legalDocumentKey ? { documentKey: legalDocumentKey } : {})} /></Suspense>
    );
  }
  
  // Se não tem sessão, renderizar nada (useEffect acima vai redirecionar)
  if (!normalizedSession) {
    return null;
  }
  
  const activePage = resolveAccessiblePage(normalizedSession.user, page, planFeatures, subscription !== null);
  const openProfessionalPlan = canAccessPage(normalizedSession.user, "meu-plano")
    ? () => navigate("meu-plano")
    : undefined;
  const ActivePage = appPageById(activePage)?.component;
  const activePageProps = {
    tattoo: { user: normalizedSession.user },
    dashboard: { user: normalizedSession.user, setPage: navigate },
    agenda: { initialScreen: agendaTarget ? "settings" : "agenda", initialSettingsTab: agendaTarget, navigationTarget, onSettingsClosed: () => setAgendaTarget(null), features: planFeatures, onUpgrade: openProfessionalPlan, createSignal: quickCreate.page === "agenda" ? quickCreate.signal : 0 },
    services: { onNavigate: navigate },
    onboarding: { onNavigate: navigate, onOpenAgendaSettings: (tab) => { setAgendaTarget(tab); navigate("agenda"); } },
    products: { area: "produtos" },
    inventory: { area: "produtos", initialTab: navigationTarget || "todos" },
    catalog: { area: "catalogo", onNavigate: navigate },
    "catalog-categories": { onNavigate: navigate },
    "catalog-campaigns": { onNavigate: navigate },
    "catalog-customization": { initialSection: navigationTarget || "layout" },
    "catalog-banners": { initialSection: "banners", onNavigate: navigate },
    communications: { initialTab: navigationTarget || "service" },
    "client-center": { onNavigate: navigate, createSignal: quickCreate.page === "client-center" ? quickCreate.signal : 0 },
    sales: { features: planFeatures, onUpgrade: openProfessionalPlan, initialView: navigationTarget || "historico", createSignal: quickCreate.page === "sales" ? quickCreate.signal : 0 },
    purchases: { onNavigate: navigate, createSignal: quickCreate.page === "purchases" ? quickCreate.signal : 0 },
    receivables: { onNavigate: navigate, initialView: navigationTarget || "receivables", features: planFeatures, onUpgrade: openProfessionalPlan },
    commissions: { onNavigate: navigate, initialView: "comissoes", features: planFeatures, onUpgrade: openProfessionalPlan },
    payables: { onNavigate: navigate },
    suppliers: { registry: "suppliers" },
    "finance-categories": { registry: "categories" },
    "cost-centers": { registry: "centers" },
    clients: { onNavigate: navigate },
    terms: { onBack: () => navigate("client-center") },
    postcare: { onBack: () => navigate("client-center") },
    "meu-plano": { subscription, plans, onChanged: loadStoreIdentity },
    settings: { user: normalizedSession.user, theme: uiTheme, onThemeChange: changeUiTheme, navCollapsed, onNavCollapsedChange: changeNavCollapsed, onUserChanged: changeUser, onNavigate: navigate }
  }[activePage] || {};
  return (
    <div className={`app-shell ${navCollapsed ? "nav-collapsed" : ""}`}>
      <ConnectionStatus />
      {/* Sidebar apenas renderizado se autenticado */}
      {isAdminAuthenticated && (
        <Sidebar
          page={activePage}
          navigationTarget={navigationTarget}
          role={normalizedSession.user?.role}
          user={normalizedSession.user}
          brand={{ name: identity?.store_name || "", short: identity?.short_name || identity?.slogan || "", logoUrl: brandLogoUrl }}
          features={planFeatures}
          setPage={(next, target = null) => {
            const agendaSettingsTargets = ["configuracoes", "procedimentos", "profissionais", "horarios", "recursos", "bloqueios", "solicitacoes"];
            setAgendaTarget(next === "agenda" && agendaSettingsTargets.includes(target) ? target : null);
            navigate(next, { target });
            setSidebarOpen(false);
          }}
          open={sidebarOpen}
          collapsed={navCollapsed}
        />
      )}
      {isAdminAuthenticated && sidebarOpen && (
        <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
      )}

      <main className="main-content">
        <header className="topbar">
          <button
            className="icon-button nav-toggle"
            onClick={toggleNav}
            aria-label={navCollapsed ? "Expandir menu" : "Recolher menu"}
            aria-expanded={!navCollapsed}
            title={navCollapsed ? "Expandir menu" : "Recolher menu"}
          >
            <Menu size={20} className="nav-toggle-mobile" />
            {navCollapsed ? (
              <PanelLeftOpen size={20} className="nav-toggle-desk" />
            ) : (
              <PanelLeftClose size={20} className="nav-toggle-desk" />
            )}
          </button>
          {trialDays !== null && !subscriptionInactive && !subscriptionInGrace && activePage !== "meu-plano" && (
            <div className="topbar-trial-notice" title={`Teste grátis: ${trialDays} dia(s) restante(s).`}>
              <Sparkles size={14} aria-hidden="true" />
              <span className="topbar-trial-full">Teste grátis: <strong>{trialDays} dia(s)</strong> restante(s).</span>
              <span className="topbar-trial-compact">Teste <strong>{trialDays} {trialDays === 1 ? "dia" : "dias"}</strong></span>
            </div>
          )}
          <div className="topbar-page-context">
            <span>{brandName}</span>
            <strong>{activePage === "dashboard" ? "Visão geral" : pageTitle(activePage)}</strong>
          </div>
          <div className="topbar-actions">
            {activePage==="tattoo" ? <div id="tattoo-actions" className="topbar-actions" /> : normalizedSession.user?.role !== "tattoo" && <>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="primary-button" aria-label="Criar novo registro"><Plus size={17} /> Novo</DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="user-menu-popover" align="end" sideOffset={8}>
                  {canAccessPage(normalizedSession.user, "agenda", planFeatures) && (
                    <DropdownMenu.Item onSelect={() => openQuickCreate("agenda")}>Novo agendamento</DropdownMenu.Item>
                  )}
                  {canAccessPage(normalizedSession.user, "client-center", planFeatures) && (
                    <DropdownMenu.Item onSelect={() => openQuickCreate("client-center")}>Novo cliente</DropdownMenu.Item>
                  )}
                  {canAccessPage(normalizedSession.user, "sales", planFeatures) && (
                    <DropdownMenu.Item onSelect={() => openQuickCreate("sales")}>Nova venda</DropdownMenu.Item>
                  )}
                  {canAccessPage(normalizedSession.user, "purchases", planFeatures) && (
                    <DropdownMenu.Item onSelect={() => openQuickCreate("purchases")}>Nova compra</DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <button type="button" className="topbar-quick-action topbar-calendar-action" onClick={() => navigate("agenda")} aria-label="Abrir agenda" title="Agenda"><Calendar size={20} /></button>
            <button type="button" className="topbar-quick-action topbar-notification-action" aria-label="Central de atenção" title="Central de atenção" aria-haspopup="dialog" aria-expanded={alertsOpen} onClick={openAlerts}>
              <Bell size={20} />
              {asNumber(alertsData.count) > 0 && <span>{asNumber(alertsData.count)}</span>}
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="topbar-quick-action" aria-label="Abrir ajuda" title="Ajuda"><CircleHelp size={20} /></DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="user-menu-popover" align="end" sideOffset={8}>
                  <DropdownMenu.Item onSelect={() => navigate("manual")}><BookOpen size={16} /> Manual do usuário</DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => navigate("product-news")}><Newspaper size={16} /> Novidades</DropdownMenu.Item>
                  {canAccessPage(normalizedSession.user, "support") && (
                    <DropdownMenu.Item onSelect={() => navigate("support")}><LifeBuoy size={16} /> Suporte</DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            </>}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger className="user-chip" title="Abrir menu da conta" aria-label="Abrir menu da conta">
                <span className="user-avatar" aria-hidden="true"><UserRound size={18} /></span>
                <span className="user-chip-copy"><strong>{normalizedSession.user?.name || "Usuário"}</strong><small>{roleLabel(normalizedSession.user?.role)}</small></span>
                <ChevronDown size={16} aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="user-menu-popover" align="end" sideOffset={8}>
                  <DropdownMenu.Item onSelect={() => navigate("settings")}><SettingsIcon size={16} /> Configurações</DropdownMenu.Item>
                  {canAccessPage(normalizedSession.user, "meu-plano") && (
                    <DropdownMenu.Item onSelect={() => navigate("meu-plano")}><Sparkles size={16} /> Meu plano</DropdownMenu.Item>
                  )}
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item className="danger" onSelect={handleLogout}><LogOut size={16} /> Sair</DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </header>
        <Suspense fallback={null}>
          {alertsOpen && <AlertsPopup alerts={alertsData} loading={alertsLoading} onClose={() => setAlertsOpen(false)} onAction={(nextPage) => { setAlertsOpen(false); navigate(nextPage); }} />}
        </Suspense>
        {/* Único elemento com rolagem: o menu lateral e o topo ficam fixos. */}
        <div className="content-scroll">
        {(subscriptionInactive || subscriptionInGrace) && activePage !== "meu-plano" && (
          <div className={`plan-banner ${subscriptionInactive ? "danger" : "warn"}`}>
            <span>
              {subscriptionInactive
                ? subscription?.status === "suspended"
                  ? "Acesso bloqueado por pagamento pendente. Abra Meu plano para pagar e reativar."
                  : subscription?.status === "canceled"
                    ? "Sua recorrência foi cancelada. Abra Meu plano para contratar novamente."
                    : "Seu período de teste terminou. Escolha um plano para continuar usando todos os recursos."
                : subscriptionInGrace
                  ? `Pagamento pendente: ${Number(subscription?.grace_days_left || 0)} dia(s) de carência restante(s).`
                : `Teste grátis: ${trialDays} dia(s) restante(s).`}
            </span>
          </div>
        )}
        <Suspense fallback={<Loading />}>
          {ActivePage && <ActivePage key={activePage} {...activePageProps} />}
        </Suspense>
        </div>
      </main>
    </div>
  );
}

// Bloqueia indexação da tela de acesso restrito antes de qualquer render.
// Deliberadamente NÃO usamos robots.txt: aquele arquivo é público, então listar
// o caminho lá teria o efeito contrário — anunciaria a URL a quem procura.
// O ideal é o header X-Robots-Tag no nginx (vale sem JS); isto aqui é a rede de
// segurança para quando o header não estiver configurado.
if (window.location.pathname.startsWith("/plataforma")) {
  const robots = document.createElement("meta");
  robots.name = "robots";
  robots.content = "noindex, nofollow, noarchive, nosnippet";
  document.head.appendChild(robots);
  document.title = "Acesso restrito";
}

installGlobalErrorReporting();
const auraRoot = window.__auraReactRoot || createRoot(document.getElementById("root"));
window.__auraReactRoot = auraRoot;
// O provider envolve tudo (inclusive as rotas públicas): o cache é a camada de
// leitura do app inteiro.
auraRoot.render(
  <QueryClientProvider client={queryClient}>
    <AppErrorBoundary><App /></AppErrorBoundary>
  </QueryClientProvider>
);
