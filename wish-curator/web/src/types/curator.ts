export type WishStatus = "active" | "snoozed" | "purchased" | "archived";

export interface SubtypeOverview {
  name: string;
  how_it_works: string;
  pros: string;
  cons: string;
  maintenance: string;
  best_for: string;
}

export interface DecisionRule {
  situation: string;
  recommended_subtype: string;
  representative_models: string[];
  reason: string;
}

export interface SpecEntry {
  axis: string;
  value: string;
}

export interface PriceOffer {
  mall: string;
  price_krw: number;
  url: string;
}

export interface ModelCard {
  model: string;
  position: string;
  price_display: string;
  price_krw: number | null;
  image_url?: string | null;
  price_offers?: PriceOffer[];
  specs: SpecEntry[];
  pros: string[];
  cons_and_issues: string[];
}

export interface SubtypeLineup {
  subtype: string;
  one_line_verdict: string;
  models: ModelCard[];
}

export interface VsDebate {
  title: string;
  key_difference: string;
  community_and_youtube_verdict: string;
  choose_a_if: string;
  choose_b_if: string;
  source_title: string;
  source_url: string;
}

export interface SourceRef {
  title: string;
  url: string;
}

export interface CategoryMasterReport {
  raw_query: string;
  category: string;
  comparison_axes: string[];
  executive_summary: string;
  subtypes: SubtypeOverview[];
  decision_matrix: DecisionRule[];
  subtype_lineups: SubtypeLineup[];
  vs_debates: VsDebate[];
  must_check_before_buy: string[];
  market_timing: string;
  limitations: string[];
  sources: SourceRef[];
}

export interface WishItem {
  id: string;
  external_id: string | null;
  raw_text: string;
  normalized_category: string;
  constraints: string[];
  status: WishStatus;
  last_researched_at: string | null;
  last_reminded_at: string | null;
  created_at: string;
  updated_at: string;
  latest_report?: CategoryMasterReport | null;
  latest_version?: number;
}

export interface StoredReport {
  id: string;
  wish_item_id: string;
  version: number;
  report: CategoryMasterReport;
  report_markdown: string;
  diff_summary: string | null;
  created_at: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}
