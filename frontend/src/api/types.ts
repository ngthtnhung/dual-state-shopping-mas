export type DecisionAction =
  | "ASK_CLARIFICATION"
  | "ACTIVATE_EVIDENCE_AGENTS"
  | "RECOMMEND"
  | "ABSTAIN_DISCLOSE";

export type CatalogSortBy = "rating" | "reviews" | "price_asc" | "price_desc";

export interface HealthResponse {
  status: "ok" | "degraded" | string;
  catalog_ready: boolean;
  catalog_count: number;
  reviews_ready: boolean;
  absa_loaded: boolean;
  ollama_reachable: boolean;
}

export interface ModelDescriptorDTO {
  id: string;
  label: string;
  provider: "ollama" | "openai_compatible" | string;
  preset_id: string | null;
  base_url: string | null;
  requires_key: boolean;
  configured: boolean;
}

export interface ProviderModelsDTO {
  id: "ollama" | "openai_compatible" | string;
  label: string;
  available: boolean;
  error: string | null;
  models: ModelDescriptorDTO[];
}

export interface ModelsResponseDTO {
  default_provider: string;
  default_model: string;
  default_preset_id: string | null;
  providers: ProviderModelsDTO[];
}

export interface ActiveModelDTO {
  provider: string;
  model: string;
  preset_id: string | null;
  label: string | null;
}

export interface ModelSelectRequest {
  provider: string;
  model: string;
  preset_id?: string | null;
}

export interface ModelSwitchResponseDTO {
  session_id: string;
  active_model: ActiveModelDTO;
  switched: boolean;
}

export interface FacetEntryDTO {
  value: string;
  count: number;
}

export interface PriceRangeDTO {
  min: number | null;
  max: number | null;
}

export interface SpecOptionsDTO {
  ram_gb: number[];
  storage_gb: number[];
  display_in: number[];
}

export interface CatalogFacetsDTO {
  total_products: number;
  priced_count: number;
  unpriced_count: number;
  stores: FacetEntryDTO[];
  categories: FacetEntryDTO[];
  price_range: PriceRangeDTO;
  spec_options: SpecOptionsDTO;
}

export interface CatalogCardDTO {
  parent_asin: string;
  title: string;
  store: string | null;
  category: string | null;
  categories: string[];
  price: number | null;
  average_rating: number;
  rating_number: number;
  image: string | null;
  primary_image: string | null;
  specs: Record<string, string>;
  ram_gb: number | null;
  storage_gb: number | null;
  display_in: number | null;
  battery_hr: number | null;
  weight_g: number | null;
}

export interface CatalogPageDTO {
  items: CatalogCardDTO[];
  total: number;
  page: number;
  page_size: number;
  facets: CatalogFacetsDTO;
}

export interface CatalogQueryParams {
  q?: string | null;
  store?: string | null;
  category?: string | null;
  min_price?: number | null;
  max_price?: number | null;
  include_unpriced?: boolean;
  min_rating?: number | null;
  min_ram_gb?: number | null;
  min_storage_gb?: number | null;
  min_display_in?: number | null;
  sort_by?: CatalogSortBy;
  page?: number;
  page_size?: number;
}

export interface ProductDetailDTO {
  parent_asin: string;
  title: string;
  store: string | null;
  category: string | null;
  main_category: string | null;
  categories: string[];
  price: number | null;
  average_rating: number;
  rating_number: number;
  primary_image: string | null;
  images: string[];
  features: string[];
  description: string[];
  details: Record<string, string>;
  specs: Record<string, string>;
}

export interface ReviewAbsaTagDTO {
  aspect: string;
  sentiment: string;
  aspect_span: string | null;
  sentence_text: string | null;
  kind: string | null;
  source: string | null;
}

export interface ReviewItemDTO {
  review_id: number;
  asin: string | null;
  parent_asin: string;
  rating: number | null;
  title: string | null;
  text: string;
  timestamp: number | null;
  helpful_vote: number;
  verified_purchase: boolean;
  absa: ReviewAbsaTagDTO[];
}

export interface AspectSummaryDTO {
  aspect: string;
  positive: number;
  negative: number;
  neutral: number;
  conflict: number;
  total: number;
}

