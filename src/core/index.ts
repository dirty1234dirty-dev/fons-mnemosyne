export type * from "./types.js";
export {
  getConfig,
  ensureWorkspace,
  readWorkspaceInfo,
  describeConfig,
  coreFile,
  listCoreFiles,
  sessionDir,
  sessionFile,
} from "./config.js";
export {
  nowIso,
  parseTimeRange,
  resolveTimeRangeInputs,
  formatLocal,
  estimateTokens,
  truncate,
  clip,
  unique,
} from "./util.js";
export { storeBlob, resolveBlob, maybeBlob, materialize, payloadText } from "./blob.js";
export {
  SessionLedger,
  RecordingDisabledError,
  SessionClosedError,
  assertRecordingEnabled,
  assertValidEventType,
  verifyAllSessions,
} from "./ledger.js";
export {
  startSession,
  getSession,
  getVerifiedSessionReadOnly,
  maybeGetSession,
  maybeGetVerifiedSessionReadOnly,
  findByExternalId,
  ensureSessionForExternal,
  listSessions,
  listOpenSessions,
  getCurrentSession,
  setCurrentSession,
  clearCurrentSession,
  checkpointSession,
  closeSession,
  regenerateSessionMarkdown,
  recoverOpenSessions,
  findSessionsInRange,
  sessionEventsInRange,
  sessionStats,
} from "./sessions.js";
export {
  buildPagesForSession,
  ensurePagesForSession,
  loadAllPages,
  getPage,
  listPagesForSession,
  pageStats,
} from "./pages.js";
export {
  search,
  searchPages,
  searchEvents,
  buildContext,
  getCoreMemory,
  setCoreMemory,
  appendCoreMemory,
} from "./search.js";
export type { SearchOptions } from "./search.js";
export {
  WORK_TYPES,
  WORK_TYPE_LABELS,
  detectWorkType,
  workTypeLabel,
  parseWorkTypeFilter,
  inferPageWorkTypes,
  pageMatchesWorkTypes,
  eventMatchesWorkTypes,
  summarizeWorkSegment,
} from "./worktypes.js";
export type {
  WorkTypeDetection,
  WorkSegmentItem,
  WorkSegmentSummary,
} from "./worktypes.js";
export {
  buildCatalog,
  listSegmentCompactions,
  formatCatalogEntry,
  catalogBucket,
} from "./catalog.js";
export type {
  CatalogBucket,
  CatalogCompactionEntry,
  CatalogEntry,
  CatalogGranularity,
  CatalogOptions,
  CatalogResult,
  CatalogWorkTypeSummary,
} from "./catalog.js";
export {
  buildEvidenceBundle,
  verifyEvidenceClaims,
  expandQuery,
} from "./evidence.js";
export type {
  ClaimVerification,
  EvidenceBundle,
  EvidenceConflict,
  EvidenceItem,
  EvidenceOptions,
  RetiredClaim,
  RetiredValueScope,
} from "./evidence.js";
export {
  applyForget,
  restoreForget,
  computeImpact,
  listTombstones,
  activeTombstones,
  excludedEventIds,
  excludedPageIds,
  rebuildPages,
  tombstoneSummary,
} from "./tombstones.js";
export {
  snapshot,
  listSnapshots,
  findSnapshotAtOrBefore,
  restoreAsOf,
  undoRange,
  ensureShadowGit,
  codeSnapshotStats,
  projectGitHead,
  shadowGitDir,
} from "./code.js";
export {
  listFileChanges,
  getFileChange,
  fileChangeHistory,
  changesStats,
  renderChange,
} from "./changes.js";
export type {
  ChangeCurrentState,
  ChangeHunk,
  ChangeListResult,
  ChangeQuery,
  ChangeShowOptions,
  FileChange,
  FileChangeKind,
  FileChangeSource,
  RenderChangeOptions,
} from "./changes.js";
export {
  chunkDocumentText,
  deleteDocument,
  documentIdFor,
  documentsRevision,
  documentsStats,
  getDocument,
  ingestDocuments,
  latestDocuments,
  loadDocumentIndex,
  normalizeSpace,
  readDocumentContent,
  resetDocumentCaches,
  searchDocuments,
} from "./documents.js";
export type {
  DocumentChunk,
  DocumentHit,
  DocumentRecord,
  IngestBatchResult,
  IngestInput,
  IngestResult,
} from "./documents.js";
export {
  DEFAULT_PRODUCT_SPACE,
  PRODUCT_EVENT_TYPES,
  archiveProduct,
  detectProductChanges,
  detectProductChangesInText,
  getProduct,
  latestProducts,
  normalizePrice,
  normalizeSku,
  productIdFor,
  productsRevision,
  productsStats,
  resetProductCaches,
  searchProducts,
  upsertProduct,
} from "./products.js";
export type {
  ProductArchiveResult,
  ProductChangeKind,
  ProductDetection,
  ProductDetectionCandidate,
  ProductDetectionMatch,
  ProductDetectionOptions,
  ProductInput,
  ProductPatch,
  ProductPrice,
  ProductRecord,
  ProductSearchHit,
  ProductStatus,
  ProductUpsertResult,
} from "./products.js";
export {
  MEMORY_CATEGORIES,
  MEMORY_EVENT_TYPES,
  archiveMemory,
  createMemory,
  getMemory,
  isMemoryId,
  latestMemories,
  memoryRevision,
  memoryStats,
  normalizeMemoryCategory,
  searchMemories,
  updateMemory,
} from "./memories.js";
export type {
  MemoryArchiveResult,
  MemoryCategory,
  MemoryInput,
  MemoryListOptions,
  MemoryPatch,
  MemoryRecord,
  MemorySearchHit,
  MemoryStats,
  MemoryStatus,
  MemoryWriteResult,
} from "./memories.js";
export { buildProfile } from "./profile.js";
export type { ProfileBundle, ProfileDecision } from "./profile.js";
export {
  ADAPTATION_KINDS,
  ADAPTATION_MODE,
  getAdaptationStatus,
  listAdaptation,
  proposeAdaptation,
  confirmAdaptation,
  dismissAdaptation,
  updateAdaptation,
  deleteAdaptation,
  rebuildAdaptationCore,
} from "./adaptation.js";
export type {
  AdaptationKind,
  AdaptationCandidate,
  AdaptationCandidateStatus,
  AdaptationPreference,
  AdaptationState,
  AdaptationStatus,
  AdaptationStatusView,
  AdaptationView,
  AdaptationProposalInput,
  AdaptationConfirmOptions,
  AdaptationUpdateInput,
} from "./adaptation.js";
export { buildGraph, graphStats } from "./graph.js";
export type { GraphBundle, GraphEdge, GraphNode } from "./graph.js";
export { buildHybridMemory, buildHybridMemoryAsync, consolidateMemory } from "./memory.js";
export type {
  HybridMemoryOptions,
  HybridMemoryBundle,
  HybridMemorySections,
  HybridWorkingMemory,
  HybridEpisodicMemory,
  HybridArchivalMemory,
  HybridGraphMemory,
  HybridEvidenceMemory,
  HybridRecentTranscript,
  HybridCompressionStats,
  HybridRetrievalStats,
  CompressedMemoryPage,
  CompressedMemoryPoint,
  WorkingMemoryPoint,
  HybridPageHit,
  HybridEventHit,
  HybridDocumentHit,
  ConsolidationOptions,
  ConsolidationReport,
  ConsolidatedKeyPoint,
  ConsolidatedSource,
  ConsolidationProvenance,
  ConsolidationUpdateCandidate,
} from "./memory.js";
export {
  normalizeEmbedding,
  cosineSimilarity,
} from "./adapters.js";
export type {
  AdapterHealth,
  AdapterSearchOptions,
  AdapterHit,
  AdapterEpisode,
  AdapterMemoryBlocks,
  AdapterRange,
  EmbeddingProvider,
  TemporalGraphAdapter,
  MemoryBlockAdapter,
} from "./adapters.js";
export { runDoctor } from "./doctor.js";
export type { DoctorCheck, DoctorOptions, DoctorReport } from "./doctor.js";
export { exportSession, sessionMarkdown, sessionPages, rawSessionEvents } from "./export.js";
export { renderSessionMarkdown, renderRecoveryMarkdown } from "./markdown.js";
export { unifiedDiff } from "./diff.js";
export {
  extractInsights,
  extractEntities,
  extractTitle,
  keywordTokens,
  normalizeSearchToken,
  searchTokens,
} from "./insights.js";
export { assertSessionMeta, isSessionMeta } from "./session-meta.js";
