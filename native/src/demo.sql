-- The reader needs only this subset of the desktop workspace schema.
CREATE TABLE research_projects (id TEXT PRIMARY KEY, name TEXT);
CREATE TABLE project_members (project_id TEXT, user_id TEXT, role TEXT, PRIMARY KEY(project_id, user_id));
CREATE TABLE project_workspaces (
    id TEXT PRIMARY KEY, project_id TEXT, name TEXT, kind TEXT, created_at TEXT
);
CREATE TABLE research_threads (
    id TEXT PRIMARY KEY, project_id TEXT, workspace_id TEXT, owner_id TEXT,
    visibility TEXT, kind TEXT, title TEXT, pinned INTEGER, updated_at TEXT, archived_at TEXT
);
CREATE TABLE paper_chat_threads (thread_id TEXT);
CREATE TABLE research_turns (
    id TEXT PRIMARY KEY, thread_id TEXT, user_message TEXT, assistant_message TEXT, created_at TEXT
);
CREATE INDEX idx_research_turns_thread ON research_turns(thread_id, created_at);

INSERT INTO research_projects VALUES ('research', 'Research lab');
INSERT INTO project_members VALUES ('research', 'local-user', 'owner');
INSERT INTO project_workspaces VALUES
    ('main', 'research', 'Evaluation', 'shared', '2026-12-01'),
    ('reading', 'research', 'Reading notes', 'sandbox', '2026-12-02');
INSERT INTO research_threads VALUES
    ('evaluation', 'research', 'main', 'local-user', 'project', 'research', 'Evaluation reliability', 1, '2026-12-12T10:20:00Z', NULL),
    ('sampling', 'research', 'main', 'local-user', 'project', 'research', '样本选择与偏差', 0, '2026-12-11T09:15:00Z', NULL),
    ('metrics', 'research', 'main', 'local-user', 'private', 'research', 'Metrics for paired runs', 0, '2026-12-10T15:01:00Z', NULL),
    ('pilot', 'research', 'main', 'local-user', 'project', 'research', 'Pilot study notes', 0, '2026-12-02T11:22:00Z', '2026-12-03'),
    ('replication', 'research', 'reading', 'local-user', 'project', 'research', '复现实验的记录方法', 0, '2026-12-08T12:12:00Z', NULL),
    ('literature', 'research', 'reading', 'local-user', 'project', 'research', 'Literature review', 0, '2026-12-07T08:32:00Z', NULL);
INSERT INTO research_turns VALUES
    ('e1', 'evaluation', 'How can we tell whether a model improved or the evaluation changed?',
     'Run both models on the same examples and keep the scoring rules fixed. Save the raw responses so we can check disputed cases.

Then score those saved responses with both versions of the evaluator. A score change on an identical response points to a change in the evaluation.', '2026-12-12T10:00:00Z'),
    ('e2', 'evaluation', '如果两个评分器意见不同，下一步怎么做？',
     '先把分歧样本匿名交给独立评审，再随机抽取一部分评分一致的样本复核。这样也能发现两个评分器都漏掉的问题。', '2026-12-12T10:20:00Z'),
    ('s1', 'sampling', '怎样避免只抽到容易的样本？', '按任务类型和难度分层，再从每层随机抽样。', '2026-12-11'),
    ('m1', 'metrics', 'What should we report?', 'Report the paired score differences and their uncertainty. Include how often each model wins or ties.', '2026-12-10'),
    ('p1', 'pilot', 'What did the pilot test?', 'We tested whether a second reviewer could reproduce the labels from the written rubric.', '2026-12-02'),
    ('r1', 'replication', '复现时优先记录哪些信息？', '保留数据版本、代码提交、依赖版本和随机种子，并把每次运行的输出单独保存。', '2026-12-08'),
    ('l1', 'literature', 'How should I organize the reading list?', 'Group papers by research question. For each paper, record its evidence, limitations and one result worth replicating.', '2026-12-07');
