// Domain types — keep in sync with supabase/migrations/0001_init.sql.

export type OrderStatus =
  | "draft"
  | "sent_to_supplier"
  | "confirmed"
  | "in_production"
  | "ready_to_ship"
  | "shipped"
  | "in_customs"
  | "delivered"
  | "stocked"
  | "cancelled"
  | "manual"
  | "hidden";

export const ORDER_STATUSES: OrderStatus[] = [
  "draft",
  "sent_to_supplier",
  "confirmed",
  "in_production",
  "ready_to_ship",
  "shipped",
  "in_customs",
  "delivered",
  "stocked",
  "cancelled",
  "manual",
  "hidden",
];

// Statuses that hide an order from the active overview (treated as archived)
export const ARCHIVED_STATUSES: OrderStatus[] = ["stocked", "cancelled", "hidden"];

export const STATUS_LABELS: Record<OrderStatus, string> = {
  draft: "Entwurf",
  sent_to_supplier: "An Lieferant gesendet",
  confirmed: "Bestätigt",
  in_production: "In Produktion",
  ready_to_ship: "Versandbereit",
  shipped: "Versandt",
  in_customs: "In Verzollung",
  delivered: "Angekommen",
  stocked: "Ins Lager eingepflegt",
  cancelled: "Storniert",
  manual: "Manuell",
  hidden: "Ausgeblendet",
};

export type DocumentKind =
  | "supplier_invoice"
  | "order_overview"
  | "packing_details"
  | "customs_document"
  | "waybill"
  | "payment_proof"
  | "shipping_document"
  | "order_screenshot"
  | "dhl_document"
  | "damage_report"
  | "other";

export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  supplier_invoice: "Rechnung",
  order_overview: "Bestellübersicht",
  packing_details: "Lieferschein",
  customs_document: "Zolldokumente",
  waybill: "Waybill",
  payment_proof: "Zahlungsnachweis",
  shipping_document: "Versanddokumente",
  order_screenshot: "Bestell-Screenshot",
  dhl_document: "DHL-Dokument",
  damage_report: "Schadensbericht",
  other: "Sonstige",
};

// Reihenfolge + welche Typen als Quick-Buttons im Upload angezeigt werden.
export const DOCUMENT_QUICK_KINDS: DocumentKind[] = [
  "supplier_invoice",
  "order_overview",
  "packing_details",
  "customs_document",
  "waybill",
  "payment_proof",
  "shipping_document",
  "other",
];


export const TAG_OPTIONS = ["extensions", "kleber", "zubehör", "werkzeug", "sonstiges"] as const;
export type Tag = (typeof TAG_OPTIONS)[number];

export interface Supplier {
  id: string;
  name: string;
  default_lead_weeks: number;
  price_list_url: string | null;
  avatar_path: string | null;
  overview_doc_path: string | null;
  overview_doc_label: string | null;
  overview_visible_to_supplier: boolean;
  sort_order: number;
  regions: string[] | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  bank_name: string | null;
  bank_account_holder: string | null;
  bank_address: string | null;
  iban: string | null;
  swift_bic: string | null;
  profile_notes: string | null;
  order_cycle_enabled?: boolean;
  order_cycle_start_date?: string | null;
  order_cycle_interval_days?: number;
  order_cycle_last_reminded?: string | null;
  created_at: string;
}

export type UserRole = "admin" | "employee" | "supplier";

export const FEATURE_KEYS = [
  "prices",
  "debt",
  "invoices",
  "documents",
  "packing_lists",
  "overview_docs",
  "suppliers",
  "users",
  "wizard",
  "catalog",
  "stock",
  "charts",
  "supplier_kg",
  "finances",
  "returns",
  "customs_ch",
  "shipping",
  "chatbot",
  "salon",
  "staff",
] as const;

export type FeatureKey = (typeof FEATURE_KEYS)[number];

export interface Profile {
  id: string;
  email: string;
  username: string | null;
  display_name: string | null;
  is_admin: boolean;
  approved: boolean;
  language: string;
  supplier_id: string | null;
  role: UserRole;
  denied_features: string[];
  /** Default-Bot-Signatur für Sessions, die diese Mitarbeiterin übernimmt oder
   *  auf auto/assisted setzt. Null = bisheriges Random-Verhalten beibehalten. */
  default_avatar_name?: string | null;
}

