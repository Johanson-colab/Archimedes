/// <reference types="vite/client" />

type ResearchGraphNode = import("./research-graph/types").ResearchNode;
type ResearchGraphEdge = import("./research-graph/types").ResearchEdge;
type ResearchGraph = import("./research-graph/types").ResearchGraph;
type ResearchGraphIssue = import("./research-graph/types").ResearchGraphIssue;
type ResearchGraphUpdate = import("./research-graph/types").ResearchGraphUpdate;
type ResearchGraphNodeKind = import("./research-graph/types").ResearchNodeKind;
type ResearchGraphEdgeKind = import("./research-graph/types").ResearchEdgeKind;
type ResearchGraphStatus = import("./research-graph/types").ResearchNodeStatus;
type ExperimentRun = import("./research-graph/types").ExperimentRun;
type ExperimentActivity = import("./research-graph/types").ExperimentActivity;
type ExperimentVerdict = import("./research-graph/types").ExperimentVerdict;
type ResearchGraphParent = { nodeId: string; revisionId?: string; kind?: ResearchGraphEdgeKind; metadata?: Record<string, unknown> };

type FigureForgeConnection = { provider: string; baseUrl?: string; apiKey?: string; model?: string };
type WorkbenchLayoutSnapshot = {
  orientation: "row" | "column";
  focused: string;
  panes: Array<{ id: string; tabs: string[]; active: string; size: number }>;
};
type WorkbenchSettingsSnapshot = {
  version: number;
  order: string[];
  hidden: string[];
  layout?: WorkbenchLayoutSnapshot;
};
type ManuscriptEvidenceRunRequest = { projectId: string; runId: string };
type ManuscriptEvidenceScope = { workspace: string; projectId: string; mainPath: string };
type ManuscriptEvidenceKind = "target" | "baseline" | "difference";
type ManuscriptEvidenceAnchor = { line: number; column: number; length: number };
type ManuscriptEvidenceSource = {
  mainPath: string; sourcePath: string; line: number; column: number; text: string;
  buildId: string; manifestPath: string; sourceVersion: string;
};
type ManuscriptEvidenceInput = ManuscriptEvidenceScope & {
  sourcePath: string; manifestPath: string; anchor: ManuscriptEvidenceAnchor; runId: string;
  analysisId: string; baselineColumn: number | null; kind: ManuscriptEvidenceKind;
};
type ManuscriptEvidenceSummary = {
  id: string; manuscript: ManuscriptEvidenceSource; value: number; unit: string; createdAt: string;
};
type ManuscriptEvidenceRecord = {
  id: string; manuscript: ManuscriptEvidenceSource;
  run: { id: string; nodeId: string; threadId: string; command: string; commit: string | null };
  analysis: { id: string; kind: ManuscriptEvidenceKind; baselineColumn: number | null };
  result: {
    sourceName: string; inputSha256: string; target: { name: string; mean: number; count: number };
    baseline: { name: string; mean: number; count: number } | null; difference: number | null;
    unit: string; resultUnit: string; value: number; seedColumn: string | null;
  };
};
type ManuscriptEvidenceDetails = ManuscriptEvidenceRecord & {
  status: { build: "ready" | "stale" | "missing"; run: "ready" | "missing"; log: "ready" | "missing"; data: "ready" | "missing" | "changed" };
  rows: Array<{ seed: string; target: number | null; baseline: number | null }>;
  log: string | null;
};
type AnalysisOwner = { workspace: string; projectId: string };
type AnalysisRecipe = { config: import("./data-analysis").PlotConfig; column: number; seedColumn: number | null; unit: string };
type AnalysisEntry = { id: string; name: string; createdAt: string };
interface ResearchDeskBridge {
  listAnalyses?(owner: AnalysisOwner): Promise<AnalysisEntry[]>;
  saveAnalysis?(owner: AnalysisOwner, input: { name: string; bytes: Uint8Array; recipe: AnalysisRecipe }): Promise<AnalysisEntry>;
  loadAnalysis?(owner: AnalysisOwner, id: string): Promise<{
    source: { name: string; state: "ready" | "missing" | "changed"; sha256: string; bytes?: Uint8Array };
    recipe: AnalysisRecipe; summary: ReturnType<typeof import("./data-analysis").summarizeColumn>;
  }>;
    validateResearchApp: (workspace: string, id: string, backend?: string) => Promise<ResearchAppDeliveryStatus>;
    cancelResearchAppValidation: (workspace: string, id: string) => Promise<{ cancelled: boolean }>;
    restoreResearchApp: (workspace: string, id: string) => Promise<{ restored: boolean; fingerprint: string; recoveryPath: string }>;
    listResearchApps: (workspace: string) => Promise<GeneratedResearchApp[]>;
    setupResearchApp: (workspace: string, id: string) => Promise<{ installed: boolean; packages: string[] }>;
    runResearchAppAgent: (workspace: string, id: string, input: { backend: string; prompt: string; projectId?: string | null }) => Promise<string>;
    publishResearchAppContext: (workspace: string, id: string, projectId: string, record: { id: string; title: string; kind: "resource" | "conversation"; text: string }) => Promise<{ saved: boolean; id: string }>;
    researchAppStatus: (workspace: string, id: string) => Promise<ResearchAppRuntimeStatus>;
    startResearchApp: (workspace: string, id: string) => Promise<ResearchAppRuntimeStatus>;
    stopResearchApp: (workspace: string, id: string) => Promise<ResearchAppRuntimeStatus>;
    installResearchApp: (workspace: string, id: string) => Promise<GeneratedResearchApp[]>;
    pinResearchApp: (workspace: string, id: string, pinned: boolean) => Promise<GeneratedResearchApp[]>;
    removeResearchApp: (workspace: string, id: string) => Promise<GeneratedResearchApp[]>;
    deleteResearchApp: (workspace: string, id: string, language?: "en" | "zh") => Promise<{ deleted: boolean }>;
    onResearchAppsChanged?: (callback: (event: { workspace: string }) => void) => () => void;
    platform?: string;
    getInitialWorkspace: () => Promise<string | null>;
    getLocalIdentity: () => Promise<LocalIdentity>;
    getAuthState: () => Promise<AuthState>;
    signIn: (email: string, password: string) => Promise<AuthState>;
    signUp: (email: string, password: string, displayName?: string) => Promise<AuthState>;
    signOut: () => Promise<AuthState>;
    getAuthProviders: () => Promise<AuthProviders>;
    signInWithMagicLink: (email: string) => Promise<AuthState>;
    signUpAndConfirm: (email: string, password: string, displayName?: string) => Promise<AuthState>;
    signInWithOAuth: (provider: "google") => Promise<AuthState>;
    requestPasswordReset: (email: string) => Promise<AuthState & { recovery: boolean }>;
    updateCloudPassword: (password: string) => Promise<AuthState>;
    updateCloudProfile: (displayName: string) => Promise<AuthState>;
    resendConfirmation: (email: string) => Promise<AuthState>;
    getAuthAccessToken: () => Promise<string | null>;
    getCollaborationStatus: () => Promise<CollaborationStatus>;
    joinProjectPresence: (projectId: string, threadId?: string | null) => Promise<{ joined: boolean }>;
    updateProjectPresence: (threadId?: string | null) => Promise<{ updated: boolean }>;
    leaveProjectPresence: () => Promise<{ left: boolean }>;
    onPresenceUpdate: (callback: (members: PresenceMember[]) => void) => () => void;
    listCloudProjects: () => Promise<CloudProject[]>;
    publishProject: (projectId: string) => Promise<CloudProjectSyncResult>;
    syncCloudProject: (projectId: string) => Promise<CloudProjectSyncResult>;
    addCloudProjectMember: (projectId: string, email: string, role?: ProjectMember["role"]) => Promise<CloudProjectSyncResult>;
    updateCloudProjectMember: (projectId: string, userId: string, role: ProjectMember["role"]) => Promise<CloudProjectSyncResult>;
    removeCloudProjectMember: (projectId: string, userId: string) => Promise<CloudProjectSyncResult>;
    importCloudProject: (cloudProjectId: string) => Promise<CloudProjectSyncResult>;
    syncProjectLibraries: (projectId: string) => Promise<CloudLibrarySyncResult>;
    syncProjectAnnotations: (projectId: string) => Promise<CloudAnnotationSyncResult>;
    syncProjectThreads: (projectId: string) => Promise<CloudThreadSyncResult>;
    exportProject: (projectId: string) => Promise<Record<string, unknown>>;
    listRemoteAudit: (projectId: string) => Promise<Array<Record<string, unknown>>>;
    getSharedDocument: (projectId: string, key: string) => Promise<SharedDocument | null>;
    applySharedDocumentUpdate: (projectId: string, key: string, update: string) => Promise<SharedDocument>;
    listAgentRuns: (projectId: string) => Promise<SharedAgentRun[]>;
    startAgentRun: (projectId: string, threadId: string, contextManifest?: Record<string, unknown>) => Promise<SharedAgentRun>;
    joinAgentRun: (runId: string, role?: "co_prompt" | "observer") => Promise<SharedAgentRun>;
    enqueueAgentPrompt: (runId: string, body: string) => Promise<SharedAgentRun>;
    claimAgentPrompt: (runId: string) => Promise<SharedRunPrompt | null>;
    finishAgentRun: (runId: string, status: "paused" | "completed" | "failed" | "interrupted") => Promise<SharedAgentRun>;
    requestAgentAction: (projectId: string, action: Record<string, unknown>) => Promise<SharedRunAction>;
    resolveAgentAction: (actionId: string, approved: boolean) => Promise<{ resolved: boolean }>;
    createShareLink: (input: { projectId: string; resourceType?: "thread" | "paper" | "review"; resourceId: string; role?: "viewer" | "commenter"; expiresInDays?: number }) => Promise<CloudShareLink>;
    revokeShareLink: (shareId: string) => Promise<{ revoked: boolean }>;
    redeemShareLink: (token: string) => Promise<GuestShareSnapshot>;
    updateLocalIdentity: (patch: { displayName: string }) => Promise<LocalIdentity>;
    setTitleBarTheme?: (theme: "charcoal" | "paper") => Promise<void>;
    setUiZoom?: (factor: number) => Promise<number>;
    chooseWorkspace: () => Promise<string | null>;
    watchWorkspace: (workspace: string) => Promise<string>;
    revealWorkspace: (workspace: string) => Promise<{ opened: boolean }>;
    chooseContextPaths: (kind: "file" | "folder", workspace?: string) => Promise<ContextAttachment[]>;
    attachDroppedFiles: (files: File[]) => Promise<ContextAttachment[]>;
    attachRepositoryPath: (url: string, workspace: string, path: string) => Promise<ContextAttachment>;
    listContextResources: (kind: "plugin" | "skill", workspace?: string) => Promise<ContextAttachment[]>;
    listSkillCollections: (workspace?: string) => Promise<SkillCollection[]>;
    listSkills: (workspace?: string, collectionId?: string) => Promise<SkillSummary[]>;
    readSkill: (workspace: string | undefined, skillId: string) => Promise<SkillDetail>;
    listExtensionSources: () => Promise<ExtensionSource[]>;
    saveExtensionSources: (sources: ExtensionSource[]) => Promise<ExtensionSource[]>;
    resetExtensionSources: () => Promise<ExtensionSource[]>;
    listExtensions: (input: { workspace?: string; limit?: number; refresh?: boolean }) => Promise<ExtensionFeed>;
    previewExtension: (input: { id: string; workspace?: string }) => Promise<ExtensionPreview>;
    installExtension: (input: { id: string; workspace?: string; scope?: "workspace" | "global" }) => Promise<ExtensionInstallResult>;
    listInstalledExtensions: (workspace?: string) => Promise<{ skills: ContextAttachment[]; plugins: ContextAttachment[]; uiPlugins: SidebarPluginRecord[] }>;
    readExtensionFile: (path: string, workspace?: string) => Promise<{ filename: string; content: string }>;
    listSidebarPlugins: () => Promise<SidebarPluginRecord[]>;
    setSidebarPluginEnabled: (id: string, enabled: boolean) => Promise<SidebarPluginRecord[]>;
    removeSidebarPlugin: (id: string) => Promise<SidebarPluginRecord[]>;
    openWorkspace: (workspacePath?: string) => Promise<WorkspaceSnapshot>;
    listWorkspaceFiles: (workspace: string, directory?: string) => Promise<WorkspaceFileTree>;
    inspectWorkspacePath: (workspace: string, filePath: string) => Promise<{ path: string; type: "file" | "directory" }>;
    readWorkspaceFile: (workspace: string, filePath: string) => Promise<WorkspaceFilePreview>;
    listArtifacts: (threadId: string) => Promise<ResearchArtifact[]>;
    markArtifactsSeen: (threadId: string) => Promise<{ marked: number }>;
    countUnseenArtifacts: (threadId: string) => Promise<number>;
    deleteArtifact: (id: string) => Promise<{ deleted: boolean }>;
    writeWorkspaceFile: (workspace: string, filePath: string, content: string, expectedContent?: string) => Promise<WorkspaceFilePreview>;
    listLatexProjects: (workspace: string) => Promise<LatexProjectSummary[]>;
    createLatexProject: (workspace: string, directory?: string, template?: string) => Promise<WorkspaceFilePreview>;
    createLatexFile: (workspace: string, path: string) => Promise<WorkspaceFilePreview>;
    createLatexDirectory: (workspace: string, path: string) => Promise<LatexDirectoryResult>;
    importLatexFolder: (workspace: string) => Promise<LatexImportResult>;
    compileLatexDocument: (workspace: string, path: string, requestId?: string, engine?: "local") => Promise<LatexCompileResult>;
    cancelLatexCompile?: (requestId: string) => Promise<boolean>;
    readManuscriptSnapshot?: (workspace: string, manifestPath: string) => Promise<import("./manuscript-snapshot").ManuscriptBuildVerification>;
    listManuscriptEvidenceOptions?: (projectId: string) => Promise<{
      analyses: { id: string; name: string; createdAt: string }[]; runs: { id: string; command: string; startedAt: string }[];
    }>;
    getManuscriptEvidenceColumns?: (projectId: string, analysisId: string) => Promise<{ column: string; columns: { index: number; name: string }[] }>;
    saveManuscriptEvidence?: (input: ManuscriptEvidenceInput) => Promise<ManuscriptEvidenceRecord>;
    getManuscriptEvidence?: (input: ManuscriptEvidenceScope & { id: string }) => Promise<ManuscriptEvidenceDetails>;
    listManuscriptEvidence?: (input: ManuscriptEvidenceScope) => Promise<ManuscriptEvidenceSummary[]>;
    onLatexCompileProgress?: (callback: (input: { workspace?: string; requestId?: string; path: string; stage: string; log?: string }) => void) => () => void;
    getResearchTurnImage: (threadId: string, turnId: string, position: number, workspace?: string) => Promise<string | null>;
    getResearchThread: (threadId: string, workspace?: string) => Promise<ResearchThreadDetail>;
    createResearchThread: (input: { projectId?: string; workspacePath?: string; workspaceId?: string; mode?: ResearchMode; visibility?: "project" | "private"; title?: string }) => Promise<ResearchThreadDetail>;
    forkResearchThread: (threadId: string, workspace?: string, side?: boolean) => Promise<ResearchThreadDetail>;
    undoResearchTurn: (threadId: string, workspace?: string) => Promise<{ thread: ResearchThreadDetail; prompt: string; backupThreadId: string }>;
    compactResearchThread: (threadId: string, workspace?: string) => Promise<ResearchThreadDetail>;
    exportResearchThread: (threadId: string, workspace?: string) => Promise<{ canceled: boolean; path?: string }>;
    getResearchSnapshot: () => Promise<WorkspaceSnapshot>;
    createResearchNode: (input: { projectId: string; threadId?: string | null; kind: ResearchGraphNodeKind; status?: ResearchGraphStatus; title: string; summary?: string; content?: Record<string, unknown>; parents?: ResearchGraphParent[]; author?: string }) => Promise<ResearchGraphNode>;
    reviseResearchNode: (input: { nodeId: string; title?: string; summary?: string; content: Record<string, unknown>; sourceTurnId?: string | null; sourceEventId?: string | null; gitCommit?: string | null; author?: string }) => Promise<ResearchGraphNode>;
    linkResearchNodes: (input: { fromNodeId: string; toNodeId: string; kind: ResearchGraphEdgeKind; fromRevisionId?: string | null; toRevisionId?: string | null; metadata?: Record<string, unknown>; author?: string }) => Promise<ResearchGraphEdge>;
    listResearchGraph: (input: { projectId: string; threadId?: string | null; includeArchived?: boolean }) => Promise<ResearchGraph>;
    retryResearchGraphExtraction: (input: { threadId: string; turnId: string }) => Promise<{ ok: boolean }>;
    getResearchNodeHistory: (nodeId: string) => Promise<import("./research-graph/types").ResearchRevision[]>;
    archiveResearchNode: (nodeId: string, reason?: string) => Promise<ResearchGraphNode>;
    restoreResearchNode: (nodeId: string) => Promise<ResearchGraphNode>;
    setResearchNodeStatus: (nodeId: string, status: ResearchGraphStatus, reason?: string) => Promise<ResearchGraphNode>;
    validateResearchGraph: (projectId: string, threadId?: string | null) => Promise<{ projectId: string; ok: boolean; issues: ResearchGraphIssue[] }>;
    listExperimentActivities?: (input: { projectId: string; threadId: string }) => Promise<ExperimentActivity[]>;
    listExperimentRuns: (input: { projectId?: string; threadId?: string | null; nodeId?: string }) => Promise<ExperimentRun[]>;
    startExperimentRun: (input: { projectId: string; threadId: string; nodeId: string; command: string; workspace: string; cwd?: string }) => Promise<ExperimentRun>;
    cancelExperimentRun: (runId: string) => Promise<ExperimentRun>;
    readExperimentRunLog: (runId: string, maxBytes?: number) => Promise<{ path: string; size: number; text: string }>;
    createResultFromRun: (input: { runId: string; verdict?: ExperimentVerdict; reasoning?: string; title?: string }) => Promise<ResearchGraphNode>;
    onExperimentRunUpdate?: (callback: (run: ExperimentRun) => void) => () => void;
    createResearchProject: (input: { name: string; description?: string; workspacePath?: string }) => Promise<ResearchProject>;
    renameResearchProject: (id: string, name: string) => Promise<ResearchProject>;
    setResearchProjectWorkspace: (id: string, workspacePath: string) => Promise<ResearchProject>;
    listResearchWorkspaces: (projectId?: string | null) => Promise<ProjectWorkspace[]>;
    createResearchWorkspace: (projectId: string, kind?: ProjectWorkspaceKind, name?: string) => Promise<ProjectWorkspace>;
    renameResearchWorkspace: (id: string, name: string) => Promise<ProjectWorkspace>;
    suggestResearchWorkspaceName: () => Promise<string>;
    deleteResearchWorkspace: (id: string) => Promise<{ deleted: boolean }>;
    pinResearchThread: (id: string, pinned?: boolean) => Promise<ResearchThreadDetail>;
    markResearchThreadViewed: (id: string) => Promise<{ id: string; last_viewed_at: string; unread_count: number }>;
    archiveResearchProject: (id: string, archived?: boolean) => Promise<{ archived: boolean }>;
    deleteResearchProject: (id: string) => Promise<{ deleted: boolean }>;
    archiveResearchThread: (id: string, archived?: boolean) => Promise<ResearchThreadDetail>;
  setResearchThreadVisibility: (threadId: string, visibility: "project" | "private") => Promise<{ visibility: "project" | "private" }>;
  listProjectMembers: (projectId: string) => Promise<ProjectMember[]>;
  addProjectMember: (input: { projectId: string; userId: string; role?: ProjectMember["role"]; displayName?: string; email?: string }) => Promise<ProjectMember | null>;
  updateProjectMemberRole: (projectId: string, userId: string, role: ProjectMember["role"]) => Promise<ProjectMember | null>;
  removeProjectMember: (projectId: string, userId: string) => Promise<{ removed: boolean }>;
  listAuditEvents: (projectId?: string | null, limit?: number) => Promise<AuditEvent[]>;
  listComments: (input: { workspace?: string; projectId: string; resourceType: ResearchComment["resource_type"]; resourceId: string; includeResolved?: boolean }) => Promise<ResearchComment[]>;
  createComment: (input: { workspace?: string; projectId: string; resourceType: ResearchComment["resource_type"]; resourceId: string; body: string; parentId?: string | null; anchor?: Record<string, unknown> }) => Promise<ResearchComment | null>;
  resolveComment: (input: { workspace?: string; id: string; resolved?: boolean }) => Promise<ResearchComment | null>;
  deleteComment: (input: { workspace?: string; id: string }) => Promise<{ deleted: boolean }>;
  createResearchThreadSnapshot: (threadId: string, turnIds?: string[], includeSources?: boolean) => Promise<{ id: string; thread_id: string; project_id: string; sequence: number; created_at: string; manifest: Record<string, unknown> }>;
  listResearchThreadSnapshotTurns: (threadId: string) => Promise<Array<{ id: string; user_message: string; created_at: string }>>;
  listResearchThreadSnapshots: (threadId: string) => Promise<Array<{ id: string; thread_id: string; project_id: string; owner_id: string; sequence: number; created_at: string }>>;
  getResearchThreadSnapshot: (snapshotId: string) => Promise<{ id: string; thread_id: string; project_id: string; sequence: number; created_at: string; manifest: Record<string, unknown> } | null>;
    deleteResearchThread: (id: string) => Promise<{ deleted: boolean }>;
    getModelConfig: (role?: ModelRole) => Promise<PublicModelConfig>;
    getModelCapabilities: (role?: ModelRole) => Promise<ModelCapabilities>;
    listProviderModels: (input: ModelCatalogInput, role?: ModelRole) => Promise<ModelCatalogResponse>;
    saveModelConfig: (input: ModelConfigInput, role?: ModelRole) => Promise<PublicModelConfig>;
    testModelConfig: (input: ModelConfigInput, role?: ModelRole) => Promise<ModelConnectionResult>;
    transcribeSpeech: (audio: ArrayBuffer, mimeType: string, language?: string) => Promise<{ text: string }>;
    requestMicrophoneAccess: () => Promise<boolean>;
    listSshServers: () => Promise<SshServer[]>;
    saveSshServer: (input: SshServerDraft) => Promise<SshServer>;
    deleteSshServer: (id: string) => Promise<boolean>;
    testSshServer: (input: Partial<SshServerDraft>) => Promise<SshServerTest>;
    listEnvironmentVariables: () => Promise<Array<{ name: string; shared: boolean }>>;
    saveEnvironmentVariable: (input: { name: string; value: string; shared: boolean }) => Promise<Array<{ name: string; shared: boolean }>>;
    removeEnvironmentVariable: (name: string) => Promise<Array<{ name: string; shared: boolean }>>;
    getWebSearchConfig: () => Promise<PublicWebSearchConfig>;
    saveWebSearchConfig: (input: { provider: WebSearchProviderId; apiKey: string }) => Promise<PublicWebSearchConfig>;
    listLibraries: (projectId?: string | null) => Promise<ResearchLibrary[]>;
    listLibraryProjects: () => Promise<LibraryProjectSummary[]>;
    createLibrary: (input: { projectId?: string | null; name: string; description?: string; color?: string }) => Promise<ResearchLibrary>;
    updateLibrary: (id: string, patch: { name?: string; description?: string; color?: string }) => Promise<ResearchLibrary>;
    deleteLibrary: (id: string) => Promise<{ deleted: boolean }>;
    listLibraryPapers: (libraryId: string, query?: string) => Promise<LibraryPaper[]>;
    searchAcademicPapers: (query: string, limit?: number) => Promise<AcademicSearchResult[]>;
    discoverDailyPapers: (input?: DailyDiscoveryOptions) => Promise<DailyDiscoveryResponse>;
    getCachedDailyPapers?: (input?: DailyDiscoveryOptions) => Promise<DailyDiscoveryResponse | null>;
    getCachedConferencePapers?: (input: ConferenceSearchOptions) => Promise<ConferenceSearchResponse | null>;
    getDailyFigure?: (arxivId: string, options?: { thumbnail?: boolean }) => Promise<string>;
    listReproductions: () => Promise<Reproduction[]>;
    createReproduction: (input: ReproductionCreateInput) => Promise<Reproduction>;
    getReproduction: (id: string) => Promise<Reproduction | null>;
    updateReproduction: (id: string, patch: ReproductionPatch) => Promise<Reproduction>;
    deleteReproduction: (id: string) => Promise<boolean>;
    planReproduction: (id: string, workspace?: string) => Promise<Reproduction>;
    preflightReproduction: (id: string, workspace?: string) => Promise<ReproductionPreflight>;
    runReproduction: (id: string, options?: { backend?: "docker" | "ssh"; serverId?: string; workspace?: string }) => Promise<Reproduction>;
    stopReproduction: (id: string) => Promise<boolean>;
    listReproductionEnv: (id: string) => Promise<ReproductionEnvItem[]>;
    setReproductionEnv: (id: string, name: string, value: string) => Promise<ReproductionEnvItem[]>;
    removeReproductionEnv: (id: string, name: string) => Promise<ReproductionEnvItem[]>;
    testReproductionEnv: (id: string, name: string) => Promise<ReproductionEnvTestResult>;
    onReproductionPlanEvent?: (callback: (payload: { paperId?: string; type?: string; detail?: string }) => void) => () => void;
    onReproductionRunEvent?: (callback: (payload: {
      reproductionId?: string;
      runId?: string;
      type?: string;
      detail?: string;
      chunk?: string;
      status?: string;
      summary?: string;
      attempt?: number;
      index?: number;
      total?: number;
      question?: string;
      command?: string;
      exitCode?: number | null;
      timedOut?: boolean;
      durationMs?: number;
      outputPath?: string;
      turn?: number;
      maxTurns?: number;
      label?: string;
      chars?: number;
      path?: string;
      bytes?: number;
      removed?: number;
      added?: number;
      text?: string;
      note?: string;
      steps?: ReproductionStep[];
      step?: ReproductionRunStep;
    }) => void) => () => void;
    cancelLiteratureSearch: (requestId: string) => Promise<{ cancelled: boolean }>;
    searchLiterature: (input: { question: string; source: LiteratureSource; citations: boolean; requestId: string; workspace: string; projectId: string }) => Promise<LiteratureSearchRun>;
    listLiteratureSearchHistory: (scope: { workspace: string; projectId: string }) => Promise<LiteratureSearchRun[]>;
    saveLiteratureSearchHistory: (input: { workspace: string; projectId: string; record: LiteratureSearchRun }) => Promise<LiteratureSearchRun[]>;
    onLiteratureSearchProgress: (callback: (data: { requestId: string; stage: string; detail: string }) => void) => () => void;
    generateLiteratureOutline: (input: { question: string; papers: AcademicSearchResult[] }) => Promise<LiteratureOutlineSection[]>;
    generateLiteratureReview: (input: { question: string; papers: AcademicSearchResult[]; outline?: LiteratureOutlineSection[] }) => Promise<LiteratureReviewDraft>;
    deepSearchPapers: (input: DeepPaperSearchInput) => Promise<DeepPaperSearchResponse>;
    getBenchmarkRadarData: (options?: { cachedOnly?: boolean; refresh?: boolean }) => Promise<BenchmarkRadarData>;
    searchConferencePapers: (input: ConferenceSearchOptions) => Promise<ConferenceSearchResponse>;
    importLocalLibraryPaper: (libraryId: string, workspace?: string) => Promise<LibraryPaper | null>;
    addLibraryPaper: (libraryId: string, paper: AcademicSearchResult) => Promise<LibraryPaper>;
    getPaperBibliography: (paperId: string) => Promise<{ paper_id: string; citekey: string; entryType: string; updated_at: string | null }>;
    setPaperBibliography: (paperId: string, patch: { citekey?: string; entryType?: string }) => Promise<{ paper_id: string; citekey: string; entryType: string; updated_at: string | null }>;
    repairLibraryPaperMetadata: (paperId: string, patch: import("./bibliography").MetadataPatch) => Promise<LibraryPaper>;
    updateLibraryPaper: (paperId: string, patch: { title?: string; reading_status?: ReadingStatus; starred?: boolean; notes?: string; tags?: string[] }, dataRoot?: string) => Promise<LibraryPaper>;
    removeLibraryPaper: (libraryId: string, paperId: string) => Promise<{ removed: boolean }>;
    getLibraryPaperReader: (paperId: string, workspace?: string, projectId?: string | null) => Promise<PaperReaderState>;
    getLibraryPaperChatThread: (paperId: string, workspace?: string, projectId?: string | null) => Promise<ResearchThreadDetail | null>;
    setLibraryPaperChatThread: (paperId: string, threadId: string, workspace?: string, projectId?: string | null) => Promise<ResearchThreadDetail | null>;
    prepareLibraryPaperReader: (paperId: string, workspace?: string, projectId?: string | null) => Promise<PaperReaderState>;
    attachLibraryPaperPdf: (paperId: string, workspace?: string, projectId?: string | null) => Promise<PaperReaderState>;
    findLibraryPaperPassages: (paperId: string, query: string, workspace?: string) => Promise<PaperPassage[]>;
    createLibraryPaperHighlight: (paperId: string, input: PaperHighlightInput, workspace?: string, projectId?: string | null) => Promise<PaperHighlight>;
    deleteLibraryPaperHighlight: (id: string, workspace?: string, projectId?: string | null) => Promise<{ deleted: boolean }>;
    translateLibraryPaperSelection: (text: string) => Promise<{ translation: string }>;
    loadLibraryGithubRepository: (url: string) => Promise<PaperRepositorySnapshot>;
    getLibraryGithubRepositoryCheckout: (url: string, workspace?: string) => Promise<RepositoryCheckout | null>;
    cloneLibraryGithubRepository: (url: string, workspace?: string) => Promise<RepositoryCheckout>;
    listLibraryGithubRepositoryCheckout: (url: string, workspace: string, directory?: string) => Promise<RepositoryCheckoutDirectory>;
    readLibraryGithubRepositoryCheckoutFile: (url: string, workspace: string, path: string) => Promise<RepositoryCheckoutFile>;
    resolveLibraryGithubRepositoryReference: (url: string, workspace: string, path: string) => Promise<{ status: "exact" | "unique" | "ambiguous" | "missing"; paths: string[] }>;
    readClipboardText: () => Promise<string>;
    writeClipboardText: (text: string) => Promise<void>;
    readClipboardImage: () => Promise<ContextImage | null>;
    saveTask: (task: { prompt: string; response: string; status?: string }) => Promise<SavedTask>;
    runAgent: (input: { prompt: string; workspace: string; paperId?: string; threadId?: string; projectId?: string; workspaceId?: string; visibility?: "project" | "private"; mode: ResearchMode; researchSkill?: "idea-spark" | "paper-to-slides"; slidesTemplate?: "light" | "dark"; mineruToken?: string; reasoningEffort?: ReasoningEffort; contextLength?: ContextLength; contextItems?: ContextAttachment[]; capabilities?: { write: "ask" | "deny"; command: "ask" | "deny" }; origin?: "research" | "paper"; backend?: AgentBackendConfig["backend"]; remoteServerId?: string; title?: string; clientRunId?: string }) => Promise<AgentRunResult>;
    getAgentBackendConfig: () => Promise<AgentBackendConfig>;
    detectHarnessCli: (input: { backend: string; binary?: string }) => Promise<HarnessCliInstallation>;
    installHarnessCli: (backend: string) => Promise<HarnessCliInstallation>;
    getHarnessInstallStatus: (backend: string) => Promise<{ phase: string }>;
    cancelHarnessInstall: (backend: string) => Promise<void>;
    loginHarnessCli: (input: { backend: string; binary?: string }) => Promise<{ opened: boolean }>;
    saveAgentBackendConfig: (input: AgentBackendConfig) => Promise<AgentBackendConfig>;
    listCodexModelCatalog: (input: AgentBackendConfig) => Promise<{ models: NativeAgentModel[]; effectiveModelId?: string }>;
    listOpenCodeModelCatalog: (input: AgentBackendConfig & { workspace?: string }) => Promise<{ models: NativeAgentModel[] }>;
    checkAgentBackend: (input: AgentBackendConfig) => Promise<{ ready: boolean; models: NativeAgentModel[]; effectiveModelId?: string; message: string }>;
    steerNativeAgent: (threadId: string, text: string, workspace?: string) => Promise<unknown>;
    answerNativeAgentQuestion: (threadId: string, questionId: string, answers: Record<string, string[]>, workspace?: string) => Promise<unknown>;
    claimApprovals: (threadId: string, claimed: boolean, workspace?: string) => Promise<{ claimed: boolean }>;
    runProactiveReply: (input: { prompt: string; context: Record<string, unknown> }) => Promise<{ text: string; model: string; provider: ModelProviderId }>;
    prepareFigurePlan: (input: { paperText: string; pdfData?: string; figureType: string; requirements: string; language: "en" | "zh"; connection?: FigureForgeConnection }) => Promise<{ plan: string; model: string; provider: string; source: "pdf" | "text" }>;
    analyzeFigureReferences: (input: { references: string[]; plan: string; model?: string; connection?: FigureForgeConnection }) => Promise<{ contract: import("./figureforge/design-contract.mjs").DesignContract; representative: number[]; imageRefs: number[] }>;
    generateFigureSvg: (input: { references: string[]; plan: string; guide: string; method: "direct" | "two-stage"; model?: string; aspect?: string; connection?: FigureForgeConnection }) => Promise<{ svg: string }>;
    generateFigureBitmap: (input: { references: string[]; plan: string; guide: string; method: "direct" | "two-stage"; model: string; aspect?: string; resolution?: string; connection?: FigureForgeConnection }) => Promise<{ image: string; requestedSize: string }>;
    reconstructFigure: (input: { image: string; width: number; height: number; model?: string; connection?: FigureForgeConnection }) => Promise<{ nodes: unknown[]; width: number; height: number }>;
    requestReconstructionEvidence: (input: { images: string[]; width: number; height: number; task: Record<string, unknown>; model?: string; connection?: FigureForgeConnection }) => Promise<Record<string, unknown>>;
    runProactiveObservation: (input: { context: Record<string, unknown>; screenshot?: { dataUrl: string; width: number; height: number } }) => Promise<ProactiveObservationResult | null>;
    captureProactiveScreenshot: () => Promise<{ dataUrl: string; width: number; height: number; bytes: number } | null>;
    cancelPaperDeepReading: (clientRunId: string) => Promise<{ cancelled: boolean }>;
    exportPaperDeepReading: (paperId: string, workspace?: string, projectId?: string | null) => Promise<{ saved: boolean; path: string }>;
    runPaperReview: (input: PaperReviewInput) => Promise<PaperReviewResult>;
    getPaperReview: (paperId: string, workspace?: string, projectId?: string | null) => Promise<StoredPaperReview | null>;
    runPaperPresentation: (input: PaperPresentationInput) => Promise<StoredPaperPresentation>;
    getPaperPresentation: (paperId: string, workspace?: string, projectId?: string | null) => Promise<StoredPaperPresentation | null>;
    revealPaperPresentation: (paperId: string, workspace?: string, projectId?: string | null) => Promise<void>;
    onPaperPresentationEvent: (callback: (payload: PaperPresentationEvent) => void) => () => void;
    cleanupPaperReviewRuns: (workspace?: string) => Promise<{ threadIds: string[] }>;
    interruptAgent: (threadId: string) => Promise<{ interrupted: boolean }>;
    approveAgentAction: (actionId: string) => Promise<AgentAction>;
    rejectAgentAction: (actionId: string) => Promise<AgentAction>;
    runTerminal: (input: { command: string; cwd?: string; actionId?: string }) => Promise<{ sessionId: string; commandRunId: string; workspace: string }>;
    stopTerminal: (sessionId: string) => Promise<void>;
    getJourneySettings: () => Promise<JourneySettings>;
    getWorkbenchSettings: () => Promise<WorkbenchSettingsSnapshot>;
    getSidebarSettings: () => Promise<{ version: number; layout: "flat" | "tabs" | "sections"; disabledCore: string[] }>;
    setCoreModuleEnabled: (id: string, enabled: boolean) => Promise<{ version: number; layout: "flat" | "tabs" | "sections"; disabledCore: string[] }>;
    setSidebarLayout: (layout: "flat" | "tabs" | "sections") => Promise<{ version: number; layout: "flat" | "tabs" | "sections"; disabledCore: string[] }>;
    getNewsSettings: () => Promise<NewsSettings>;
    setNewsSettings: (patch: Partial<NewsSettings>) => Promise<NewsSettings>;
    listNews: (filters?: { source?: string; sort?: "new" | "hot"; query?: string; savedOnly?: boolean; sinceHours?: number; limit?: number }) => Promise<NewsFeedPayload>;
    refreshNews: (input?: { force?: boolean }) => Promise<{ skipped: boolean; results: Array<{ source: string; status: string; updated: number; error?: string }> }>;
    markNewsRead: (id: string, read?: boolean) => Promise<{ ok: boolean }>;
    markAllNewsRead?: (source?: string) => Promise<{ ok: boolean }>;
    setNewsSaved: (id: string, saved: boolean) => Promise<{ ok: boolean }>;
    getPaperReviewSettings: () => Promise<PublicPaperReviewSettings>;
    savePaperReviewSettings: (patch: Partial<PublicPaperReviewSettings> & { model?: Partial<PaperReviewModelSettings> }) => Promise<PublicPaperReviewSettings>;
    listPaperReviewVenues: () => Promise<PaperReviewVenueSummary[]>;
    listPaperReviewPapers: (input?: { workspace?: string; projectId?: string }) => Promise<PaperReviewPaperSummary[]>;
    choosePaperReviewPdf: () => Promise<string>;
    stagePaperToSlidesPdf: (workspace: string, path: string) => Promise<string>;
    paperSlidesEnvironment: () => Promise<PaperSlidesEnvironment>;
    preparePaperSlidesEnvironment: () => Promise<PaperSlidesEnvironment>;
    cancelPaperSlidesEnvironment: () => Promise<{ cancelled: boolean }>;
    onPaperSlidesEnvironmentChanged?: (callback: (state: PaperSlidesEnvironment) => void) => () => void;
    prepareManuscriptReview?: (input: { projectId: string; workspaceId: string; manifestPath: string; workspace?: string; threadId?: string }) => Promise<import("./manuscript-handoff").ManuscriptReviewRequest>;
    createManuscriptRevision?: (input: import("./manuscript-handoff").ManuscriptReviewFinding) => Promise<{ thread: ResearchThreadDetail; draft: string }>;
    openManuscriptReviewPage?: (input: import("./manuscript-handoff").ManuscriptReviewFinding) => Promise<string>;
    createPaperReviewRun: (input: PaperReviewCreateInput) => Promise<{ runId: string; document: PaperReviewDocumentSummary | null; venue: { id: string; displayName: string; version: string }; model: string }>;
    getPaperReviewRun: (runId: string) => Promise<PaperReviewRunSummary | null>;
    listPaperReviewRuns: (input?: { projectId?: string; limit?: number }) => Promise<PaperReviewRunSummary[]>;
    cancelPaperReviewRun: (runId: string) => Promise<{ cancelled: boolean }>;
    deletePaperReviewRun: (runId: string) => Promise<{ deleted: boolean }>;
    exportPaperReviewRun: (runId: string) => Promise<{ saved: boolean; path: string }>;
    onPaperReviewProgress: (callback: (payload: PaperReviewProgress) => void) => () => void;
    saveWorkbenchSettings: (input: { version?: number; order: string[]; hidden: string[]; layout?: WorkbenchLayoutSnapshot }) => Promise<WorkbenchSettingsSnapshot>;
    resetWorkbenchSettings: () => Promise<WorkbenchSettingsSnapshot>;
    getWorkbenchNote: (key: string) => Promise<{ content: string; updatedAt: string | null }>;
    saveWorkbenchNote: (key: string, content: string) => Promise<{ content: string; updatedAt: string | null }>;
    deleteWorkbenchNote: (key: string) => Promise<{ deleted: boolean }>;
    openExternalUrl: (url: string) => Promise<{ opened: boolean }>;
    saveJourneySettings: (input: Partial<JourneySettings>) => Promise<JourneySettings>;
    resetJourneySettings: () => Promise<JourneySettings>;
    getJourneySummary: (threadId: string) => Promise<JourneySummarySnapshot | null>;
    summarizeJourney: (input: JourneySummaryInput) => Promise<JourneySummarySnapshot | null>;
    clearJourneySummary: (threadId: string) => Promise<{ cleared: boolean }>;
    getTerminalSettings: () => Promise<TerminalSettings>;
    saveTerminalSettings: (input: Partial<TerminalSettings>) => Promise<TerminalSettings>;
    openExternalTerminal: (input: { cwd?: string; externalTerminal?: TerminalExternalTerminal }) => Promise<{ opened: boolean; app: string; error?: string }>;
    createTerminal: (input: { cwd?: string; cols?: number; rows?: number }) => Promise<TerminalSessionInfo>;
    readyTerminal: (sessionId: string) => Promise<void>;
    writeTerminal: (sessionId: string, data: string) => void;
    resizeTerminal: (sessionId: string, cols: number, rows: number) => void;
    closeTerminal: (sessionId: string) => Promise<void>;
    onTerminalData: (callback: (payload: { sessionId: string; data: string }) => void) => () => void;
    onPtyData: (callback: (payload: { sessionId: string; data: string }) => void) => () => void;
    onPtyExit: (callback: (payload: { sessionId: string; exitCode: number; signal?: number }) => void) => () => void;
    onAgentEvent: (callback: (payload: AgentEvent) => void) => () => void;
    onPaperReviewEvent: (callback: (payload: PaperReviewEvent) => void) => () => void;
    onMenuNewChat: (callback: () => void) => () => void;
    onMenuOpenFolder: (callback: (workspace: string) => void) => () => void;
    onWorkspaceFilesChanged: (callback: (payload: { path: string }) => void) => () => void;
    onWorkspaceChangeSet: (callback: (changeSet: WorkspaceChangeSet) => void) => () => void;
}

