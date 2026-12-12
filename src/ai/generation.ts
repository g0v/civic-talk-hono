// 提供證據生成的既有入口，統一匯出請求、分項、補完與工件契約。
export { sourceFor } from './generationCitations'
export { buildCompletionRequest, finalizeDraftCompletion, parseCompletionResponse } from './generationCompletion'
export { prepareDraftCompletion } from './generationCompletionPlan'
export {
  GENERATION_COMPLETION_OUTPUT_SCHEMA,
  GENERATION_COMPLETION_SYSTEM_PROMPT,
  GENERATION_MAX_REQUEST_BYTES,
  GENERATION_OUTPUT_SCHEMAS,
  GENERATION_PARAMETERS,
  GENERATION_SYSTEM_PROMPTS,
} from './generationProtocol'
export {
  buildGenerationRequest,
  CITATION_ALGORITHM_VERSION,
  GENERATION_ASSEMBLY_POLICY_VERSION,
  GENERATION_COMPLETION_POLICY_VERSION,
  GENERATION_VERSIONS,
  pipelineSettings,
} from './generationRequest'
export { assembleGeneratedDraft, parseGenerationResponse } from './generationSections'
export { GENERATION_SECTIONS, GENERATION_VALIDATION_CODES } from './generationTypes'
export type {
  GenerationLanguage,
  GenerationSection,
  GenerationInput,
  Source,
  Opinion,
  Position,
  DraftPosition,
  DraftGenerationData,
  GenerationData,
  ExpandedCitation,
  CitationMapEntry,
  GeneratedDraft,
  CompletedDraft,
  GenerationSectionState,
  SectionStates,
  CompletionTarget,
  StatusOverview,
  DraftCompletionPlan,
  CitedSentence,
  GenerationSectionDiagnostics,
  GeneratedSection,
  GenerationModelInput,
  GenerationRequest,
} from './generationTypes'
export { parseNativeJson } from './nativeCompletion'