export interface ProductDetailResponseDTO {
  product: ProductDetailDTO;
  reviews: ReviewItemDTO[];
  reviews_total: number;
  absa_summary: AspectSummaryDTO[];
}

export interface ProductReviewsResponseDTO {
  parent_asin: string;
  reviews: ReviewItemDTO[];
  reviews_total: number;
  page: number;
  page_size: number;
  absa_summary: AspectSummaryDTO[];
  absa_analyzed: boolean;
}

export interface ProductDetailQueryParams {
  review_page?: number;
  review_page_size?: number;
  analyze_absa?: boolean;
}

export interface SessionCreateRequest {
  provider?: string | null;
  model?: string | null;
  preset_id?: string | null;
}

export interface TurnCreateRequest {
  message: string;
  clarification_attribute?: string | null;
  response_language?: "en" | "vi";
  new_request?: boolean;
  provider?: string | null;
  model?: string | null;
  preset_id?: string | null;
}

export interface ClarificationDTO {
  attributes: string[];
  question: string;
  probe_waste_prevented: boolean;
  options: string[];
}

export interface CitationDTO {
  kind?: string | null;
  source?: string | null;
  attribute?: string | null;
  aspect_category?: string | null;
  aspect_span?: string | null;
  quote?: string | null;
  snippet?: string | null;
  sentence_text?: string | null;
  summary?: string | null;
  value?: unknown;
  sentiment?: string | null;
  asin?: string | null;
  parent_asin?: string | null;
  rating?: number | null;
  review_title?: string | null;
  timestamp?: number | null;
  [key: string]: unknown;
}

export interface RecommendationDTO {
  parent_asin: string;
  title: string;
  store: string | null;
  primary_image: string | null;
  price: number | null;
  average_rating: number | null;
  specs: Record<string, string>;
  retrieval_score: number | null;
  score: number | null;
  citations: CitationDTO[];
  conflict_disclosure_required: boolean;
}

export interface DecisionDTO {
  action: DecisionAction;
  rationale: string[];
  limitations: string[];
  clarification: ClarificationDTO | null;
  recommendations: RecommendationDTO[];
}

export interface HardConstraintDTO {
  attribute: string;
  operator: string;
  value: number;
  unit: string | null;
  source_text: string;
}

export interface QueryStateDTO {
  text: string;
  hard_constraints: HardConstraintDTO[];
  target_attributes: string[];
  uncertainty: Record<string, number>;
  vague_terms: string[];
}

export interface CatalogStateDTO {
  preliminary_candidate_count: number;
  candidate_count: number;
  completeness: Record<string, number>;
  entropy: Record<string, number>;
}

export interface EvidenceDTO {
  parent_asin?: string | null;
  asin?: string | null;
  attribute?: string | null;
  aspect_category?: string | null;
  aspect_span?: string | null;
  source?: string | null;
  quote?: string | null;
  snippet?: string | null;
  sentence_text?: string | null;
  summary?: string | null;
  value?: unknown;
  sentiment?: string | null;
  kind?: string | null;
  rating?: number | null;
  review_title?: string | null;
  timestamp?: number | null;
  [key: string]: unknown;
}

export interface ConflictDTO {
  kind: string;
  parent_asin: string | null;
  attribute: string;
  summary: string;
  confidence: number;
  evidence: Array<Record<string, unknown>>;
}

export interface TraceDTO {
  actions_taken: string[];
  spec_agent_calls: number;
  review_agent_calls: number;
  review_source_records_scanned: number;
  query_state: QueryStateDTO;
  catalog_state: CatalogStateDTO;
  evidence: EvidenceDTO[];
  conflicts: ConflictDTO[];
}

export interface AssistantResponseDTO {
  text: string;
  generated_by_llm: boolean;
  provider: string;
  model: string;
  prompt_tokens: number;
  output_tokens: number;
  elapsed_seconds: number;
  fallback_reason: string | null;
}

export interface TurnDTO {
  turn_index: number;
  user_message: string;
  enriched_query: string;
  response_language?: "en" | "vi";
  active_model: ActiveModelDTO;
  decision: DecisionDTO;
  trace: TraceDTO;
  assistant_response: AssistantResponseDTO;
}

export interface SessionDTO {
  session_id: string;
  active_model: ActiveModelDTO;
  turns: TurnDTO[];
  created_at: string;
}