interface WorkspaceFileEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  kind?: "text" | "markdown" | "pdf" | "image" | "binary";
  size?: number;
  modifiedAt?: string;
  children?: WorkspaceFileEntry[];
}

interface SkillCollection {
  id: string;
  name: string;
  description: string;
  skillCount: number;
}

interface SkillSummary {
  id: string;
  collectionId: string;
  collectionName: string;
  name: string;
  description: string;
  category: string;
  path: string;
}

interface SkillDetail extends SkillSummary {
  content: string;
}

type ExtensionType = "skill" | "mcp" | "plugin" | "source" | "automation" | "ui-plugin";

type ExtensionSourceType = "archimedes" | "json" | "github" | "mcp" | "npm";

interface ExtensionSource {
  id: string;
  name: string;
  type: ExtensionSourceType;
  url: string;
  query?: string;
  token?: string;
  hasToken?: boolean;
  enabled: boolean;
  builtin?: boolean;
  count?: number;
  total?: number;
  lastSync?: string;
  error?: string;
}

interface ExtensionMarketplaceItem {
  researchCategory?: import("./research-apps").ResearchAppCategory;
  id: string;
  canonicalId: string;
  name: string;
  type: ExtensionType;
  description: string;
  version: string;
  author: string;
  license: string;
  homepage: string;
  sourceUrl: string;
  permissions: string[];
  installs: number;
  size: number;
  updatedAt: string;
  source: string;
  sourceId: string;
  sourceType: ExtensionSourceType;
  files?: Array<{ path: string; content: string }>;
  config?: Record<string, unknown> | null;
  repo?: string;
  packageName?: string;
  engine?: string;
  checksums?: Record<string, string> | null;
  installed?: boolean;
  installedVersion?: string;
  installedPath?: string;
  installedScope?: "workspace" | "global" | "";
  updateAvailable?: boolean;
}

