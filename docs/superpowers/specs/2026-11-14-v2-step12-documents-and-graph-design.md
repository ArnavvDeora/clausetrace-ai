# Step 12: documents and the knowledge graph

**Status:** approved 2026-11-14. **Evaluation:** 2026-12-05.

## Goal

Teams keep what they know in two places: meetings, which ClauseTrace already remembers, and documents (policies, runbooks, specs), which it does not.

This step does three things:
1. It lets a team upload documents into the same memory as its meetings.
2. It flags a decision that conflicts with a document while the meeting is still going.
3. It shows the whole memory as a graph you can click through, where every edge leads back to a quote.

## Decisions

| Question | Choice | Why |
|---|---|---|
| What the graph is built from | Structured data ClauseTrace already holds | Accurate, and costs no extra model calls. Every edge has evidence. Model-extracted triples would be token-hungry on the Groq free tier, noisy, and hard to evaluate. |
| Conflicts with documents | Flagged live by the existing contradiction checker | It is a strong demo moment, and it reuses checked code and its evaluation. |
| Model calls at upload | None | Parsing, splitting, embedding (local MiniLM) and entity extraction are all local. |

## 1. Upload

- **Route:** `POST /api/documents?name=<file name>`, with the file as the raw request body (changed during build; the draft said a multipart request with a `file` field). No multipart parser, and nothing is written to disk. Viewer or service role; the org comes from the token.
- **Formats:**

  | Format | Parsed with | Location of a passage |
  |---|---|---|
  | PDF | `unpdf` | page number |
  | DOCX | `mammoth` (as raw text with headings) | nearest heading |
  | `.md`, `.txt` | as-is | nearest Markdown heading |

- **Limits:** at most 10 MB and 400 passages per document.
- **Refusals:**
  - 415 for an unsupported type;
  - 413 for a file that is too large, always as JSON `{ error: 'too_large', message: 'Files can be up to 10 MB.' }`, including when the body parser itself refuses it (changed during build). The browser also refuses a file over 10 MB before sending it;
  - 422 "No text found. Is it a scanned PDF?" when extraction yields fewer than 20 words.
- **Splitting** (`splitPassages`) is pure and deterministic:
  - Paragraphs are packed into passages of 150–250 words.
  - A passage never crosses a heading or a page.
  - A paragraph longer than 250 words is split at sentence ends: only at whitespace after end punctuation, so the text is never rewritten ("99.9%", "v2.1" and a leading "..." stay as written; changed during build).
  - Each passage carries `locator`, for example `p. 4` or `p. 4 · Retention`, or `Retention` for formats without pages.
- **Storage:**
  - one `knowledge_docs` row per passage (changed during build; the draft said one row per document), each with `source = 'DOCUMENT'`, `title` = the file name, and `source_url = document://<documentId>`;
  - one `knowledge_chunks` row per passage, with `kind = 'PASSAGE'` and the new `locator` column;
  - `doc_entities` from the existing extractor, after which IDF is refreshed;
  - a `documents` row: id, org_id, doc_id, filename, mime, bytes, pages, passages, uploaded_at.
- **Re-upload and delete:** uploading the same file again (same content hash) returns the existing document. `DELETE /api/documents/:id` cascades to the doc, its chunks and its entities.
- **Listing:** `GET /api/documents` lists the team's documents.

## 2. Using documents

- **Retrieval:**
  - `DOCUMENT` joins the source lists of Q&A and live suggestions. The brief is unchanged (changed during build): it reads decisions only, and adding documents would mislabel them, so documents reach it only through Q&A and suggestions.
  - A match carries `locator` from the chunk that matched.
  - A citation reads "file · locator", for example `data-policy.md · Retention` or `runbook.pdf · p. 1` (changed during build; the draft said `Data policy.pdf, p. 4`). A live document card shows no "Root cause" section: the locator is already in the citation.
