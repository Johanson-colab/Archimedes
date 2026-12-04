# Main Agent: read Research App materials and conversations

Tracking and scope approval: [#467](https://github.com/Johanson-colab/Archimedes/issues/467).
The user requested that the main Agent access Research App materials and conversations.
This phase exposes saved content through read-only tools. It does not grant App writes,
execute Apps, invoke an App's Agent, or load every App into the model context.

## Try it

In a main Work conversation with the corresponding project selected:

- “查一下 Library 里和 Agent Memory 相关的论文，并结合我的标注总结。”
- “读取我和这篇论文的历史对话，看看之前讨论过哪些局限。”
- “找出 Literature Review 上次保存的综述草稿，列出引用来源。”
- “列出哪些 Research Apps 的资料可以读取。”
- “总结我在自定义 App 中已经保存的分析资料和 Agent 对话。”

The Agent discovers Apps, searches a selected App, then retrieves specific results.
Tool calls/results appear in the existing activity stream and persist as normal
conversation events. Unsupported or unsaved content is reported explicitly.

## Coverage

| App | Readable content |
| --- | --- |
| Library | Project papers, current user's notes, visible highlights, previously indexed PDF text, and accessible linked paper conversations |
| Literature Review | Saved search questions/results, selected papers, outline, review draft and its references |
| Created Research Apps | Explicitly published resource/chat snapshots, plus completed host `requestAgent` exchanges saved after this change |
| Other built-in Apps | Discovered with `readable: false` until a content adapter is implemented |

Library material is checked against membership in the current project's library.
Paper conversations also respect thread visibility and ownership. A paper metadata
read is not a full-paper read; indexed pages must be requested separately. Tool
output identifies its App, resource, project, revision and page/turn when applicable.
Conversation answers and generated drafts remain reported content, not verified
experiment evidence. No raw native backend session identifiers are exported by
the new tool migration marker.

For Literature Review, the adapter uses the same execution-workspace/project history
scope as the page. Generated Apps use the owning data workspace (as the App host
does), including when the main Agent executes in a separate project worktree.
App snapshots additionally separate local users. No caller-provided workspace,
project or user override is accepted by the read tool schemas.

## Tools and bounds

- `list_research_apps {}` returns metadata and coverage only.
- `search_research_app_content {app_id, query?, kind?, offset?, limit?}` returns at
  most 20 source summaries. `next_offset` continues the search.
- `read_research_app_content {app_id, resource_id, part?, offset?, limit?}` returns
  at most 24,000 characters. Continue `next_offset` within the same part.
  Library `paper:<id>` part 0 contains metadata/notes/up to 200 visible highlights;
  parts 1..N read saved indexed pages. `chat:<paper-id>` parts read individual
  turns. `next_part` and `total_parts` describe navigation.

The Agent can read in Standard as well as Research mode. API sessions use the tool
registry; Codex receives native dynamic read tools, preserving its selected sandbox
policy. A legacy Codex chat acquires the new tool set once by starting a new native
session with saved visible conversation context. Native hidden reasoning/tool history
is not imported; exceeding the visible-history budget fails explicitly before sending.
Subsequent turns resume that updated session.

Claude Code/OpenCode use the existing leased, authenticated local mailbox bridge,
limited to these three read operations. The bridge is created per turn and cleaned
up on completion/cancellation. Native shell approvals still apply; a denied bridge
does not fall back to database scraping. The new App bridge includes a PowerShell
command prefix for Windows; the separate experiment bridge's platform restrictions
are unchanged. Windows has not received native-provider testing in this change.

## Sharing from a generated App

New scaffolds include this SDK operation:

```ts
import { publishContext, useHostContext } from './archimedes/sdk';

// Invoke after the user saves/shares a visible document, analysis or chat.
await publishContext({
  id: 'analysis-summary',
  title: 'Saved analysis summary',
  kind: 'resource', // or 'conversation'
  text: savedSummary,
});
```

An App does not need an Agent backend to publish a resource. The parent validates
the active frame and origin; the host selects the App/workspace and current project.
The SDK also supplies `projectId` via `useHostContext()` so App authors can partition
their own state. Changing project remounts the App host.

Use stable IDs to replace snapshots. Each snapshot permits up to 100,000 text
characters. At most 100 recent records and 2 MiB are retained per App/project/user;
oldest snapshots are removed first. Completed `requestAgent` exchanges preserve
the original user prompt and visible assistant response, with an explicit truncation
marker when needed. Denied/failed native requests and internal validation requests
are not recorded as successful conversations. If saving a completed response fails,
the host reports an error; the native session is not replayed automatically.

Records live in the App's `.data/archimedes-context/` directory, excluded from
runtime source fingerprints. Deleting the App moves its records to the same Trash
recovery bundle. Reads never start the App, invoke its Python/JS code or access
Environment vault credentials.

Existing Apps with arbitrary localStorage, databases or provider chats must adopt
`publishContext` before those materials become available. Earlier one-shot App Agent
responses were not stored and cannot be reconstructed by this feature. Files and
binary artifacts are not automatically uploaded or decoded. Do not publish secrets,
hidden system prompts or unsaved edits.

## Verification

```sh
node --test electron/research-app-access.test.cjs \
  electron/research-app-agent-access.test.cjs \
  electron/research-app-view.test.cjs electron/research-app-ipc.test.cjs \
  electron/agent/codex-native.test.cjs
npm run lint
npm test
npm run build
npm run check:theme
# Optional live check: authenticated Codex CLI, synthetic data, ephemeral session.
node scripts/check-research-app-access.cjs
```

Tests use temporary real workspace databases, indexed pages, paper conversations,
saved review history and generated App snapshots. API responses/native peers are
deterministic fixtures; Claude/OpenCode bridge tests execute the actual bridge CLI.
No production paper data or provider API is used by these automated tests.
An additional opt-in live Codex run passed all three operations using synthetic
Library content and a confirmed ephemeral native session. Claude/OpenCode provider
inference was not run live; their routing is covered by protocol/CLI tests.
This change has no new visible layout: UI edits pass project scope and messages.
Before/after evidence is therefore the read-access tests and tool-event output,
rather than screenshots of an unchanged screen.

Recorded checks: 51 focused tests passed. Full suite: 1,761 passed, seven skipped,
one failed out of 1,769. The failure is the existing local LaTeX compilation smoke
test missing `phvr7t.tfm`, previously reproduced on unchanged main. Lint, renderer
build, theme checks and diff whitespace checks passed.