interface ResearchAppDeliveryStatus {
  status: "draft" | "preparing" | "checking" | "repairing" | "ready" | "needs-configuration" | "failed";
  error: string;
  attempts: number;
  verifiedAt: string | null;
  canRestore: boolean;
  fingerprint: string;
  checks: { path: string; status: number; passed: boolean }[];
}
interface ResearchAppRuntimeStatus {
  status: "stopped" | "starting" | "running" | "stopping" | "failed" | "invalid";
  url: string | null;
  error: string;
  logs: string;
}
interface PaperSlidesEnvironment {
  mineruConfigured?: boolean;
  harnesses?: { codex: boolean; claude: boolean };
  status: "unchecked" | "needs-setup" | "preparing" | "ready" | "failed";
  stage: string;
  error: string;
  bytes?: number;
  verifiedAt?: string;
  components: { name: string; ready: boolean; source: "managed" | "existing" | "missing" }[];
}

interface GeneratedResearchApp extends ResearchAppRuntimeStatus {
  id: string;
  name: string;
  description?: string;
  version?: string;
  category: import("./research-apps").ResearchAppCategory;
  runtime?: { kind: "static" | "python-http"; entry: string };
  environment?: string[];
  agents?: string[];
  skills?: string[];
  needsSetup?: boolean;
  frontend?: { kind: "react-vite" };
  needsBuild?: boolean;
  delivery?: ResearchAppDeliveryStatus;
  workspace: string;
  directory: string;
  installed: boolean;
  pinned: boolean;
}
interface SidebarPluginRecord {
  researchCategory?: import("./research-apps").ResearchAppCategory;
  id: string;
  name: string;
  version: string;
  section: "knowledge" | "create" | "";
  icon: string;
  entry: string;
  title?: string;
  engine?: string;
  enabled: boolean;
  installedAt?: string;
  source?: string;
  path?: string;
  error?: string;
}