- **Live conflicts:**
  - The checker's candidates become earlier decisions *plus* the team's nearest document passages. A passage counts only at cosine ≥ 0.55, the same scale as decisions.
  - The nearest passages (`nearestPassages`, `DOCUMENT_CANDIDATES` of them) come from an exact scan of the team's `DOCUMENT` passages, not the semantic arm (changed during build). With the HNSW index, pgvector filters after about 40 global candidates, and a team's few passages were crowded out by the public corpus.
  - The prompt names the two kinds: "Earlier decisions and documented rules".
  - The verdicts and the "a new value is an update" rule are unchanged.
  - The event gains `against: {kind: 'decision' | 'document', title, locator?, excerpt}`.
  - The UI says "conflicts with Data policy.pdf, p. 4" and quotes the passage.
- **Persistence:** every non-consistent verdict is stored in a new `memory_conflicts` table: org_id, meeting_id, decision text, segment ids, relation, reason, against_doc_id, created_at. There is no `against_chunk_id` (changed during build): each passage is its own `knowledge_docs` row, so `against_doc_id` already names it. The graph reads it.
- **Replay (changed during build):** conflict cards replay from the meeting's in-memory history. Reading `memory_conflicts` for meeting history is not wired yet; that is future work.

## 3. Knowledge graph

`GET /api/graph?days=90&focus=<nodeId>` is built from SQL on each request, with no graph store.

**Nodes:**

| Type | Id | Label |
|---|---|---|
| person | `person:<name>` | speaker or owner name |
| meeting | `meeting:<id>` | title |
| decision | `decision:<meetingId>:<i>` | decision text |
| action | `action:<id>` | action item text |
| document | `document:<id>` | file name |
| topic | `topic:<type>:<value>` | entity value |

**Edges:**

| Edge | Comes from |
|---|---|
| `spoke_in` (person → meeting) | segments.speaker |
| `decided_in` (decision → meeting) | meeting notes |
| `owns` (person → action) | action_items.owner |
| `action_of` (action → meeting) | action items |
| `mentions` (meeting / document → topic) | entities, doc_entities |
| `contradicts` / `updates` (decision → decision or document) | memory_conflicts |

**Rules:**
- Only the team's own data is included, within the last `days`. Documents are exempt from the `days` window (changed during build): a policy uploaded long ago still governs.
- A topic is kept only when it links two or more nodes.
- The graph is capped at 300 nodes. Topics are dropped first, then the oldest meetings.
- With `focus`, the response is that node and its neighbours two hops out.
- A conflict whose decision was reworded at close, or whose meeting is still live, matches no `decisions` row. It appears as its own decision node, `decision:conflict:<meetingId>:<n>`, labelled with the conflict's decision text, linked `decided_in` to its meeting and carrying the reason as evidence (changed during build).
- Each node carries `evidence`:
  - for a decision, the cited transcript lines;
  - for a document, its first passages;
  - for a conflict edge, the reason and both texts.

**Web:**
- A "Graph" view on the team page, drawn with d3-force in SVG (changed during build; the draft said `react-force-graph-2d`).
- Nodes are coloured by type, with toggles to filter by type and a search box.
- Clicking a node opens a side panel with its evidence and links: open the meeting, open the document. A document node links to `/#document-<id>` in the front-page Documents list, which scrolls to it (changed during build): the original files are not kept, so there is nothing else to open.

## 4. Testing

- **Unit:**
  - `splitPassages`: headings, pages, long paragraphs, tiny docs.
  - Parsers, against fixture PDF, DOCX and Markdown files in `fixtures/docs/`.
  - Graph pruning and capping.
  - The contradiction checker with a document candidate (FakeLlm), and the event shape.
- **Database tests:**
  - Upload stores and retrieves passages; Q&A cites a document.
  - Delete cascades.
  - Org isolation.
  - Graph SQL on seeded meetings, documents and conflicts.
  - `memory_conflicts` written.
- **Web:** component tests for the documents panel, the conflict card with a document, and the graph side panel. The canvas itself is not unit-tested.
- **e2e:** upload `fixtures/docs/data-policy.md`, ask "how long do we keep logs?", and see a citation to `data-policy.md`.
- **Evaluation, later, when Groq allows:** 12 "decision vs document passage" pairs added to `contradictions.jsonl`, 4 per class, marked `against: document`.

## Out of scope

- Discord file upload.
- OCR of scanned PDFs.
- Editing documents in ClauseTrace.
- Model-extracted fact triples.
- Per-document permissions within a team.