export interface Order {
  id: string;
  supplier_id: string;
  label: string;
  description: string | null;
  tags: string[];
  sheet_url: string | null;
  status: OrderStatus;
  invoice_total: number | null;
  goods_value: number | null;
  shipping_cost: number | null;
  customs_duty: number | null;
  import_vat: number | null;
  weight_kg: number | null;
  package_count: number | null;
  tracking_number: string | null;
  tracking_url: string | null;
  eta: string | null;
  order_date: string | null;
  region: string | null;
  last_supplier_update: string | null;
  notes: string | null;
  pending_resync: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrderWithTotals extends Order {
  landed_cost: number;
  paid_total: number;
  remaining_balance: number;
  /** invoice_total oder – solange keine Rechnung da ist – weight_kg × Lieferanten-Kilopreis */
  invoice_effective: number | null;
  invoice_is_estimated: boolean;
}

export interface Payment {
  id: string;
  order_id: string;
  amount: number;
  paid_at: string;
  method: string | null;
  proof_path: string | null;
  note: string | null;
  created_at: string;
  /** Automatisch aus den Kontoumsätzen eingetragen (Überweisung an Ebru/Amanda). */
  auto_added?: boolean;
}

export interface OrderDocument {
  id: string;
  order_id: string;
  kind: DocumentKind;
  file_path: string;
  file_name: string;
  shipment_id: string | null;
  inbound_delivery_id?: string | null;
  created_at: string;
}

export interface InboundDelivery {
  id: string;
  supplier_id: string;
  label: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  eta: string | null;
  shipped_at: string | null;
  arrived_at: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface InboundDeliveryItem {
  id: string;
  inbound_delivery_id: string;
  color_id: string | null;
  method_name: string;
  length_value: string;
  color_name: string;
  quantity: number;
  unit: string;
  notes: string | null;
  created_at: string;
}

export interface OrderShipment {
  id: string;
  order_id: string;
  label: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  eta: string | null;
  shipped_at: string | null;
  arrived_at: string | null;
  notes: string | null;
  created_by: string | null;
  inbound_delivery_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderEvent {
  id: string;
  order_id: string;
  event_type: string;
  message: string;
  meta: Record<string, unknown> | null;
  actor_id: string | null;
  created_at: string;
}

// ---- Product Catalog ----

export interface ProductMethod {
  id: string;
  supplier_id: string;
  name: string;
  sort_order: number;
}

export interface ProductLength {
  id: string;
  method_id: string;
  value: string;
  unit: string;
  sort_order: number;
}

export interface ProductColor {
  id: string;
  length_id: string;
  name_hairvenly: string;
  name_supplier: string | null;
  name_shopify: string | null;
  shopify_url: string | null;
  description: string | null;
  equivalent_in_other_line: string | null;
  bot_active: boolean;
  sort_order: number;
  /** Sprechender Stock-Keeping-Unit-Code (z.B. RU-TAPE-45-1A). Auto-generiert. */
  sku: string | null;
  updated_at: string | null;
  // Kuratierungs-/KI-Spalten (Dashboard = Master, Hybrid-Modell)
  similar_in_same_line?: string | null;
  similar_reviewed?: boolean | null;
  wella_level?: string | null;
  brightness_level?: string | null;
  undertone?: string | null;
  color_type?: string | null;
  base_tone?: string | null;
  highlights?: string | null;
  ki_description?: string | null;
  ki_abgrenzung?: string | null;
}

export interface OrderItem {
  id: string;
  order_id: string;
  color_id: string | null;
  method_name: string;
  length_value: string;
  color_name: string;
  quantity: number;
  unit: string;
  shipment_id: string | null;
  eta: string | null; // ISO YYYY-MM-DD
  pushed_to_shopify_at?: string | null;
  shopify_push_qty?: number | null;
}

/** Full catalog tree loaded for the wizard */
export interface CatalogMethod extends ProductMethod {
  lengths: CatalogLength[];
}

export interface CatalogLength extends ProductLength {
  colors: ProductColor[];
}

// ---- Price Tables ----

export interface PriceMethod {
  name: string;
  surcharge: number;
}

export interface SupplierPriceList {
  id: string;
  supplier_id: string;
  name: string;
  methods: PriceMethod[];
  display_unit_grams?: number;
  created_at: string;
  updated_at: string;
}

export interface SellingPriceTier {
  brutto: number;
  netto: number;
  gewerbe: number;
}

export interface PriceLengthGroup {
  id: string;
  price_list_id: string;
  label: string;
  length_values: string[];
  selling_prices: Record<string, SellingPriceTier>;
  sort_order: number;
}

export interface PriceColorCategory {
  id: string;
  price_list_id: string;
  name: string;
  sort_order: number;
}

export interface PriceEntry {
  id: string;
  length_group_id: string;
  color_category_id: string;
  prices: Record<string, number>;
}

export interface PriceProductMapping {
  id: string;
  color_category_id: string;
  product_color_id: string;
}

// ---- Returns / Exchanges / Complaints ----

export type ReturnType = "return" | "exchange" | "complaint";
export type ReturnStatus = "open" | "in_progress" | "resolved" | "cancelled";

export const RETURN_TYPES: ReturnType[] = ["return", "exchange", "complaint"];
export const RETURN_STATUSES: ReturnStatus[] = ["open", "in_progress", "resolved", "cancelled"];

export const RETURN_REASONS = [
  "farbe_nicht_gepasst",
  "sonstiges",
  "ohne_grundangabe",
  "zu_viel_bestellt",
  "nicht_mehr_benoetigt",
  "falsche_farbe",
  "nicht_mehr_gefallen",
  "komplett_zurueck",
] as const;

export type ReturnReason = (typeof RETURN_REASONS)[number];

export const PRODUCT_TYPES = [
  "Tapes",
  "Bondings",
  "Clip ins",
  "Ponytails",
  "Mini Tapes",
  "Classic Tressen",
  "Genius Tressen",
  "Invisible Tressen",
] as const;

export const LENGTHS = ["45cm", "55cm", "63cm", "65cm", "85cm"] as const;
export const ORIGINS = ["US", "RU"] as const;
export const WEIGHTS = ["25g", "50g", "75g", "100g", "125g", "130g", "150g", "175g", "200g", "225g", "250g", "350g"] as const;
export const HANDLERS = ["ibo", "ceylan", "Larissa"] as const;

export interface Return {
  id: string;
  shopify_order_id: string | null;
  shopify_return_id: string | null;
  shopify_refund_id: string | null;
  customer_email: string | null;
  customer_id: string | null;
  repurchase_status: "exchange" | "new_order" | "lost" | "pending" | null;
  repurchase_order_id: string | null;
  repurchase_order_at: string | null;
  repurchase_check_at: string | null;
  order_number: string | null;
  customer_name: string;
  return_type: ReturnType;
  reason: string | null;
  status: ReturnStatus;
  handler: string | null;
  notes: string | null;
  resolution: string | null;
  resolution_result: string | null;
  refund_amount: number | null;
  initiated_at: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string | null;
  created_by: string | null;
}

export interface ReturnItem {
  id: string;
  return_id: string;
  product_type: string | null;
  color: string | null;
  length: string | null;
  origin: string | null;
  weight: string | null;
  quality: string | null;
  exchange_product: string | null;
  exchange_weight: string | null;
  exchange_tracking: string | null;
  collection_title: string | null;
  quantity: number | null;
  refund_amount: number | null;
}

export interface ReturnEvent {
  id: string;
  return_id: string;
  event_type: string;
  message: string;
  actor_id: string | null;
  created_at: string;
}

export interface ReturnWithItems extends Return {
  items: ReturnItem[];
}

/** Chatbot knowledge base entry */
export interface ChatbotEntry {
  id: string;
  topic: string;
  cluster: string;
  question: string;
  answer: string;
  biz_score: number;
  conversion: boolean;
  methods: string[];
  colors: string[];
  lengths: string[];
  grams: string[];
  source: string;
  active: boolean;
  created_at: string;
  updated_at: string;
}

/** Hydrated price list with all nested data */
export interface PriceListFull extends SupplierPriceList {
  supplier_name: string;
  length_groups: (PriceLengthGroup & {
    entries: (PriceEntry & {
      category: PriceColorCategory;
      mapped_products: (PriceProductMapping & {
        color: ProductColor;
        method_name: string;
        length_value: string;
      })[];
    })[];
  })[];
}

// ─── Mitarbeiter-Management ──────────────────────────────────────
export type StaffTeam = "salon" | "marketing" | "kundenservice" | "lager" | "management";
export type VacationStatus = "submitted" | "approved" | "rejected";
export type SickCategory = "own" | "child";

export interface StaffMember {
  id: string;
  name: string;
  team: StaffTeam;
  annual_vacation_days: number;
  carryover_days: number;
  carryover_expires_on: string | null;
  employment_start: string | null;
  is_trainee: boolean;
  birth_date: string | null;
  active: boolean;
  profile_id: string | null;
  created_at: string;
}

export interface TeamSetting {
  team: StaffTeam;
  /** Maximale Anzahl Mitarbeiter, die gleichzeitig im Urlaub sein dürfen.
   *  99 = praktisch unbegrenzt (keine Warnung), bis konfiguriert. */
  max_on_vacation: number;
  updated_at: string;
}

/** Kritischer Zeitraum / Sperrzeit (wiederkehrend pro Jahr, "MM-DD"). */
export interface VacationBlackout {
  id: string;
  label: string;
  start_md: string;
  end_md: string;
  team: StaffTeam | null; // null = alle Teams
  note: string | null;
  created_at: string;
}

export type WarningType = "oral" | "written";

/** Gehaltsstand/-erhöhung (sensibel, nur Admin). Aktuelles Gehalt = neuester Eintrag. */
export interface SalaryChange {
  id: string;
  staff_id: string;
  effective_date: string;
  amount: number;
  note: string | null;
  created_at: string;
}

/** Verwarnung (sensibel, nur Admin). */
export interface StaffWarning {
  id: string;
  staff_id: string;
  warning_date: string;
  type: WarningType;
  reason: string | null;
  created_at: string;
}

// ─── Personalakte / Mitarbeitergespräche (sensibel, nur Admin) ──
export interface StaffReview {
  id: string;
  staff_id: string;
  review_date: string;
  content: string | null;
  next_date: string | null;
  created_at: string;
}

export type GoalStatus = "open" | "done";

export interface StaffGoal {
  id: string;
  staff_id: string;
  title: string;
  detail: string | null;
  status: GoalStatus;
  due_date: string | null;
  done_at: string | null;
  created_at: string;
}

export interface StaffTraining {
  id: string;
  staff_id: string;
  training_date: string | null;
  title: string;
  note: string | null;
  created_at: string;
}

export interface StaffMemberMeta {
  staff_id: string;
  responsibilities: string | null;
  tasks: string | null;
  notes: string | null;
  updated_at: string;
}

export interface VacationRequest {
  id: string;
  staff_id: string;
  start_date: string;
  end_date: string;
  days: number;
  paid: boolean;
  status: VacationStatus;
  submitted_at: string;
  decided_at: string | null;
  decided_by: string | null;
  note: string | null;
  created_at: string;
}

export interface SickDay {
  id: string;
  staff_id: string;
  start_date: string;
  end_date: string;
  days: number;
  category: SickCategory;
  certificate_required: boolean;
  certificate_uploaded: boolean;
  certificate_path: string | null;
  certificate_file_name: string | null;
  certificate_expires_on: string | null;
  note: string | null;
  created_at: string;
}

// ---- Steuer-Ledger (Finanzen / Vorauszahlungen) ----
export type SteuerArt =
  | "ust_va"
  | "ust_nachzahlung"
  | "eust"
  | "lst_anmeldung"
  | "est_vz"
  | "est_nachzahlung"
  | "gewst_vz"
  | "gewst_nachzahlung"
  | "sonstige";

export type SteuerRichtung = "zahlung" | "erstattung";

export interface SteuerPosten {
  id: string;
  art: SteuerArt;
  zeitraum: string;
  jahr: number;
  richtung: SteuerRichtung;
  soll_betrag: number;
  /** Soll ist nur eine Schätzung (bis Steuerberater/DATEV den echten Wert liefert). */
  soll_schaetzung: boolean;
  faellig_am: string | null;
  ist_betrag: number;
  bezahlt_am: string | null;
  bescheid_ref: string | null;
  notiz: string | null;
  /** Herkunft des Ist: von Hand oder aus den Kontoumsätzen (Bank überschreibt "manuell" nie). */
  ist_quelle: "manuell" | "bank";
  /** Summe laut Kontoumsätzen (+ gezahlt, − erstattet), null = keine Buchung gefunden. */
  bank_betrag: number | null;
  bank_anzahl: number | null;
  bank_letzte_buchung: string | null;
  /** Belege (Bucket steuer-belege), z.B. von Hi abgelegte Bescheide. */
  dokumente?: Array<{ pfad: string; name: string; am: string }>;
  created_at: string;
  updated_at: string;
}

// ---- Finanz-Monatsdaten (Finanzen / Übersicht) ----
export interface FinanzMitarbeiter {
  name: string;
  brutto: number;
}

export interface FinanzSonstigeAusgabe {
  label: string;
  netto: number;
  ustRate: number;
}

/** Editierbare Eingaben des Finanz-Rechners, pro Monat als jsonb gespeichert. */
export interface FinanzInput {
  salonBrutto: number;
  salonMaterialRate: number;
  shopBrutto: number;
  shopMaterialRate: number;
  shopFeeRate: number;
  ustRate: number;
  employees: FinanzMitarbeiter[];
  agRate: number;
  shopifyPlan: number;
  shopifyPos: number;
  shopifyApps: number;
  shippingCount: number;
  shippingPrice: number;
  otherExpenses: FinanzSonstigeAusgabe[];
  gewstHebesatz: number;
  gewstFreibetrag: number;
  /** true = Shop-Umsatz von Hand eingetragen; sonst kommt er aus shopify_umsatz_monat */
  shopManuell?: boolean;
  /** true = Salon-Umsatz von Hand eingetragen; sonst Eingänge auf dem Treatwell-Konto */
  salonManuell?: boolean;
  /** Echte EUSt des Monats laut Zoll-Abbuchungen — wird beim Anzeigen eingespeist, nie gespeichert.
   *  Gesetzt: ersetzt die angenommene Vorsteuer (19 % auf den Wareneinsatz) in der USt-Rechnung. */
  eustKonto?: number;
}

/** Salon-Umsatz eines Monats = Eingänge auf dem Treatwell-Konto (Sparkasse …6001). */
export interface SalonUmsatzMonat {
  monat: string; // YYYY-MM
  brutto: number;
  karte: number; // Nexi-Kartenzahlungen
  online: number; // Treatwell/Planity über Stripe
  bar: number; // Bareinzahlungen
  sonstige: number;
}

/** Shopify-Umsatz eines Kalendermonats (deutsche Zeit), aus shopify_umsatz_monat. */
export interface ShopifyUmsatzMonat {
  monat: string; // YYYY-MM
  brutto: number;
  erstattet: number;
  netto: number; // brutto − erstattet
  bestellungen: number;
  kanaele: Record<string, number>;
  stand: string;
}

export interface FinanzMonatsdaten {
  id: string;
  jahr: number;
  monat: number;
  daten: FinanzInput;
  created_at: string;
  updated_at: string;
}

// ── Z-Bons (Tagesabschlüsse Shopify POS / Nexi) ──────────────
export type ZBonQuelle = "shopify_pos" | "nexi";

export interface ZBonDatei {
  id: string;
  pfad: string;
  dateiname: string;
  mime: string;
  groesse: number;
}

export interface ZBon {
  id: string;
  datum: string; // YYYY-MM-DD
  quelle: ZBonQuelle;
  betrag: number | null;
  notiz: string | null;
  hochgeladen_von_name: string | null;
  created_at: string;
  dateien: ZBonDatei[];
}

export interface ZBonFehlend {
  datum: string;
  quelle: ZBonQuelle;
}

/** Was die KI auf dem Bon gelesen hat. */
export interface ZBonErkennung {
  ist_z_bon: boolean;
  kasse: ZBonQuelle | "unklar";
  datum: string | null;
  umsatz_brutto: number | null;
  sicherheit: "hoch" | "mittel" | "niedrig";
  hinweis: string;
}

export interface ZBonStatus {
  fehlend: ZBonFehlend[];
  erwartet: ZBonFehlend[];
  posUmsatz: Record<string, number>;
  ausnahmen: Array<{ datum: string; quelle: ZBonQuelle; grund: string }>;
  einstellungen: { pruef_ab: string; nexi_wochentage: number[] };
  letztePruefung: { von: string; bis: string; fehlend: ZBonFehlend[]; geprueft_am: string; mail_status: string | null } | null;
}

/** Preisliste eines Lieferanten als Dokument (PDF/Bild), Ablage unter /prices. */
export interface LieferantenPreisliste {
  id: string;
  lieferant: string;
  titel: string;
  gueltig_ab: string | null;
  dateiname: string;
  mime: string;
  groesse: number;
  created_at: string;
  /** Kurzlebiger signierter Link (1 h) zum Ansehen/Herunterladen. */
  url: string | null;
}

/** Mitarbeiter mit Gehaltsverlauf (Bereich Mitarbeiter) — für den Personalkosten-Abgleich je Monat. */
export interface MitarbeiterGehaltsVerlauf {
  name: string;
  team: string | null;
  azubi: boolean;
  /** Eintrittsdatum (YYYY-MM-DD) oder null, wenn nicht hinterlegt */
  start: string | null;
  /** Gehaltsänderungen aufsteigend: ab Datum (YYYY-MM-DD) gilt Bruttogehalt/Monat */
  gehaelter: Array<{ ab: string; brutto: number }>;
}

/** Einfuhrumsatzsteuer eines Monats (Monat der Zollrechnung) aus den Zoll-Abbuchungen. */
export interface EustMonat {
  monat: string; // YYYY-MM
  /** Summe der Abbuchungen (EUSt + Zoll). */
  abbuchung: number;
  /** Davon EUSt (als Vorsteuer abziehbar). */
  eust: number;
  anzahl: number;
}