interface NewsMedia {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

interface NewsItem {
  id: string;
  source: "hn" | "github" | "arxiv" | "lobsters" | "reddit" | "rss" | "x" | string;
  sourceLabel: string;
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  fetchedAt: string;
  score: number;
  comments: number;
  summary: string;
  tags: string[];
  media: NewsMedia[];
  native: Record<string, unknown>;
  clusterId: string;
  saved: boolean;
  read: boolean;
}

interface NewsRssFeed { id: string; label: string; url: string }

interface NewsRefreshState {
  status: "idle" | "ok" | "error";
  message: string;
  lastSuccessAt: string;
}

interface NewsSourceState extends NewsRefreshState {
  id: string;
  label: string;
  total: number;
  unread: number;
  subscriptions?: Array<NewsRssFeed & NewsRefreshState>;
}

interface NewsSettings {
  version: number;
  view: "feed" | "board";
  sources: Record<string, boolean>;
  rssFeeds: NewsRssFeed[];
  recommendedRssFeed: NewsRssFeed;
  reddit: { subreddits: string[]; clientId: string; clientSecret: string; configured?: boolean };
  github: { token: string; configured?: boolean };
  x: { bearerToken: string; query: string; configured?: boolean };
  tavilyQuery: string;
  watch: string[];
  mute: string[];
  cadenceMinutes: number;
  sinceHours: number;
  clustering: boolean;
}

interface NewsFeedPayload {
  items: NewsItem[];
  sources: NewsSourceState[];
  updatedAt: string;
  settings: NewsSettings;
}

interface PaperReviewModelSettings {
  mode: "agent" | "custom";
  provider: ModelProviderId;
  baseUrl: string;
  model: string;
  apiKey: string;
  configured?: boolean;
}

interface PublicPaperReviewSettings {
  version: number;
  defaultVenueId: string;
  concurrency: number;
  model: PaperReviewModelSettings;
  agentModel: PublicModelConfig;
}

interface PaperReviewVenueSummary {
  id: string;
  venue: string;
  year: number;
  track: string;
  displayName: string;
  version: string;
  pageLimit: number;
  overall: { min: number; max: number };
  confidence: { min: number; max: number };
  subdimensions: Array<{ id: string; label: string; min: number; max: number }>;
  sourceUrls: string[];
  notes: string;
}

interface PaperReviewPaperSummary {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  url: string;
  arxiv_id: string;
  pdf_url: string;
  libraryId: string;
  libraryName: string;
  projectId: string;
}

interface PaperReviewDocumentSummary {
  id: string;
  title: string;
  sourceKind: "library" | "arxiv" | "pdf" | string;
  sourceRef: string;
  pageCount: number;
  textChars: number;
}

type PaperReviewSource =
  | ({ kind: "manuscript"; manifestPath: string; workspaceId: string; workspace?: string; threadId?: string; buildId: string } & Pick<import("./manuscript-handoff").ManuscriptReviewRequest, "destination">)
  | { kind: "library"; paperId: string }
  | { kind: "arxiv"; value: string }
  | { kind: "pdf"; filePath: string };

interface PaperReviewCreateInput {
  source: PaperReviewSource;
  venueId?: string;
  workspace?: string;
  projectId?: string;
  title?: string;
}

interface PaperReviewFinding {
  text: string;
  page: number | null;
  quote: string;
  severity?: string;
}

interface PaperReviewSubdimensionScore {
  id: string;
  label: string;
  score: number;
  reason: string;
}

interface PaperReviewReviewer {
  index: number;
  targetScore: number;
  targetLabel: string;
  overallScore: number | null;
  confidence: number | null;
  summary: string;
  strengths: PaperReviewFinding[];
  weaknesses: PaperReviewFinding[];
  questions: PaperReviewFinding[];
  limitations: PaperReviewFinding[];
  subdimensions: PaperReviewSubdimensionScore[];
  evidence: Array<{ page: number | null; quote: string; supports: string }>;
  deskRejectRisk: string;
  expectedOutcome: string;
  justification: string;
  status: "complete" | "error";
  error: string;
}

interface PaperReviewCard {
  title: string;
  topic: string;
  summary: string;
  contributions: string[];
  method: string;
  experiments: string;
  claims: Array<{ claim: string; evidence: string; page: number | null; status: string }>;
  limitations: string[];
  noveltyClaims: string[];
  isResearchPaper: boolean;
  isResearchPaperConfidence: number;
  qualityGate: "pass" | "warn" | "fail";
  qualityGateReason: string;
  promptInjectionRisk: "low" | "medium" | "high";
  pageCoverage: string;
  venue: string;
}

interface PaperReviewPreflight {
  ok: boolean;
  pageCount: number;
  pagesWithText: number;
  coverage: number;
  textChars: number;
  pageLimit: number;
  pageLimitExceeded: boolean;
  injectionSignals: Array<{ id: string; sample: string }>;
  promptInjectionRisk: "low" | "medium" | "high";
  deskRejectRisk: "low" | "medium" | "high";
  warnings: string[];
}

interface PaperReviewFinal {
  summary: string;
  strengths: PaperReviewFinding[];
  weaknesses: PaperReviewFinding[];
  questions: PaperReviewFinding[];
  limitations: PaperReviewFinding[];
  reviewerDisagreement: string[];
  metaReview: string;
  overallScore: number;
  confidence: number;
  subdimensions: PaperReviewSubdimensionScore[];
  deskRejectRisk: string;
  expectedOutcome: string;
  consistencyNotes: string[];
  calibrationRationale: string;
  decision: string;
  calibratedScore: number;
  reviewerAgreement: number;
  simulated: boolean;
  venue: string;
}

interface PaperReviewSelection {
  bestJustified: number;
  optimistic: number;
  critical: number;
  validity: Array<{ index: number; score: number; guni: string[]; reason: string }>;
  rationale: string;
}

interface PaperReviewGate {
  status: "passed" | "failed";
  reason: string;
  preflight?: PaperReviewPreflight;
}

interface PaperReviewResult {
  gate: PaperReviewGate;
  preflight: PaperReviewPreflight;
  paperCard: PaperReviewCard | null;
  reviewers: PaperReviewReviewer[];
  selection: PaperReviewSelection | null;
  review: PaperReviewFinal | null;
  trace: Array<{ stage: string; detail: string; at: string }>;
  usage: { inputTokens: number; outputTokens: number };
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  venue: Record<string, unknown>;
  model: string;
  simulated: boolean;
  localPool?: { samples: number; percentile: number | null; note: string };
  document?: PaperReviewDocumentSummary;
}

interface PaperReviewRunSummary {
  manuscript?: import("./manuscript-handoff").ManuscriptReviewOrigin;
  id: string;
  documentId: string;
  projectId: string;
  sourceKind: string;
  sourceRef: string;
  paperTitle: string;
  venueId: string;
  venueVersion: string;
  model: { provider: string; baseUrl: string; model: string };
  status: string;
  stage: string;
  progress: number;
  createdAt: string;
  finishedAt: string;
  overallScore: number | null;
  calibratedScore: number | null;
  confidence: number | null;
  decision: string;
  deskRejectRisk: string;
  expectedOutcome: string;
  costTokens: number;
  durationMs: number;
  error: string;
  result?: PaperReviewResult | null;
}

interface PaperReviewProgress {
  runId?: string;
  type: string;
  stage?: string;
  progress?: number;
  detail?: string;
  index?: number;
  targetScore?: number;
}

interface ExtensionFeed {
  items: ExtensionMarketplaceItem[];
  total: number;
  sources: ExtensionSource[];
  syncedAt: string;
}

interface ExtensionPreview {
  id: string;
  filename: string;
  language: string;
  content: string;
  item: ExtensionMarketplaceItem;
}

interface ExtensionInstallResult {
  item: ExtensionMarketplaceItem;
  path: string;
  scope: "workspace" | "global";
}

interface WorkspaceFileTree {
  directory?: string;
  entries: WorkspaceFileEntry[];
  count: number;
  truncated: boolean;
}

interface ResearchArtifact {
  id: string;
  project_id?: string | null;
  thread_id: string;
  turn_id: string | null;
  path: string;
  title: string;
  kind: "image" | "pdf" | "csv" | "json" | "markdown" | "html" | "svg" | "text" | "other";
  storage?: "local" | "remote";
  sha256?: string;
  size_bytes: number;
  modified_at: string;
  version: number;
  source: "agent" | "run" | "change-set";
  created_at: string;
  updated_at: string;
  seen: boolean;
}

interface WorkspaceFilePreview {
  name: string;
  path: string;
  kind: "text" | "markdown" | "pdf" | "image" | "binary";
  size: number;
  modifiedAt: string;
  content?: string;
  previewUrl?: string;
}

interface LatexProjectSummary {
  path: string;
  title: string;
  main: boolean;
}

interface LatexTemplateSummary {
  sourceKind?: string;
  officialSourceUrl?: string;
  venues?: string[];
  previewUrl?: string;
  requirements?: string;
  sourceUrl?: string;
  year?: string;
  delivery?: string;
  id: string;
  name: string;
  category: string;
  description: string;
}

interface LatexDirectoryResult {
  name: string;
  path: string;
  type: "directory";
}

interface LatexImportResult {
  canceled: boolean;
  name?: string;
  directory?: string;
  file_count?: number;
  total_bytes?: number;
  main_path?: string;
}

interface LatexCompileDiagnostic {
  messageKey?: string;
  detail?: string;
  help?: string;
  line: number | null;
  message: string;
}

interface LatexCompileResult {
  cancelled?: boolean;
  local_compiler?: string;
  source_snapshot?: import("./manuscript-snapshot").ManuscriptBuildSnapshot;
  timed_out?: boolean;
  ok: boolean;
  engine: string;
  source_path: string;
  pdf_path: string;
  preview_url?: string;
  duration_ms: number;
  diagnostics: LatexCompileDiagnostic[];
  log: string;
}

interface WorkspaceFileChange {
  path: string;
  status: "created" | "modified" | "deleted";
  additions: number;
  deletions: number;
}

interface WorkspaceChangeSet {
  id: string;
  actionId: string;
  taskId: string;
  threadId?: string | null;
  turnId?: string;
  kind: "write" | "command";
  changes: WorkspaceFileChange[];
  createdAt: string;
}

interface TerminalSessionInfo {
  sessionId: string;
  workspace: string;
  shell: string;
  pid: number;
}

type TerminalShellProfile = "auto" | "pwsh" | "powershell" | "cmd" | "zsh" | "fish" | "bash" | "custom";
type TerminalExternalTerminal = "auto" | "windows-terminal" | "ghostty" | "wezterm" | "tabby" | "terminal" | "none";

type JourneyDefaultView = "story" | "outline";
type JourneyMapMode = "auto" | "always" | "off";
type JourneySummaryLength = "concise" | "standard" | "detailed";
type JourneySummaryModel = "current" | "economy";
type JourneyChapterDetection = "ai" | "turns";

interface JourneySummaryEpisodeInput {
  id: string;
  title: string;
  outcome: string;
  status: string;
  steps: number;
}

interface JourneySummaryChapterInput {
  id: string;
  title: string;
  summary: string;
  status: string;
  steps: number;
  episodes: JourneySummaryEpisodeInput[];
}

interface JourneySourceInput {
  id: string;
  title: string;
  url?: string;
  eventId: number;
}

type JourneyClaimStatus = "supported" | "open" | "contradicted";

interface JourneyClaim {
  id: string;
  text: string;
  status: JourneyClaimStatus;
  sourceIds: string[];
}

interface JourneySummaryInput {
  threadId: string;
  threadTitle: string;
  brief: string;
  coversTo: number;
  force?: boolean;
  sources?: JourneySourceInput[];
  chapters: JourneySummaryChapterInput[];
}

interface JourneySummaryEpisode {
  id: string;
  title: string;
  outcome: string;
}

interface JourneySummaryChapter {
  id: string;
  title: string;
  summary: string;
  episodes: JourneySummaryEpisode[];
}

interface JourneyChapterPlan {
  id: string;
  title: string;
  summary: string;
  chapterIds: string[];
}

interface JourneySummarySnapshot {
  threadId: string;
  brief: string;
  nextMove: string;
  coversTo: number;
  updatedAt: string;
  model: string;
  source: "ai" | "preview";
  summaryLength?: JourneySummaryLength;
  chapters: JourneySummaryChapter[];
  claims: JourneyClaim[];
  chapterPlan?: JourneyChapterPlan[];
}

interface JourneySettings {
  defaultView: JourneyDefaultView;
  mapMode: JourneyMapMode;
  mapChapters: number;
  mapSteps: number;
  sinceYouLeft: boolean;
  followLive: boolean;
  maxChapters: number;
  autoMerge: boolean;
  collapseCompleted: boolean;
  targetEpisodes: number;
  liveSummaries: boolean;
  episodeCadence: number;
  idleDelay: number;
  briefInterval: number;
  summaryLength: JourneySummaryLength;
  summaryModel: JourneySummaryModel;
  economyModel: string;
  updateOnTurnEnd: boolean;
  updateOnApproval: boolean;
  evidenceLedger: boolean;
  openClaims: boolean;
  maxPinned: number;
  chapterDetection: JourneyChapterDetection;
  summaryTokenBudget: number;
}

interface TerminalSettings {
  shell: TerminalShellProfile;
  customShell: string;
  fontFamily: string;
  fontSize: number;
  scrollback: number;
  externalTerminal: TerminalExternalTerminal;
  onboarded: boolean;
  platform: string;
  detectedShell: string;
  detectedShellName: string;
  externalTerminalLabel: string;
}

interface Window {
  researchDesk: ResearchDeskBridge;
}

type ReadingStatus = "unread" | "reading" | "read";
type ResearchMode = "standard" | "research" | "create" | "free-chat" | "idea-spark" | "experiment-setup" | "paper-generation" | "paper-review" | "deep-research";
type ReasoningEffort = "low" | "medium" | "high";
type ContextLength = "standard" | "extra-long";

interface ModelCapabilities {
  thinkingEfforts: ReasoningEffort[];
  contextLengths: ContextLength[];
  nativeThinking: boolean;
  contextCharacterLimits: Record<ContextLength, number>;
}

interface ResearchSource {
  url: string;
  title: string;
  startPage: number | null;
  endPage: number | null;
  excerpt?: string;
  query?: string;
  retrievedAt?: string;
}
type ContextAttachmentType = "file" | "folder" | "paper" | "repository" | "plugin" | "skill" | "image";

interface ContextImage {
  dataUrl: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  sizeBytes: number;
  width?: number;
  height?: number;
}

interface ContextPaperMetadata {
  title: string;
  authors: string[];
  year: number | null;
  abstract: string;
  url: string;
  pdfUrl: string;
}

interface PaperRepositoryFile {
  path: string;
  size: number;
  language: string;
  content: string;
}

interface PaperRepositorySnapshot {
  url: string;
  owner: string;
  repo: string;
  branch: string;
  description: string;
  homepage: string;
  language: string;
  stars: number;
  license: string;
  updated_at: string;
  retrieved_at: string;
  tree: Array<{ path: string; size: number }>;
  data_paths: string[];
  readme: string;
  files: PaperRepositoryFile[];
  audit?: boolean;
}

interface RepositoryCheckout {
  url: string;
  owner: string;
  repo: string;
  branch: string;
  commit: string;
  file_count: number;
  cloned_at: string;
}

interface RepositoryCheckoutEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  kind?: "text" | "markdown" | "binary";
  size?: number;
  modified_at?: string;
}

