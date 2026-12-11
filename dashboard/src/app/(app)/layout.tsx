import HiSchweber from "@/components/hi/hi-schweber";
import MadeBy from "@/components/made-by";
import Link from "next/link";
import { requireProfile, hasFeature } from "@/lib/auth";
import { signOut } from "@/lib/actions/auth";
import { t, type Locale } from "@/lib/i18n";
import type { FeatureKey } from "@/lib/types";
import { LayoutDashboard, Package, Building2, Users, LogOut, FilePlus, Palette, Warehouse, DollarSign, Landmark, RotateCcw, FileText, Settings, Truck, Globe2, Bot, Scissors, CalendarDays, HeartPulse, Wallet, Orbit, Megaphone, BrainCircuit } from "lucide-react";
import SidebarGroup from "./sidebar-group";
import ChatbotInboxBadge from "./chatbot-inbox-badge";
import ReservationsInStockBadge from "./reservations-in-stock-badge";
import LanguageSwitcher from "./language-switcher";
import { MobileSidebarWrapper } from "./mobile-sidebar";
import DesktopSidebar from "./desktop-sidebar";
import { cookies } from "next/headers";
import ChangePassword from "./change-password";
import TopProgress from "./top-progress";
import MyAvatarPicker from "./my-avatar-picker";
import { createServiceClient } from "@/lib/supabase/server";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireProfile();
  const locale = (profile.language ?? "de") as Locale;

  const has = (f: FeatureKey) => hasFeature(profile, f);

  // Aktive Avatar-Optionen für den Picker (nur für Nicht-Supplier — Supplier
  // sehen die Chatbot-Welt sowieso nicht und brauchen keinen Avatar).
  let activeAvatars: string[] = [];
  if (profile.role !== "supplier") {
    const svc = createServiceClient();
    const { data } = await svc
      .from("chatbot_avatars")
      .select("name")
      .eq("active", true)
      .order("name");
    activeAvatars = (data || []).map((a) => a.name);
  }

  const sidebarZu = (await cookies()).get("hv_sidebar_zu")?.value === "1"; // Name = SIDEBAR_COOKIE in desktop-sidebar.tsx

  const sidebarContent = (
    <>
      <div className="px-5 py-5 border-b border-neutral-200">
        <div className="text-base font-semibold text-neutral-900">Hairvenly</div>
        <div className="text-xs text-neutral-500">Lieferanten-Dashboard</div>
      </div>

      <nav className="p-3 space-y-1 text-sm">
        {/* 0) Startbildschirm (Cockpit) — alle außer Lieferanten */}
        {profile.role !== "supplier" && (
          <NavLink href="/start" icon={<LayoutDashboard size={16} />} label={t(locale, "nav.start")} />
        )}
        {/* Hi — Hairvenly Intelligence (KI mit Zugriff auf alle Bereiche), nur Admin */}
        {profile.role === "admin" && <NavLink href="/hi" icon={<BrainCircuit size={16} />} label="Hi · KI" />}
        {/* 1) Auslandsbestellungen + Neue Bestellung */}
        <NavLink href="/" icon={<Globe2 size={16} />} label={t(locale, "nav.overview")} />
        {profile.role === "supplier" && (
          <NavLink href="/orders" icon={<Package size={16} />} label={t(locale, "nav.orders")} />
        )}
        {profile.role !== "supplier" && (
          <>
            {has("wizard") && <NavLink href="/orders/wizard" icon={<FilePlus size={16} />} label={t(locale, "nav.wizard")} />}

            {/* 2) Produktlager · Preistabellen · Farbcodes */}
            {(has("stock") || has("prices") || has("catalog")) && (
              <div className="border-t border-neutral-200 my-2" />
            )}
            {has("stock") && (
              <SidebarGroup
                label={t(locale, "nav.stock")}
                icon={<Warehouse size={16} />}
                href="/stock"
                items={[
                  { href: "/stock", label: "Übersicht", exact: true },
                  { href: "/stock/uzbek", label: t(locale, "nav.stock.uzbek") },
                  { href: "/stock/russian", label: t(locale, "nav.stock.russian") },
                  {
                    href: "/stock/topseller",
                    label: t(locale, "nav.stock.topseller"),
                    children: [
                      { href: "/stock/topseller/uzbek", label: t(locale, "nav.stock.uzbek") },
                      { href: "/stock/topseller/russian", label: t(locale, "nav.stock.russian") },
                    ],
                  },
                  {
                    href: "/stock/zero",
                    label: t(locale, "nav.stock.zero"),
                    children: [
                      { href: "/stock/zero/uzbek", label: t(locale, "nav.stock.uzbek") },
                      { href: "/stock/zero/russian", label: t(locale, "nav.stock.russian") },
                    ],
                  },
                  {
                    href: "/stock/critical",
                    label: t(locale, "nav.stock.critical"),
                    children: [
                      { href: "/stock/critical/uzbek", label: t(locale, "nav.stock.uzbek") },
                      { href: "/stock/critical/russian", label: t(locale, "nav.stock.russian") },
                    ],
                  },
                  {
                    href: "/stock/transit",
                    label: t(locale, "nav.stock.transit"),
                    children: [
                      { href: "/stock/transit/uzbek", label: t(locale, "nav.stock.uzbek") },
                      { href: "/stock/transit/russian", label: t(locale, "nav.stock.russian") },
                    ],
                  },
                  { href: "/stock/deadstock", label: t(locale, "nav.stock.deadstock") },
                  { href: "/stock/sales", label: t(locale, "nav.stock.sales") },
                  { href: "/stock/preorders", label: t(locale, "nav.stock.preorders") },
                  {
                    href: "/stock/zubehoer",
                    label: t(locale, "nav.stock.zubehoer"),
                    children: [
                      { href: "/stock/zubehoer/extensions-zubehoer", label: t(locale, "nav.stock.zubehoer.extensions") },
                      { href: "/stock/zubehoer/blessed-haarpflege", label: t(locale, "nav.stock.zubehoer.blessed") },
                      { href: "/stock/zubehoer/sonstige-haarpflege", label: t(locale, "nav.stock.zubehoer.sonstige") },
                      { href: "/stock/zubehoer/teststraehnen", label: t(locale, "nav.stock.zubehoer.teststraehnen") },
                    ],
                  },
                ]}
              />
            )}
            {has("prices") && <NavLink href="/prices" icon={<DollarSign size={16} />} label={t(locale, "nav.prices")} />}
            {has("catalog") && <NavLink href="/catalog" icon={<Palette size={16} />} label={t(locale, "nav.catalog")} />}

            {/* 3) Zoll Schweiz */}
            {has("customs_ch") && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <NavLink
                  href="/customs-ch"
                  icon={<FileText size={16} />}
                  label={t(locale, "nav.customs_ch")}
                />
              </>
            )}

            {/* 4) Retouren · Versand */}
            {(has("returns") || has("shipping")) && (
              <div className="border-t border-neutral-200 my-2" />
            )}
            {has("returns") && (
              <SidebarGroup
                label={t(locale, "nav.returns")}
                icon={<RotateCcw size={16} />}
                href="/returns"
                items={[
                  { href: "/returns", label: t(locale, "nav.returns.list") },
                  { href: "/returns/analytics", label: t(locale, "nav.returns.analytics") },
                ]}
              />
            )}
            {has("shipping") && (
              <SidebarGroup
                label={t(locale, "nav.shipping")}
                icon={<Truck size={16} />}
                href="/pack"
                items={[
                  { href: "/pack", label: t(locale, "nav.shipping.list") },
                  { href: "/pack/scanner", label: t(locale, "nav.shipping.scanner") },
                  { href: "/pack/archive", label: t(locale, "nav.shipping.archive") },
                  { href: "/pack/stats", label: t(locale, "nav.shipping.stats") },
                  { href: "/pack/display", label: t(locale, "nav.shipping.display") },
                  { href: "/pack/kamera", label: t(locale, "nav.shipping.camera") },
                  // Zahlungseingänge (Vorkasse-Abgleich) gehört thematisch zu den
                  // Shopify-Bestellungen; nur für Finanz-berechtigte sichtbar (Seite
                  // selbst ist weiterhin requireFeature("finances")).
                  ...(has("finances")
                    ? [{ href: "/pack/zahlungen", label: t(locale, "nav.finances.payments") }]
                    : []),
                  ...(has("finances")
                    ? [{ href: "/pack/gewerbe", label: t(locale, "nav.shipping.gewerbe") }]
                    : []),
                  // Umsätze + geschätzte Namensherkunft: nur der echte Admin
                  ...(profile.role === "admin"
                    ? [{ href: "/pack/kunden", label: t(locale, "nav.shipping.customers") }]
                    : []),
                ]}
              />
            )}

            {has("salon") && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <SidebarGroup
                  label={t(locale, "nav.salon")}
                  icon={<Scissors size={16} />}
                  href="/salon-admin"
                  items={[
                    { href: "/salon-admin", label: t(locale, "nav.salon.overview"), exact: true },
                    { href: "/salon-admin/statistik", label: t(locale, "nav.salon.stats") },
                    { href: "/salon-admin/mitarbeiter", label: t(locale, "nav.salon.employees") },
                  ]}
                />
              </>
            )}

            {/* Einnahmen Laden & Salon — eigener Punkt, nur der echte Admin */}
            {profile.role === "admin" && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <NavLink href="/salon-admin/einnahmen" icon={<Wallet size={16} />} label={t(locale, "nav.income")} />
              </>
            )}

            {/* Mitarbeiter-Management — Urlaub + Krankheit */}
            {has("staff") && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <SidebarGroup
                  label={t(locale, "nav.staff")}
                  icon={<CalendarDays size={16} />}
                  href="/staff/vacation"
                  items={[
                    { href: "/staff/vacation", label: t(locale, "nav.staff.vacation") },
                    // Krankheitstage + Mitarbeiter-Stammdaten/Gehalt nur für den echten Admin
                    ...(profile.role === "admin"
                      ? [
                          { href: "/staff/sick", label: t(locale, "nav.staff.sick") },
                          { href: "/staff/members", label: t(locale, "nav.staff.members") },
                        ]
                      : []),
                  ]}
                />
              </>
            )}

            {/* 5) Chatbot — gruppiert */}
            {has("chatbot") && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <SidebarGroup
                  label="Chatbot"
                  icon={<Bot size={16} />}
                  href="/chatbot/inbox"
                  trailing={<ReservationsInStockBadge compact />}
                  items={[
                    { href: "/chatbot/inbox",         label: "Chat-Inbox", badge: <ChatbotInboxBadge /> },
                    { href: "/chatbot/stats",         label: "Statistik" },
                    { href: "/chatbot/lernen",        label: "Bot lernt" },
                    { href: "/chatbot/reservations",  label: "Reservierungen (Produkte)", badge: <ReservationsInStockBadge /> },
                    { href: "/chatbot/appointments",  label: "Termin-Anfragen" },
                    { href: "/chatbot/guardian",      label: "Wächter (Alerts)" },
                    { href: "/chatbot/follow-ups",    label: "Follow-Ups" },
                    { href: "/chatbot/insights",     label: "Insights" },
                    { href: "/chatbot/costs",        label: "Kosten" },
                    { href: "/chatbot/salon-prices", label: "Salon-Preise (Treatwell)" },
                    { href: "/chatbot/bot-settings", label: "Bot-Einstellungen" },
                    { href: "/chatbot",              label: "Wissensdatenbank", exact: true },
                    { href: "/chatbot/chat-wissen", label: "Chat-Wissen (3300)" },
                    { href: "/chatbot/strategies", label: "Strategien" },
                    { href: "/chatbot/word-filters", label: "Wortfilter (Auto-Lernen)" },
                    { href: "/chatbot/avatars",    label: "Avatars" },
                    { href: "/chatbot-test",       label: "Bot testen" },
                    { href: "/chatbot/training",   label: "Bot trainieren" },
                  ]}
                />
              </>
            )}

            {/* Marketing — Zahlen (marketing-analytics) + Team-Aufgaben (HALO), nur lesend, nur Admin */}
            {profile.role === "admin" && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <SidebarGroup
                  label={t(locale, "nav.marketing")}
                  icon={<Megaphone size={16} />}
                  href="/marketing"
                  items={[
                    { href: "/marketing", label: t(locale, "nav.marketing.overview"), exact: true },
                    { href: "/marketing/kennzahlen", label: t(locale, "nav.marketing.kpis") },
                    { href: "/marketing/aufgaben", label: t(locale, "nav.marketing.tasks") },
                    { href: "/marketing/aktionen", label: t(locale, "nav.marketing.actions") },
                  ]}
                />
              </>
            )}

            {/* Finanzen — bleibt erreichbar, aber gruppiert ans Ende vor den Bold-Separator */}
            {has("finances") && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <SidebarGroup
                  label={t(locale, "nav.finances")}
                  icon={<Landmark size={16} />}
                  href="/finances"
                  items={[
                    { href: "/finances", label: t(locale, "nav.finances.start"), exact: true },
                    { href: "/finances/overview", label: t(locale, "nav.finances.overview") },
                    { href: "/finances/bwa", label: t(locale, "nav.finances.bwa") },
                    { href: "/finances/prepayments", label: t(locale, "nav.finances.prepayments") },
                    { href: "/finances/bank", label: t(locale, "nav.finances.bank") },
                    { href: "/finances/liquiditaet", label: t(locale, "nav.finances.liquiditaet") },
                    { href: "/finances/steuertipps", label: t(locale, "nav.finances.steuertipps") },
                    { href: "/finances/z-bons", label: t(locale, "nav.finances.zbons") },
                    { href: "/finances/transfers", label: t(locale, "nav.finances.transfers") },
                  ]}
                />
                <NavLink href="/health" icon={<HeartPulse size={16} />} label={t(locale, "nav.health")} />
              </>
            )}

            {/* Hairvenly Welt — 3D-Prototyp mit Beispielzahlen, nur der echte Admin */}
            {profile.role === "admin" && (
              <>
                <div className="border-t border-neutral-200 my-2" />
                <NavLink href="/welt" icon={<Orbit size={16} />} label={t(locale, "nav.world")} />
              </>
            )}

            {/* 5) Bold-Separator + Einstellungen — nur fuer Admins */}
            {profile.role === "admin" && (
              <>
                <div className="border-t-2 border-neutral-300 my-3" />
                <SidebarGroup
                  label={t(locale, "nav.settings")}
                  icon={<Settings size={16} />}
                  items={[
                    { href: "/admin/suppliers", label: t(locale, "nav.suppliers") },
                    { href: "/admin/users", label: t(locale, "nav.users") },
                    { href: "/admin/passwoerter", label: t(locale, "nav.passwords") },
                  ]}
                />
              </>
            )}
          </>
        )}
      </nav>

      <div className="p-3 border-t border-neutral-200">
        <div className="px-2 py-2">
          <div className="flex items-center justify-between">
            <div className="text-xs text-neutral-500">{t(locale, "nav.logged_in_as")}</div>
            <LanguageSwitcher current={locale} />
          </div>
          <div className="text-sm font-medium text-neutral-900 truncate mt-1">
            {profile.display_name || profile.username || profile.email}
          </div>
          <div className="text-xs text-neutral-500 mt-0.5">
            {t(locale, `role.${profile.role}`)}
          </div>
        </div>
        {profile.role !== "supplier" && activeAvatars.length > 0 && (
          <MyAvatarPicker
            current={profile.default_avatar_name ?? null}
            options={activeAvatars}
          />
        )}
        <ChangePassword label={t(locale, "nav.change_password")} />
        <form action={signOut}>
          <button
            type="submit"
            className="w-full flex items-center gap-2 px-2 py-2 text-sm text-neutral-600 hover:text-neutral-900 hover:bg-neutral-100 rounded-lg transition"
          >
            <LogOut size={16} /> {t(locale, "nav.logout")}
          </button>
        </form>
        <MadeBy label={t(locale, "footer.made_by")} className="px-2 pt-3" />
      </div>
    </>
  );

  return (
    <div className="min-h-screen flex bg-neutral-50">
      <TopProgress />
      {/* Desktop sidebar — hidden on mobile, zuklappbar */}
      <DesktopSidebar startZu={sidebarZu} labelZu={t(locale, "nav.collapse")} labelAuf={t(locale, "nav.expand")}>
        {sidebarContent}
      </DesktopSidebar>

      {/* Mobile sidebar drawer + hamburger button */}
      <MobileSidebarWrapper sidebarContent={sidebarContent} />

      {/* Main content — add top padding on mobile for hamburger button */}
      <main className="flex-1 overflow-auto pt-14 md:pt-0">{children}</main>
      {profile.role === "admin" && <HiSchweber />}
    </div>
  );
}

function NavLink({
  href,
  label,
  icon,
}: {
  href: string;
  label: string;
  icon: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="flex items-center gap-2 px-3 py-2 text-neutral-700 hover:bg-neutral-100 rounded-lg transition"
    >
      {icon}
      {label}
    </Link>
  );
}