interface RepositoryCheckoutDirectory {
  directory: string;
  entries: RepositoryCheckoutEntry[];
  truncated: boolean;
}

interface RepositoryCheckoutFile {
  path: string;
  name: string;
  kind: "text" | "markdown" | "binary";
  size: number;
  modified_at: string;
  line_count: number;
  content: string;
}

interface ContextAttachment {
  id: string;
  type: ContextAttachmentType;
  name: string;
  path?: string;
  detail?: string;
  description?: string;
  size?: number;
  selection?: { startLine: number; endLine: number; excerpt: string };
  paper?: ContextPaperMetadata;
  repository?: PaperRepositorySnapshot;
  image?: ContextImage;
}

interface LibraryProjectSummary {
  project_id: string;
  name: string;
  library_count: number;
  paper_count: number;
}

interface ResearchLibrary {
  id: string;
  project_id?: string | null;
  name: string;
  description: string;
  color: string;
  cloud_library_id?: string | null;
  paper_count: number;
  created_at: string;
  updated_at: string;
}

interface AcademicSearchResult {
  external_id: string;
  s2_id: string;
  arxiv_id: string;
  doi: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  abstract: string;
  url: string;
  pdf_url: string;
  citation_count: number;
  source: string;
  conference?: ConferenceMetadata;
}

type ConferenceId = "icml" | "iclr" | "neurips" | "cvpr" | "iccv" | "eccv" | "acl" | "emnlp" | "aaai";
type ConferencePresentation = "oral" | "spotlight" | "poster" | "unknown";
interface ConferenceMetadata {
  id: ConferenceId;
  year: number;
  presentation: ConferencePresentation;
  decision: string;
  track: string;
  source_url: string;
  presentation_source_url: string;
  retrieved_at: string;
}
interface ConferenceSearchOptions {
  conference: ConferenceId;
  year: number;
  presentation?: ConferencePresentation | "all";
  query?: string;
  topic?: DailyDiscoveryTopic;
  offset?: number;
  limit?: number;
  forceRefresh?: boolean;
}
interface ConferenceSearchResponse {
  abstracts_pending?: boolean;
  papers: DailyPaper[];
  total: number;
  catalog_total: number;
  presentation_counts: Record<ConferencePresentation, number>;
  options: ConferenceSearchOptions;
  sources: string[];
  status: "available" | "partial" | "not_published" | "not_held";
  warnings: string[];
  fetched_at: string;
  cached: boolean;
  stale: boolean;
  has_more: boolean;
}

type DailyDiscoveryMode = "latest" | "trending";
type DailyDiscoveryRange = "7d" | "30d" | "90d" | "all";
type DailyDiscoveryTopic = "all" | "ai4ai_rsi" | "gui_compute_use" | "coding_agents" | "reinforcement_learning" | "on_policy_distillation" | "robotics_vla" | "world_models" | "reasoning_test_time" | "interpretability" | "rag" | "multimodal" | "safety" | "science" | "efficient_inference" | "generative_models" | "vision_3d" | "speech_audio";

interface DailyDiscoveryOptions {
  mode?: DailyDiscoveryMode;
  range?: DailyDiscoveryRange;
  topic?: DailyDiscoveryTopic;
  categories?: string[];
  query?: string;
  limit?: number;
  forceRefresh?: boolean;
}

interface DailyPaper extends AcademicSearchResult {
  published_at: string;
  discovered_at: string;
  categories: string[];
  upvotes: number;
  github_url: string;
  github_stars: number;
}

type ReproductionStatus =
  | "draft" | "planned" | "queued" | "provisioning" | "running"
  | "diagnosing" | "checks-passed" | "verified" | "diverged" | "blocked" | "cancelled";

type ReproductionCheck =
  | { kind: "file_exists"; path: string }
  | { kind: "file_contains"; path: string; pattern: string }
  | { kind: "command"; command: string; expect: "exit_zero" }
  | { kind: "http"; url: string; status: number }
  | { kind: "manual"; reason: string };

interface ReproductionStep {
  // Present once the executor has worked on a step: the runbook keeps the
  // verdicts and the quote behind them.
  status?: ReproductionRunStepStatus;
  evidence?: string;
  note?: string;
  id: string;
  title: string;
  detail: string;
  command: string;
  checkpoint: string;
  check: ReproductionCheck;
  source: string;
  blocked: string;
}

interface ReproductionClaim {
  id: string;
  statement: string;
  dataset: string;
  metric: string;
  expected: number | null;
  unit: string;
  tolerance: number;
  step: string;
  evidence: { page: number | null; table: string; row: string; column: string; quote: string };
}

interface ReproductionContract {
  version: number;
  summary: string;
  steps: ReproductionStep[];
  claims: ReproductionClaim[];
  entrypoint: { command: string; cwd: string; outputs: string[]; evidence: Array<{ path: string; line_count: number }>; unverified: string[] };
  environment: { python: string; cuda: string; install: string[]; system: string[]; source: string };
  repo: { url: string; commit: string; branch: string };
  notes: string[];
  env: Array<{ name: string; reason: string; source: string; required: boolean }>;
  findings: Array<{ at: string; text: string }>;
  deviations: ReproductionDeviation[];
  frozen_at: string | null;
}

interface ReproductionEnvTestResult {
  ok: boolean;
  provider?: string;
  user?: string;
  token?: string;
  role?: string;
  permissions?: number | null;
  status?: number;
  detail?: string;
}

interface ReproductionEnvItem {
  name: string;
  reason: string;
  source: string;
  required: boolean;
  hasValue: boolean;
}

interface ReproductionDeviation {
  at: string;
  attempt: number;
  step_id: string;
  from: string;
  to: string;
  reason: string;
  class: string;
}

interface ReproductionAttempt {
  id: string;
  reproduction_id: string;
  run_id: string;
  attempt_no: number;
  step_id: string;
  class: string;
  confidence: string;
  evidence: string;
  cause: string;
  fix: { target: string; command: string } | null;
  status: string;
  created_at: string;
}

interface Reproduction {
  id: string;
  paper_id: string | null;
  repo_url: string;
  title: string;
  status: ReproductionStatus;
  source: { kind?: string; paper_id?: string; repo_url?: string };
  contract: ReproductionContract | null;
  budget: { wallClockMin: number; gpuHours: number; maxFixAttempts: number };
  error: string;
  created_at: string;
  updated_at: string;
  run?: ReproductionRun | null;
  attempts?: ReproductionAttempt[];
}

type ReproductionCheckStatus = "passed" | "failed" | "needs-run" | "manual" | "blocked";

type ReproductionRunStepStatus = "pending" | "passed" | "failed" | "manual" | "blocked" | "stopped";

interface ReproductionRunStep {
  id: string;
  title: string;
  status: ReproductionRunStepStatus;
  detail: string;
  evidence?: string;
  exit_code: number | null;
  duration_ms: number;
  resolved_path?: string;
}

type ReproductionRunStatus = "running" | "verified" | "failed" | "blocked" | "manual" | "stopped" | "timeout" | "interrupted";

interface ReproductionRun {
  id: string;
  reproduction_id: string;
  status: ReproductionRunStatus;
  backend: string;
  image: string;
  steps: ReproductionRunStep[];
  log: string;
  error: string;
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ReproductionPreflight {
  commit: string;
  branch: string;
  expected_branch: string;
  branch_mismatch: boolean;
  results: Array<{ id: string; status: ReproductionCheckStatus; detail: string; resolved?: string; written?: string }>;
}

interface ReproductionCreateInput { paperId?: string | null; repoUrl?: string; title?: string; budget?: Partial<Reproduction["budget"]> }
interface ReproductionPatch { title?: string; status?: ReproductionStatus; contract?: ReproductionContract | null; budget?: Partial<Reproduction["budget"]>; error?: string; repoUrl?: string }

interface DailyDiscoveryResponse {
  papers: DailyPaper[];
  providers: string[];
  options: Required<Omit<DailyDiscoveryOptions, "forceRefresh">>;
  fetched_at: string;
  cached: boolean;
  stale: boolean;
  warning?: string;
}

interface SshServer {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  identityFile: string;
  workspace: string;
  useDocker: boolean;
  hasPassword?: boolean;
  createdAt: string;
}

interface SshServerDraft {
  id: string;
  name: string;
  host: string;
  user: string;
  port: number;
  identityFile: string;
  workspace: string;
  useDocker: boolean;
  password?: string;
}

interface SshServerTest {
  ok: boolean;
  detail: string;
}

interface DeepPaperSearchInput {
  prompt: string;
  topic?: DailyDiscoveryTopic;
  limit?: number;
}

interface DeepPaperSearchPlan {
  research_problem: string;
  domains: string[];
  methods: string[];
  tasks: string[];
  must_include: string[];
  preferred: string[];
  exclude: string[];
  year_range: { start: number | null; end: number | null } | null;
  synonyms: string[];
  queries: string[];
}

interface DeepPaperSearchResult {
  paper: AcademicSearchResult;
  relevance: "strong" | "related" | "background";
  reason: string;
  matched_terms: string[];
}

interface DeepPaperSearchResponse {
  plan: DeepPaperSearchPlan;
  results: DeepPaperSearchResult[];
  providers: string[];
  fetched_at: string;
  warning?: string;
}

interface LibraryPaper extends AcademicSearchResult {
  id: string;
  canonical_key: string;
  reading_status: ReadingStatus;
  starred: boolean;
  notes: string;
  tags: string[];
  cloud_paper_id?: string | null;
  state_updated_at?: string | null;
  created_at: string;
  updated_at: string;
  github_url: string;
  github_stars: number;
  citekey?: string;
  entry_type?: string;
}

interface PaperReaderAsset {
  paper_id: string;
  source_url: string;
  relative_path: string;
  sha256: string;
  status: "ready" | "failed" | "missing";
  error: string;
  size_bytes: number;
  page_count: number;
  truncated: boolean;
  warning: string;
  indexed_at: string;
  updated_at: string;
  preview_url?: string;
}

interface PaperReaderPage { page_number: number; text: string; }
interface PaperHighlight {
  id: string;
  paper_id: string;
  page_number: number;
  quote: string;
  start_offset: number | null;
  end_offset: number | null;
  note: string;
  color: "green" | "yellow" | "blue" | "pink" | "red";
  created_at: string;
  updated_at: string;
}
interface PaperHighlightInput {
  page_number: number;
  quote: string;
  start_offset?: number;
  end_offset?: number;
  note?: string;
  color?: "green" | "yellow" | "blue" | "pink" | "red";
}
interface PaperPassage { page_number: number; start_offset: number; end_offset: number; excerpt: string; }
interface PaperReaderState { asset: PaperReaderAsset | null; pages: PaperReaderPage[]; highlights: PaperHighlight[]; }

interface SavedTask {
  id: string;
  prompt: string;
  response: string;
  status: string;
  created_at: string;
}

interface WorkspaceSnapshot {
  workspace: string;
  tasks: SavedTask[];
  projects: ResearchProject[];
  archivedProjects: ResearchProject[];
  threads: ResearchThread[];
  archivedThreads: ResearchThread[];
  workspaces: ProjectWorkspace[];
  commands: Array<{
    id: string;
    command: string;
    cwd: string;
    status: string;
    output: string;
    exit_code: number | null;
    created_at: string;
    completed_at: string | null;
  }>;
  actions: AgentAction[];
}

interface AuthUser {
  id: string;
  email: string;
  displayName: string;
}

interface AuthProviders {
  email: boolean;
  google: boolean;
  magicLink?: boolean;
}

interface AuthState {
  configured: boolean;
  user: AuthUser | null;
  expiresAt: number;
  error: string;
  providers?: AuthProviders;
  needsConfirmation?: boolean;
}

interface LocalIdentity {
  version: 1;
  userId: string;
  displayName: string;
  deviceId: string;
  deviceName: string;
  createdAt: string;
  updatedAt: string;
}

interface CollaborationStatus {
  signedIn: boolean;
  user: { id: string; email: string; displayName: string } | null;
  baseUrl?: string;
  error?: string;
}

interface PresenceMember {
  key: string;
  userId: string;
  displayName: string;
  email: string;
  threadId: string | null;
  onlineAt: string;
}

interface CloudProject {
  id: string;
  org_id: string;
  owner_id: string;
  name: string;
  description: string;
  role: ProjectMember["role"] | null;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
}

interface CloudProjectSyncResult {
  project: ResearchProject;
  members: ProjectMember[];
  warnings?: string[];
}

interface CloudLibrarySyncResult {
  project: ResearchProject;
  libraries: ResearchLibrary[];
  warnings?: string[];
}

interface CloudAnnotationSyncResult {
  project: ResearchProject;
  warnings?: string[];
}

interface CloudThreadSyncResult {
  project: ResearchProject;
  warnings?: string[];
}

interface CloudShareLink {
  id: string;
  token: string;
  url: string;
  role: "viewer" | "commenter";
  expires_at: string;
}

interface SharedDocument {
  key: string;
  state: string;
  version: number;
  updated_at: string;
}

interface SharedRunParticipant {
  run_id: string;
  user_id: string;
  role: "driver" | "co_prompt" | "observer";
  joined_at: string;
}

interface SharedRunPrompt {
  id: string;
  project_id: string;
  run_id: string;
  author_id: string;
  body: string;
  status: "pending" | "consumed" | "rejected";
  created_at: string;
  consumed_at: string | null;
  consumed_by: string | null;
}

interface SharedRunAction {
  id: string;
  project_id: string;
  run_id: string | null;
  turn_id: string | null;
  kind: "write" | "command";
  payload_json: Record<string, unknown>;
  status: "pending" | "approved" | "rejected";
  requested_by: string;
  approved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

interface SharedAgentRun {
  id: string;
  project_id: string;
  thread_id: string;
  driver_id: string;
  status: "running" | "paused" | "completed" | "failed" | "interrupted";
  context_manifest_json: Record<string, unknown>;
  started_at: string;
  ended_at: string | null;
  participants: SharedRunParticipant[];
  actions: SharedRunAction[];
  prompts: SharedRunPrompt[];
}

interface GuestShareSnapshot {
  id: string;
  project_id: string;
  resource_type: string;
  resource_id: string;
  role: string;
  expires_at: string;
  thread?: Record<string, unknown>;
  turns?: Array<Record<string, unknown>>;
  events?: Array<Record<string, unknown>>;
  comments?: Array<Record<string, unknown>>;
}

type GitState = "none" | "empty" | "ready" | "nested" | "suspicious";
type ProjectWorkspaceKind = "shared" | "worktree" | "sandbox";

interface ResearchProject {
  id: string;
  owner_id?: string | null;
  cloud_project_id?: string | null;
  name: string;
  description: string;
  workspace_path: string | null;
  environment_id?: string | null;
  git_state?: GitState;
  git_branch?: string | null;
  chat_count: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  last_chat_at: string | null;
}

interface ProjectWorkspace {
  id: string;
  project_id: string;
  kind: ProjectWorkspaceKind;
  name: string;
  root: string;
  base_ref: string | null;
  last_session_id: string | null;
  created_at: string;
  updated_at: string;
  session_count: number;
  is_default: boolean;
}

interface ProjectMember {
  project_id: string;
  user_id: string;
  role: "viewer" | "commenter" | "editor" | "admin" | "owner";
  source?: "local" | "cloud";
  joined_at: string;
  invited_by: string | null;
  display_name: string;
  email: string;
  avatar_color: string;
}

interface AuditEvent {
  id: string;
  project_id: string | null;
  actor_id: string;
  actor_type: string;
  action: string;
  target_type: string;
  target_id: string;
  metadata_json: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface ResearchComment {
  id: string;
  project_id: string;
  resource_type: "thread" | "paper" | "review" | "artifact";
  resource_id: string;
  parent_id: string | null;
  anchor_json: string;
  anchor: Record<string, unknown>;
  body: string;
  author_id: string;
  author_name: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ResearchThread {
  id: string;
  kind?: "research" | "paper";
  harness?: "api" | "codex" | "claude" | "opencode" | "antigravity" | null;
  project_id: string;
  owner_id?: string | null;
  visibility?: "project" | "private";
  title: string;
  mode: ResearchMode;
  status: string;
  context_summary: string;
  context_summary_through_turn_id?: string | null;
  workspace_path: string | null;
  workspace_id?: string | null;
  parent_id?: string | null;
  fork_id?: string | null;
  pinned?: number | boolean;
  last_viewed_at?: string | null;
  unread_count?: number;
  pending_actions?: number;
  turn_count: number;
  created_at: string;
  updated_at: string;
  last_turn_at: string;
  archived_at: string | null;
}

type ModelProviderId = "openai" | "anthropic" | "gemini" | "glm" | "minimax" | "deepseek" | "qwen" | "moonshot" | "openrouter" | "custom";
type WebSearchProviderId = "brave" | "tavily" | "exa" | "firecrawl";
interface PublicWebSearchConfig { provider: WebSearchProviderId; hasApiKey: boolean; configuredProviders: WebSearchProviderId[] }

type ModelRole = "agent" | "proactive";

interface ModelConfigInput {
  provider: ModelProviderId;
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Proactive only: drop the dedicated model and inherit the main Agent's. */
  useAgent?: boolean;
}

interface ModelCatalogInput {
  provider: ModelProviderId;
  baseUrl: string;
  apiKey?: string;
}

interface ModelCatalogResponse {
  models: string[];
  source: "live";
}

interface PublicModelConfig {
  provider: ModelProviderId;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  source: "saved" | "environment" | "agent";
  role?: ModelRole;
  inheritedFromAgent?: boolean;
}

type ProactiveObservationAction =
  | { kind: "insert"; label: string; text: string }
  | { kind: "copy"; label: string; text: string }
  | { kind: "open"; label: string; target: "chat" | "library" | "daily" | "writing" | "files" };

interface ProactiveObservationResult {
  shouldSuggest: true;
  source: "search" | "selection" | "latex" | "citation" | "reader" | "repo" | "library" | "chat";
  title: string;
  whyNow: string;
  evidenceIds: string[];
  confidence: number;
  action: ProactiveObservationAction;
}

interface ModelConnectionResult {
  ok: boolean;
  latencyMs: number;
  resolvedModel: string;
}

interface MessageAttachment { type: ContextAttachmentType; name: string; position: number; threadId?: string; path?: string; detail?: string; size?: number; imageData?: string; }

interface ResearchThreadMessage {
  attachments?: MessageAttachment[];
  id: string;
  turn_id: string;
  role: "user" | "assistant";
  text: string;
  sources?: ResearchSource[];
  created_at: string;
}

interface ResearchTurn {
  id: string;
  thread_id: string;
  task_id: string | null;
  mode: ResearchMode;
  user_message: string;
  assistant_message: string;
  status: string;
  created_at: string;
  completed_at: string | null;
}

interface ResearchEvent {
  id: string;
  turn_id: string;
  sequence: number;
  ordinal?: number;
  type: string;
  payload: unknown;
  created_at: string;
}

interface ResearchThreadDetail extends ResearchThread {
  turns: ResearchTurn[];
  messages: ResearchThreadMessage[];
  changeSets: WorkspaceChangeSet[];
  events?: ResearchEvent[];
}

interface AgentAction {
  id: string;
  task_id: string;
  kind: "write" | "command";
  payload: { path?: string; content?: string; command?: string; cwd?: string; managedByAgent?: boolean; remoteOperation?: "ssh_remote_exec" | "ssh_remote_read" | "ssh_remote_edit"; editPreview?: { before: string; after: string }; externalAgent?: "codex" | "claude" | "opencode" | "antigravity"; change?: WorkspaceFileChange; changes?: WorkspaceFileChange[] };
  status: "pending" | "approved" | "rejected";
  created_at: string;
  resolved_at: string | null;
}

interface AgentBackendProfile {
  binary: string;
  model: string;
  effort?: string;
  permissionMode?: "read-only" | "workspace-write" | "ask" | "auto-review" | "full-access" | "accept-edits" | "plan" | "auto";
}

interface HarnessCliInstallation { installed: boolean; backend: string; binary?: string; version?: string; docsUrl: string; phase: string }
interface AgentBackendConfig extends AgentBackendProfile {
  backend: "api" | "codex" | "claude" | "opencode" | "antigravity";
  profiles?: Partial<Record<"codex" | "claude" | "opencode" | "antigravity", AgentBackendProfile>>;
}

interface NativeAgentModel { id: string; label: string; efforts?: string[]; defaultEffort?: string; isDefault?: boolean }
interface NativeAgentActivity { id: string; kind: string; title: string; detail: string; status: "running" | "completed" | "failed" | "interrupted"; output?: string }
interface NativeAgentUsage { inputTokens: number; cachedInputTokens: number; outputTokens: number; totalTokens: number; modelContextWindow: number | null; lifetimeTotalTokens?: number }
interface NativeAgentPlan { explanation: string; steps: Array<{ step: string; status: string }> }
interface NativeAgentQuestion { id: string; questions: Array<{ id: string; header: string; question: string; isSecret?: boolean; options?: Array<{ label: string; description: string }> }> }

interface AgentRunResult {
  paperChatSaveError?: string;
  threadId: string;
  turnId: string;
  taskId: string;
  response: string;
  status: string;
  error?: ModelIncompleteFailure;
  actions: AgentAction[];
  thread: ResearchThreadDetail;
}

interface WorkspaceSnapshotScanCoverage {
  entries: number;
  metadataOnly: number;
  ignoredDirectories: number;
  entryLimitReached: boolean;
  byteBudgetReached: boolean;
}

interface WorkspaceSnapshotCoverage {
  before: WorkspaceSnapshotScanCoverage;
  after: WorkspaceSnapshotScanCoverage;
}

interface ModelIncompleteFailure { code: "MODEL_RESPONSE_INCOMPLETE"; reason: string; provider: string; finishReason?: string | null }

interface AgentEvent {
  type: "status" | "tool" | "artifact" | "approval" | "assistant_delta" | "complete" | "failed" | "incomplete" | "configuration" | "interrupted" | "workspace_change" | "native_activity" | "native_usage" | "native_plan" | "native_diff" | "native_question" | "native_question_resolved" | "native_approval_resolved" | "native_steer" | "graph_update" | "graph_update_pending" | "experiment_run";
  title: string;
  detail: string;
  threadId?: string;
  turnId?: string;
  delta?: string;
  clientRunId?: string;
  error?: ModelIncompleteFailure;
  action?: AgentAction;
  changeSet?: WorkspaceChangeSet;
  snapshotCoverage?: WorkspaceSnapshotCoverage;
  toolCall?: { id?: string; name?: string; source: string; status: "running" | "completed" | "failed" | "interrupted"; durationMs: number };
  activity?: NativeAgentActivity;
  usage?: NativeAgentUsage | null;
  plan?: NativeAgentPlan;
  diff?: string;
  question?: NativeAgentQuestion;
  questionId?: string;
  graph?: ResearchGraphUpdate;
  experimentRun?: ExperimentRun;
}

interface PaperReviewInput {
  paper: Pick<LibraryPaper, "id" | "title" | "authors" | "year" | "venue" | "abstract" | "url" | "pdf_url">;
  pageCount: number;
  workspace: string;
  projectId?: string | null;
  reasoningEffort?: ReasoningEffort;
  contextLength?: ContextLength;
  contextItems?: ContextAttachment[];
  clientRunId?: string;
}

interface PaperReviewAgentResult {
  id: "related" | "method" | "experiments" | "limitations";
  title: string;
  status: "complete" | "error";
  response: string;
  error: string;
  repaired: boolean;
  run: AgentRunResult | null;
}

interface PaperReviewResult {
  reading?: PaperDeepReadingReport;
  readingHtml?: string;
  specialists: PaperReviewAgentResult[];
  supervisor: { verdict: "ready" | "repair"; repairTargets: string[]; reason: string; run: AgentRunResult | null };
  summary: { response: string; run: AgentRunResult | null } | null;
  error?: string;
  agentRuns: AgentRunResult[];
}

interface PaperDeepReadingReport {
  version: 1;
  skill: { id: "paper-deep-reading"; name: string };
  title: { zh: string; en: string };
  subtitle: { zh: string; en: string };
  pageCount: number;
  sourceDigest: string;
  assets: Array<{ id: string; path: string; width: number; height: number; page: number; label: string; alt: { zh: string; en: string }; source: { zh: string; en: string } }>;
  sections: Array<{ id: string; title: { zh: string; en: string }; blocks: Array<Record<string, unknown>> }>;
  warnings: Array<{ zh: string; en: string }>;
}

interface StoredPaperReview {
  reading?: PaperDeepReadingReport;
  readingHtml?: string;
  readingError?: string;
  readingWarning?: string;
  specialists: Array<Pick<PaperReviewAgentResult, "id" | "title" | "status" | "response" | "error" | "repaired">>;
  audit: string;
  summary: string;
  created_at: string;
  updated_at: string;
}

type PaperPresentationSection = "background" | "related_work" | "method" | "experiments" | "limitations";

type PaperPresentationLayout = "outline" | "editorial" | "figure-led" | "split" | "process" | "comparison" | "metrics" | "boundaries";

interface PaperPresentationVisualItem {
  label: string;
  value: string;
  detail: string;
}

interface PaperPresentationSlide {
  id?: string;
  section: PaperPresentationSection;
  layout?: PaperPresentationLayout;
  title: string;
  lead?: string;
  summary?: string;
  bullets: string[];
  takeaway: string;
  speaker_notes?: string;
  source?: {
    page: number;
    label: string;
    kind: "figure" | "table" | "diagram" | "text" | "page";
    figure: string;
    panel: string;
    focus: "full" | "top" | "middle" | "bottom" | "left" | "right";
    crop?: { x: number; y: number; width: number; height: number } | null;
  };
  visual?: {
    kind: "source" | "outline" | "process" | "comparison" | "metrics" | "boundaries";
    items: PaperPresentationVisualItem[];
  };
  page: number;
}

interface PaperPresentation {
  skill: { id: "paper-presentation" | string; name: string; description: string; version: number };
  title: string;
  subtitle: string;
  source_sufficiency?: "full-paper" | "partial-paper" | "review-grounded";
  generation_mode?: "review" | "paper";
  slides: PaperPresentationSlide[];
  artifact?: {
    kind: "pptd" | "pptx";
    pptd_path?: string;
    pptx_path: string;
    pdf_path: string;
    page_count: number;
    validation: "passed" | "rendered";
    renderer?: "native-pptx";
    preview_url?: string;
    missing?: boolean;
  };
}

interface StoredPaperPresentation extends PaperPresentation {
  source_review_updated_at: string;
  created_at: string;
  updated_at: string;
}

interface PaperPresentationInput {
  paper: Pick<LibraryPaper, "id" | "title" | "authors" | "year" | "venue" | "abstract" | "url" | "pdf_url">;
  pageCount: number;
  workspace: string;
  projectId?: string | null;
  reasoningEffort?: ReasoningEffort;
  contextLength?: ContextLength;
  contextItems?: ContextAttachment[];
  language?: "en" | "zh";
  sourceMode?: "review" | "paper";
  clientRunId?: string;
}

interface PaperPresentationEvent {
  paperId: string;
  clientRunId: string;
  detail: string;
  kind?: "page-ready";
  page?: {
    index: number;
    total: number;
    pdfPath: string;
    pptxPath: string;
    validation: "passed" | "rendered";
    preview_url: string;
  };
  presentation?: Pick<PaperPresentation, "title" | "subtitle" | "source_sufficiency" | "generation_mode" | "slides">;
}

interface PaperReviewEvent {
  type: "stage" | "activity";
  stage?: "source" | "plan" | "figures" | "chapter" | "audit" | "specialists" | "specialist_started" | "specialist_complete" | "specialist_failed" | "supervisor" | "repair" | "summary" | "complete";
  reviewerId?: "related" | "method" | "experiments" | "limitations";
  title?: string;
  detail: string;
  response?: string;
  clientRunId?: string;
}

interface BenchmarkRadarRecord {
  id: string;
  name: string;
  title: string;
  description: string;
  oneLine: string;
  releasedAt: string;
  readiness: string;
  area: string;
  primaryDomain: string;
  topics: string[];
  capabilities: string[];
  capabilityGroups: string[];
  directions: string[];
  authors: string[];
  publication: { status: string; venue: string };
  links: Record<string, string>;
  attention: { githubStars: number | null; hfPaperUpvotes: number | null; datasetDownloads: number | null };
  attentionScore: number | null;
  attentionRank: number | null;
  forecast: number | null;
  forecastReason?: string;
  forecastConfidence?: string;
  forecastHorizon?: string;
}

interface BenchmarkRadarDirection {
  id: string;
  name: string;
  section: string;
  count: number;
}

interface BenchmarkRadarData {
  fetchedAt?: string;
  refreshError?: string;
  source: "local" | "remote" | "cached" | "bundled";
  sourceRoot: string;
  updatedAt: string;
  radar: BenchmarkRadarRecord[];
  library: BenchmarkRadarRecord[];
  directions: BenchmarkRadarDirection[];
}

interface LiteratureReviewDraft { sections: Array<{ title: string; paragraphs: Array<{ text: string; sources: number[]; evidence: Array<{ source: number; quote: string }> }> }>; limitations: string; }

type LiteratureSource = "openalex" | "arxiv" | "semantic-scholar" | "crossref" | "pubmed";
interface LiteratureOutlineSection { title: string; description: string; sources: number[]; }
interface LiteratureSearchRun { id: string; question: string; source: LiteratureSource; createdAt: string; history: Array<{ query: string; count: number; round: number; error?: boolean }>; totalCandidates: number; results: Array<{ paper: AcademicSearchResult; score: number | null; reason: string; lanes: string[] }>; edges: Array<{ from: string; to: string }>; warnings: string[]; selected?: number[]; outline?: LiteratureOutlineSection[]; draft?: LiteratureReviewDraft; draftPapers?: AcademicSearchResult[]; }
