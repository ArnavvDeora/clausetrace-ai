import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Pool } from 'pg';
import { ENTITY_TYPES } from '@clausetrace/extract';
import { PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';
import type { Match, SearchRequest } from './retrieval/search.js';
import {
  createMeeting,
  discardMeeting,
  getMeeting,
  setConsentMessageId,
  setMeetingType,
  listMeetings,
} from './db/meetings.js';
import { readPostmortem } from './db/postmortems.js';
import { readSummary } from './db/memory.js';
import type { Answer } from './qa.js';
import { openActionItems, setActionItemStatus } from './db/actions.js';
import {
  createStudySession,
  recordStudyEvent,
  finishStudySession,
  STUDY_EVENT_KINDS,
  STUDY_CONDITIONS,
} from './db/study.js';
import { signJwt } from './auth/jwt.js';
import { createAuthenticator, type Authenticator } from './auth/session.js';
import { mountPublicTeamRoutes, mountTeamRoutes } from './routes/team.js';
import { mountAccountRoutes, mountPublicAccountRoutes, type AccountRouteDeps } from './routes/accounts.js';
import { checkRole, principalOf, requireRole, type AuthedRequest } from './auth/roles.js';
import type { AgendaItem, Brief, TaskUpdateEvent } from '@clausetrace/shared';
import { readAgenda, readBrief, saveAgenda } from './db/briefs.js';
import type { TicketService } from './pipeline/ticket-service.js';
import { readNotes } from './db/notes.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { findMeetingByExternal, linkPlatform } from './db/platforms.js';
import { mountDocumentRoutes } from './routes/documents.js';
import { mountMeetingDocumentRoutes } from './routes/meeting-documents.js';
import { MAX_ATTACHED, attachDocument, documentsInOrg } from './db/meeting-documents.js';
import { mountTaskRoutes } from './routes/tasks.js';
import { mountGlossaryRoutes } from './routes/glossary.js';
import { mountGraphRoutes } from './routes/graph.js';
import { mountAnalyticsRoutes } from './routes/analytics.js';
import type { DocumentIngest } from './documents/ingest.js';
import { platformOfUrl, recallWebhookEvent, type RecallClient } from './integrations/recall.js';
import { createMeetingCloser, type ClosedMeeting, type MeetingCloser } from './pipeline/close.js';

/** Constant-time, so a forger cannot learn a signature one byte at a time. */
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Postgres raises 22P02 on a malformed uuid, which would surface as a 500 and read
 *  as an outage rather than as the bad request it is. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CreateMeetingSchema = z.object({
  orgId: z.string().uuid(),
  title: z.string().min(1),
  severity: z.string().min(1).default('SEV-3'),
  channelId: z.string().min(1).nullish(),
  type: z.enum(PLAYBOOK_IDS).optional(),
  agenda: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
  /** A Meet, Teams or Zoom link: Recall's bot joins it and streams the audio to us. */
  meetingUrl: z.string().url().max(2000).optional(),
  /** The team's documents this meeting should use (spec §4); checked before anything is created. */
  documentIds: z.array(z.string().uuid()).max(MAX_ATTACHED).optional(),
});

/** A whole agenda, replaced at once: what a person edits is a list of lines. */
const AgendaSchema = z.object({ items: z.array(z.string().trim().min(1).max(200)).max(12) });
const BriefRequestSchema = z.object({ topic: z.string().trim().min(1).max(200), orgId: z.string().uuid().optional() });

/** Items whose text did not change keep their progress; new ones start pending. */
const mergeAgenda = (texts: string[], existing: AgendaItem[]): AgendaItem[] =>
  [...new Set(texts)].map(
    (text) => existing.find((a) => a.text === text) ?? { text, status: 'pending', segmentIds: [] },
  );

const StudySessionSchema = z.object({
  participant: z.string().min(1),
  condition: z.enum(STUDY_CONDITIONS),
  scenario: z.string().min(1),
});

const StudyEventSchema = z.object({
  kind: z.enum(STUDY_EVENT_KINDS),
  payload: z.string().nullish(),
});

const StudyFinishSchema = z.object({
  confidence: z.number().int().min(1).max(5).nullish(),
  susScore: z.number().min(0).max(100).nullish(),
});

const ConsentSchema = z.object({
  messageId: z.string().min(1),
});

const SearchSchema = z.object({
  situationText: z.string().min(1),
  entities: z
    .array(z.object({ type: z.enum(ENTITY_TYPES), canonicalValue: z.string().min(1) }))
    .default([]),
  limit: z.number().int().min(1).max(50).optional(),
});

const LINK_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Matches no org: with auth off, a corpus-only search has no team to include. */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export interface ServerDeps {
  pool?: Pool;
  /** Turns an uploaded file into team memory. Absent, uploads are 501. */
  documents?: DocumentIngest;
  /**
   * HS256 secret for the org-scoped JWT. Absent means development: no token is
   * required and every request is served. Auth that cannot be turned off makes the
   * demo path a second system nobody exercises, so the api announces which mode it
   * is in rather than hiding the difference.
   */
  authSecret?: string;
  /** Origin permitted to call the api from a browser. Defaults to CORS_ORIGIN, then any. */
  corsOrigin?: string;
  /** Starts (or no-ops on) a stream consumer for this meeting. */
  onConsume?: (meetingId: string) => void;
  /**
   * Notified after a meeting is created, so ingestion can be provisioned. `platform`
   * says where its audio comes from when that is not Discord or the worker's default.
   */
  onMeetingOpened?: (meetingId: string, channelId: string | null, platform?: PlatformJoin) => void;
  /** Documents were newly attached to a meeting: their summaries are made in the background. */
  onDocumentsAttached?: (meetingId: string, documentIds: string[]) => void;
  /** Notified after a meeting is closed, so ingestion can be torn down. */
  onMeetingClosed?: (
    meetingId: string,
    channelId: string | null,
    info?: { closedAt: string; reason: string; mttrSeconds: number },
  ) => void;
  /** Closes meetings for every path; built from `pool` and `onMeetingClosed` when absent. */
  closer?: MeetingCloser;
  /** Notified after a person sets the meeting's type, so the room sees it change. */
  onMeetingTypeChanged?: (meetingId: string, type: PlaybookId) => void;
  /** Answers a question from the org's memory. Absent, /api/ask is 501. */
  ask?: (q: { orgId: string; question: string; excludeMeetingId?: string }) => Promise<Answer>;
  /** Runs hybrid retrieval. Absent in deployments with no corpus loaded. */
  search?: (req: SearchRequest) => Promise<Match[]>;
  /** Prepares the team for a meeting about a topic. Absent, /api/brief is 501. */
  brief?: (q: { orgId: string; topic: string; excludeMeetingId?: string }) => Promise<Brief>;
  /** Files action items in the team's tracker. Absent: GitHub is not configured. */
  tickets?: TicketService;
  /** Notified after a person edits the agenda, so the room sees it change. */
  onAgendaChanged?: (meetingId: string, items: AgendaItem[]) => void;
  /** Zoom (direct) and Recall (Meet, Teams). Each part absent means that platform is off. */
  platforms?: PlatformsConfig;
  /**
   * Legacy `#t=` viewer links keep working while true. Defaults to AUTH_ALLOW_LINKS=on;
   * off unless set, now that accounts exist (spec §1 Enforcement, Rollout).
   */
  allowLinks?: boolean;
  /** Shared with the socket gateway so one cache serves both doors; built from authSecret when absent. */
  authenticator?: Authenticator;
  /** Base of invite and set-password links. Defaults to WEB_URL, then PUBLIC_URL, then the Vite dev server. */
  webUrl?: string;
  /** A member was removed from a team: index.ts closes their sockets for it. */
  onMemberRemoved?: (userId: string, orgId: string) => void;
  /** A task changed through the api: index.ts tells the team's open pages. */
  onTaskChanged?: (event: TaskUpdateEvent) => void;
  /** Told after every glossary write, so that team's repair rules and spelling reference reload. */
  onGlossaryChanged?: (orgId: string) => void;
}

export interface PlatformsConfig {
  /** The team a Zoom webhook's meetings belong to: one team per deployment. */
  orgId?: string;
  /** Zoom app's webhook secret token: signs every webhook and answers its validation. */
  zoomWebhookSecret?: string;
  recall?: RecallClient;
  /** Shared secret in Recall's status-webhook URL (?token=). */
  recallWebhookToken?: string;
  /** https://DOMAIN: Recall's bot streams audio to wss://DOMAIN/recall/ws/... */
  publicUrl?: string;
}

/** What the worker needs, beyond a meeting id, to hear a meeting held elsewhere. */
export type PlatformJoin =
  | { source: 'zoom'; zoom: { meetingUuid: string; rtmsStreamId: string; serverUrls: string } }
  | { source: 'recall'; recall: { token: string } };

/** Zoom signs the raw bytes it sent; a re-serialised body would not match. */
type WithRawBody = Request & { rawBody?: Buffer };

/** A webhook older than this is a replay, however well signed. */
const WEBHOOK_MAX_AGE_SECONDS = 300;

export function createServer(deps: ServerDeps = {}): Express {
  const app = express();
  // Caddy (and the docker network) sit in front in production; req.ip must be the
  // browser's address for the login rate limit, not the proxy's.
  app.set('trust proxy', 'loopback, uniquelocal');
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as WithRawBody).rawBody = buf;
      },
    }),
  );

  // The dashboard is served from a different origin than the api — Vercel and Fly in
  // production, two ports in development — so every browser request is cross-origin.
  // Socket.io handles its own, which is why this was invisible until the header
  // started fetching over HTTP. Phase 5 narrows this to the authenticated origin.
  const corsOrigin = deps.corsOrigin ?? process.env.CORS_ORIGIN ?? '*';
  app.use((req, res, next) => {
    res.setHeader('access-control-allow-origin', corsOrigin);
    res.setHeader('vary', 'origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('access-control-allow-headers', 'content-type, authorization');
      res.setHeader('access-control-max-age', '86400');
      res.status(204).end();
      return;
    }
    next();
  });

  // Open: a health probe has no token, and refusing one would make the deployment
  // look dead to its own orchestrator.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'clausetrace-api' });
  });

  // Closing is one path wherever it starts (see pipeline/close.ts).
  const closer: MeetingCloser | null =
    deps.closer ??
    (deps.pool
      ? createMeetingCloser({
          pool: deps.pool,
          recall: deps.platforms?.recall,
          onClosed: (id, channelId, info) => deps.onMeetingClosed?.(id, channelId, info),
        })
      : null);
  const closeAndNotify = (
    _pool: Pool,
    existing: { id: string; channelId: string | null },
    reason: string,
  ): Promise<ClosedMeeting | null> => closer!(existing, reason);

  // Open, like health: Zoom and Recall have no token of ours. Each checks its own
  // signature or secret instead, and is absent when its platform is not configured.
  if (deps.pool) {
    const pool = deps.pool;
    const platforms = deps.platforms ?? {};

    app.post('/integrations/zoom/webhook', (req, res) => {
      const secret = platforms.zoomWebhookSecret;
      if (!secret) {
        res.status(404).json({ error: 'not_found' });
        return;
      }
      const ts = req.header('x-zm-request-timestamp') ?? '';
      const raw = (req as WithRawBody).rawBody ?? Buffer.alloc(0);
      const expected = `v0=${createHmac('sha256', secret).update(`v0:${ts}:${raw.toString('utf8')}`).digest('hex')}`;
      const age = Math.abs(Date.now() / 1000 - Number(ts));
      if (!safeEqual(req.header('x-zm-signature') ?? '', expected) || !(age <= WEBHOOK_MAX_AGE_SECONDS)) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }

      const body = req.body as { event?: string; payload?: Record<string, unknown> };
      const p = body.payload ?? {};
      if (body.event === 'endpoint.url_validation') {
        const plainToken = String(p.plainToken ?? '');
        res.json({ plainToken, encryptedToken: createHmac('sha256', secret).update(plainToken).digest('hex') });
        return;
      }

      void (async () => {
        const uuid = typeof p.meeting_uuid === 'string' ? p.meeting_uuid : '';
        if (body.event === 'meeting.rtms_started' && uuid !== '' && platforms.orgId) {
          // Redelivered, or restarted after an interruption: the same meeting, not a second.
          let id = await findMeetingByExternal(pool, 'zoom', uuid);
          if (id === null) {
            id = await createMeeting(pool, {
              orgId: platforms.orgId,
              title: `Zoom meeting ${String(p.meeting_id ?? '')}`.trim(),
              severity: 'SEV-3',
            });
            await linkPlatform(pool, id, 'zoom', uuid);
          }
          deps.onMeetingOpened?.(id, null, {
            source: 'zoom',
            zoom: { meetingUuid: uuid, rtmsStreamId: String(p.rtms_stream_id), serverUrls: String(p.server_urls) },
          });
        } else if (body.event === 'meeting.rtms_stopped' && uuid !== '') {
          const id = await findMeetingByExternal(pool, 'zoom', uuid);
          const existing = id === null ? null : await getMeeting(pool, id);
          if (existing !== null) await closeAndNotify(pool, existing, 'zoom:rtms_stopped');
        }
        res.json({ ok: true });
      })().catch((err: unknown) => {
        console.error(JSON.stringify({ msg: 'zoom webhook failed', event: body.event }), err);
        res.status(500).json({ error: 'webhook_failed' });
      });
    });

    app.post('/integrations/recall/webhook', (req, res) => {
      const token = platforms.recallWebhookToken;
      if (!token || !safeEqual(String(req.query.token ?? ''), token)) {
        console.warn(JSON.stringify({ msg: 'recall webhook rejected', reason: token ? 'bad token' : 'not configured' }));
        res.status(token ? 401 : 404).json({ error: token ? 'unauthorized' : 'not_found' });
        return;
      }
      const event = recallWebhookEvent(req.body);
      void (async () => {
        // By bot id; else by the meeting id we put in the bot's metadata, for a bot whose
        // id was never linked (the create call failed half-way, say).
        const byBot =
          event.botId === null ? null : await findMeetingByExternal(pool, 'recall', event.botId);
        const id =
          byBot ?? (event.meetingId !== null && UUID.test(event.meetingId) ? event.meetingId : null);
        // Every event is logged, matched or not; the token never is.
        console.log(
          JSON.stringify({
            msg: 'recall webhook',
            event: event.name,
            code: event.code,
            botId: event.botId,
            meetingId: id ?? 'no match',
          }),
        );
        // call_ended, done, fatal: the bot is out of the call, whoever ended it.
        if (event.ends) {
          const existing = id === null ? null : await getMeeting(pool, id);
          if (existing !== null) await closeAndNotify(pool, existing, `recall:${event.code}`);
        }
        res.json({ ok: true });
      })().catch((err: unknown) => {
        console.error(JSON.stringify({ msg: 'recall webhook failed', event: event.name }), err);
        res.status(500).json({ error: 'webhook_failed' });
      });
    });
  }

  const secret = deps.authSecret ?? process.env.AUTH_JWT_SECRET ?? '';
  const authOn = secret !== '';
  const allowLinks = deps.allowLinks ?? process.env.AUTH_ALLOW_LINKS === 'on';
  const authenticator: Authenticator | null = authOn
    ? (deps.authenticator ?? createAuthenticator({ secret, allowLinks, ...(deps.pool ? { pool: deps.pool } : {}) }))
    : null;

  const accountDeps: AccountRouteDeps | null = deps.pool
    ? {
        pool: deps.pool,
        secret,
        authenticator,
        webUrl: deps.webUrl ?? process.env.WEB_URL ?? process.env.PUBLIC_URL ?? 'http://localhost:5173',
        ...(deps.onMemberRemoved ? { onMemberRemoved: deps.onMemberRemoved } : {}),
      }
    : null;
  // Before the token check: signing in is how a person gets a token.
  if (accountDeps !== null) {
    mountPublicAccountRoutes(app, accountDeps);
    mountPublicTeamRoutes(app, accountDeps);
  }

  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    if (authenticator === null) {
      next();
      return;
    }
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    // then(ok, err) rather than .catch: an error thrown by a later handler must not be
    // answered here with a 401 after that handler has already replied.
    authenticator.authenticate(token).then(
      (result) => {
        if (!result.ok) {
          // The reason goes to the log, not the response: telling a caller whether a
          // token expired or was revoked is telling them how close they got.
          console.warn(JSON.stringify({ msg: 'rejected request', reason: result.reason }));
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
        req.principal = result.principal;
        next();
      },
      (err: unknown) => {
        // A failing check (database down) is the service's fault, not a bad token: say so, never log the token.
        console.error(JSON.stringify({ msg: 'authenticator failed', error: err instanceof Error ? err.message : 'unknown' }));
        res.status(503).json({ error: 'auth_unavailable' });
      },
    );
  });

  if (accountDeps !== null) {
    mountAccountRoutes(app, accountDeps);
    mountTeamRoutes(app, accountDeps);
  }

  /**
   * Opening meetings and minting links are the bot's. A person holding a link can do
   * everything in the room except hand out more links, so a leaked one still expires.
   */
  const serviceOnly = (req: Request, res: Response): boolean => {
    const principal = principalOf(req);
    if (principal === null || principal.role === 'service') return true;
    res.status(403).json({ error: 'forbidden' });
    return false;
  };

  /** Null in development, where every org is visible and nothing is scoped. */
  const orgOf = (req: Request): string | null => principalOf(req)?.orgId ?? null;

  /**
   * 404 rather than 403 for another tenant's meeting. A 403 confirms it exists, and
   * a tenant that can tell "not yours" from "not there" can enumerate the other
   * tenant's meeting ids.
   */
  const visible = <T extends { orgId: string }>(req: Request, row: T | null): row is T => {
    const org = orgOf(req);
    return row !== null && (org === null || row.orgId === org);
  };

  // The bot asks for these and posts them; whoever can read the team's channel can
  // open the team's dashboard for thirty days.
  app.post('/api/links', (req, res) => {
    if (!authOn) {
      res.status(501).json({ error: 'auth_not_configured' });
      return;
    }
    if (!allowLinks) {
      res.status(403).json({ error: 'links_disabled' });
      return;
    }
    if (!serviceOnly(req, res)) return;
    const org = orgOf(req);
    if (org === null) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const token = signJwt({ org, sub: 'link', role: 'viewer' }, secret, LINK_TTL_SECONDS);
    res.status(201).json({
      token,
      expiresAt: new Date(Date.now() + LINK_TTL_SECONDS * 1000).toISOString(),
    });
  });

  app.post('/api/search', requireRole('viewer'), (req, res) => {
    if (!deps.search) {
      res.status(501).json({ error: 'retrieval_not_available' });
      return;
    }
    const parsed = SearchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    // The study's search page reads the public corpus. Unscoped, the arms would also
    // reach every team's meetings and decisions.
    void deps
      .search({
        ...parsed.data,
        scope: { orgId: orgOf(req) ?? NIL_UUID, sources: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'] },
      })
      .then((matches) => res.json({ matches }))
      .catch(() => res.status(500).json({ error: 'search_failed' }));
  });

  if (deps.pool) {
    const pool = deps.pool;

    // The front door's list: what this team has met about, newest first.
    app.get('/api/meetings', (req, res) => {
      const orgId = orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
      if (!UUID.test(orgId)) {
        res.status(400).json({ error: 'invalid_org' });
        return;
      }
      void listMeetings(pool, orgId)
        .then((meetings) => res.json(meetings))
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    app.post('/api/meetings', (req, res) => {
      const parsed = CreateMeetingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const { agenda, meetingUrl, documentIds, ...meeting } = parsed.data;
      // A person with a dashboard link may send ClauseTrace into their call. Opening a
      // meeting with no call to join stays the bot's (Discord, replays).
      if (meetingUrl === undefined && !serviceOnly(req, res)) return;
      // Adding the bot to a call is a Member's action (spec role matrix).
      if (meetingUrl !== undefined && !checkRole(req, res, 'member')) return;
      if (meetingUrl !== undefined && platformOfUrl(meetingUrl) === null) {
        res.status(400).json({ error: 'unsupported_meeting_link' });
        return;
      }
      const recall = deps.platforms?.recall;
      const publicUrl = deps.platforms?.publicUrl;
      if (meetingUrl !== undefined && (recall === undefined || publicUrl === undefined)) {
        res.status(501).json({ error: 'recall_not_configured' });
        return;
      }
      // The token wins over the body: the body is attacker-controlled and the token
      // is not.
      const orgId = orgOf(req) ?? parsed.data.orgId;
      void (async () => {
        const wanted = [...new Set(documentIds ?? [])];
        if (wanted.length > 0 && (await documentsInOrg(pool, orgId, wanted)).length !== wanted.length) {
          res.status(400).json({ error: 'unknown_document' });
          return;
        }
        const id = await createMeeting(pool, { ...meeting, orgId });
        // Nothing below may leave a half-built meeting: it is not announced yet, so no worker or
        // bot knows it, and a failure removes it again.
        const attachedIds: string[] = [];
        let refused: 'not_found' | 'too_many' | null = null;
        try {
          // Before the meeting is announced: its first notes update should know the agenda.
          if (agenda !== undefined && agenda.length > 0) {
            await saveAgenda(pool, id, mergeAgenda(agenda, []));
          }
          // Before the meeting is announced: the brief and the join keyterms read them.
          for (const documentId of wanted) {
            const result = await attachDocument(pool, { orgId, meetingId: id, documentId, attachedBy: principalOf(req)?.userId ?? null });
            if (result === 'attached' || result === 'already') attachedIds.push(documentId);
            else {
              refused = result;
              break;
            }
          }
        } catch (err: unknown) {
          await discardMeeting(pool, id, orgId).catch(() => undefined);
          throw err;
        }
        if (refused !== null) {
          await discardMeeting(pool, id, orgId);
          if (refused === 'too_many') res.status(409).json({ error: 'too_many_documents' });
          else res.status(400).json({ error: 'unknown_document' });
          return;
        }
        if (attachedIds.length > 0) deps.onDocumentsAttached?.(id, attachedIds);
        if (meetingUrl === undefined) {
          deps.onMeetingOpened?.(id, parsed.data.channelId ?? null);
          res.status(201).json({ id });
          return;
        }

        // The worker is told to expect the bot before the bot exists, so audio arriving
        // the moment it is admitted has somewhere to go.
        const token = randomBytes(24).toString('hex');
        deps.onMeetingOpened?.(id, null, { source: 'recall', recall: { token } });
        const wsUrl = `${publicUrl!.replace(/^http/, 'ws').replace(/\/$/, '')}/recall/ws/${id}?token=${token}`;
        try {
          const bot = await recall!.createBot({ meetingUrl, botName: 'ClauseTrace', wsUrl, meetingId: id });
          await linkPlatform(pool, id, 'recall', bot.id);
          res.status(201).json({ id });
        } catch (err: unknown) {
          // No bot, no audio: the meeting is closed rather than left open and silent.
          await closeAndNotify(pool, { id, channelId: null }, 'bot_failed');
          res.status(502).json({ error: 'bot_failed', detail: err instanceof Error ? err.message : String(err) });
        }
      })().catch(() => res.status(500).json({ error: 'create_failed' }));
    });

    // What this deployment can do, so the page offers only buttons that work.
    app.get('/api/integrations', (_req, res) => {
      const p = deps.platforms ?? {};
      res.json({
        github: deps.tickets !== undefined,
        zoom: Boolean(p.zoomWebhookSecret && p.orgId),
        meetAndTeams: Boolean(p.recall && p.publicUrl),
      });
    });

    const TicketSchema = z.object({
      text: z.string().trim().min(1).max(500),
      owner: z.string().max(100).nullish(),
      segmentIds: z.array(z.string()).max(50).default([]),
    });

    app.post('/api/meetings/:id/tickets', requireRole('member'), (req, res) => {
      const tickets = deps.tickets;
      if (!tickets) {
        res.status(501).json({ error: 'github_not_configured' });
        return;
      }
      const parsed = TicketSchema.safeParse(req.body);
      const id = req.params.id;
      if (!parsed.success || !UUID.test(id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        res.json(await tickets.file(id, { ...parsed.data, owner: parsed.data.owner ?? null }));
      })().catch((err: unknown) =>
        res.status(502).json({ error: 'ticket_failed', detail: err instanceof Error ? err.message : String(err) }),
      );
    });

    app.post('/api/meetings/:id/tickets/all', requireRole('member'), (req, res) => {
      const tickets = deps.tickets;
      if (!tickets) {
        res.status(501).json({ error: 'github_not_configured' });
        return;
      }
      const id = req.params.id;
      void (async () => {
        if (!UUID.test(id) || !visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const items = (await readNotes(pool, id))?.notes.action_items ?? [];
        // One after another: each search should see the issues the last one created.
        const results = [];
        for (const a of items) {
          results.push({ text: a.text, ...(await tickets.file(id, { text: a.text, owner: a.owner ?? null, segmentIds: a.segmentIds })) });
        }
        res.json({ results });
      })().catch((err: unknown) =>
        res.status(502).json({ error: 'ticket_failed', detail: err instanceof Error ? err.message : String(err) }),
      );
    });

    app.post('/api/brief', requireRole('viewer'), (req, res) => {
      if (!deps.brief) {
        res.status(501).json({ error: 'brief_not_available' });
        return;
      }
      const parsed = BriefRequestSchema.safeParse(req.body);
      const orgId = orgOf(req) ?? parsed.data?.orgId;
      if (!parsed.success || orgId === undefined) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void deps
        .brief({ orgId, topic: parsed.data.topic })
        .then((b) => res.json(b))
        .catch(() => res.status(500).json({ error: 'brief_failed' }));
    });

    app.get('/api/meetings/:id/brief', (req, res) => {
      const id = req.params.id;
      void (async () => {
        if (!UUID.test(id) || !visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const b = await readBrief(pool, id);
        if (b === null) res.status(404).json({ error: 'not_found' });
        else res.json(b);
      })().catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    app.put('/api/meetings/:id/agenda', requireRole('member'), (req, res) => {
      const parsed = AgendaSchema.safeParse(req.body);
      const id = req.params.id;
      if (!parsed.success || !UUID.test(id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const items = mergeAgenda(parsed.data.items, await readAgenda(pool, id));
        await saveAgenda(pool, id, items);
        deps.onAgendaChanged?.(id, items);
        res.json({ items });
      })().catch(() => res.status(500).json({ error: 'agenda_failed' }));
    });

    app.get('/api/meetings/:id', (req, res) => {
      void getMeeting(pool, req.params.id)
        .then((row) =>
          visible(req, row) ? res.json(row) : res.status(404).json({ error: 'not_found' }),
        )
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    // Anyone in the room can correct the classifier; their choice is final (spec §2 D4).
    const SetTypeSchema = z.object({ type: z.enum(PLAYBOOK_IDS) });

    app.patch('/api/meetings/:id/type', requireRole('member'), (req, res) => {
      const parsed = SetTypeSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const id = req.params.id;
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        await setMeetingType(pool, id, parsed.data.type, 'user', null);
        deps.onMeetingTypeChanged?.(id, parsed.data.type);
        res.json({ id, type: parsed.data.type, typeSource: 'user' });
      })().catch(() => res.status(500).json({ error: 'set_type_failed' }));
    });

    // The ingest worker posts the consent notice into the voice channel, so only it
    // knows the message id. Recording it here is what makes consent auditable later.
    app.post('/api/meetings/:id/consent', requireRole('member'), (req, res) => {
      const parsed = ConsentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const id = req.params.id;
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        await setConsentMessageId(pool, id, parsed.data.messageId);
        res.status(204).end();
      })().catch(() => res.status(500).json({ error: 'consent_failed' }));
    });

    // The single most valuable artefact the system produces, which until now the
    // person who produced it could not read.
    const AskSchema = z.object({
      orgId: z.string().uuid(),
      question: z.string().trim().min(1).max(500),
      meetingId: z.string().uuid().optional(),
    });

    app.post('/api/ask', requireRole('viewer'), (req, res) => {
      if (!deps.ask) {
        res.status(501).json({ error: 'ask_not_available' });
        return;
      }
      const parsed = AskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const ask = deps.ask;
      const { question, meetingId } = parsed.data;
      void (async () => {
        const meeting = meetingId ? await getMeeting(pool, meetingId) : null;
        if (meetingId && !visible(req, meeting)) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        // The asking meeting's org, then the token's, then the body's: the body is the
        // one an attacker controls.
        const orgId = meeting?.orgId ?? orgOf(req) ?? parsed.data.orgId;
        res.json(await ask({ orgId, question, ...(meetingId ? { excludeMeetingId: meetingId } : {}) }));
      })().catch(() => res.status(500).json({ error: 'ask_failed' }));
    });

    // What earlier meetings promised and nobody has closed, for the start of the next one.
    app.get('/api/action-items', (req, res) => {
      const orgId = orgOf(req) ?? (typeof req.query.orgId === 'string' ? req.query.orgId : '');
      if (!UUID.test(orgId)) {
        res.status(400).json({ error: 'invalid_org' });
        return;
      }
      void openActionItems(pool, orgId)
        .then((items) => res.json(items))
        .catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    mountDocumentRoutes(app, { pool, ingest: deps.documents, orgOf, requireWrite: requireRole('member') });
    mountMeetingDocumentRoutes(app, {
      pool,
      orgOf,
      requireWrite: requireRole('member'),
      userOf: (req) => principalOf(req)?.userId ?? null,
      ...(deps.onDocumentsAttached ? { onAttached: deps.onDocumentsAttached } : {}),
    });
    mountGlossaryRoutes(app, {
      pool,
      orgOf,
      requireWrite: requireRole('member'),
      ...(deps.onGlossaryChanged ? { onChanged: deps.onGlossaryChanged } : {}),
    });
    mountTaskRoutes(app, { pool, orgOf, ...(deps.onTaskChanged ? { announce: deps.onTaskChanged } : {}) });
    mountGraphRoutes(app, { pool, orgOf });
    mountAnalyticsRoutes(app, { pool, orgOf });

    const ActionStatusSchema = z.object({
      status: z.enum(['open', 'done']),
      meetingId: z.string().uuid().optional(),
    });

    app.patch('/api/action-items/:id', requireRole('member'), (req, res) => {
      const parsed = ActionStatusSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void setActionItemStatus(
        pool,
        req.params.id,
        parsed.data.status,
        parsed.data.meetingId,
        orgOf(req),
      )
        .then((hit) => {
          if (hit === null) {
            res.status(404).json({ error: 'not_found' });
            return;
          }
          deps.onTaskChanged?.({ type: 'task:update', orgId: hit.orgId, meetingId: hit.meetingId, taskIds: [req.params.id], action: 'upsert' });
          res.status(204).end();
        })
        .catch(() => res.status(500).json({ error: 'update_failed' }));
    });

    // What every meeting that is not an incident leaves behind.
    app.get('/api/meetings/:id/summary', (req, res) => {
      if (!UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      const id = req.params.id;
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const summary = await readSummary(pool, id);
        if (summary === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        res.json(summary);
      })().catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    app.get('/api/meetings/:id/postmortem', (req, res) => {
      if (!UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_id' });
        return;
      }
      void (async () => {
        const meeting = await getMeeting(pool, req.params.id);
        if (!visible(req, meeting)) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const doc = await readPostmortem(pool, req.params.id);
        if (doc === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        res.json(doc);
      })().catch(() => res.status(500).json({ error: 'read_failed' }));
    });

    // §7.6. The study's clock lives in the event log rather than in somebody's
    // stopwatch, so every figure in the write-up is derived from the system.
    app.post('/api/study/sessions', requireRole('viewer'), (req, res) => {
      const parsed = StudySessionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void createStudySession(pool, parsed.data)
        .then((id) => res.status(201).json({ id }))
        .catch(() => res.status(500).json({ error: 'session_failed' }));
    });

    app.post('/api/study/sessions/:id/events', requireRole('viewer'), (req, res) => {
      const parsed = StudyEventSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void recordStudyEvent(pool, req.params.id, parsed.data.kind, parsed.data.payload ?? null)
        .then((ok) => (ok ? res.status(204).end() : res.status(404).json({ error: 'not_found' })))
        .catch(() => res.status(500).json({ error: 'event_failed' }));
    });

    app.post('/api/study/sessions/:id/finish', requireRole('viewer'), (req, res) => {
      const parsed = StudyFinishSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      void finishStudySession(pool, req.params.id, {
        confidence: parsed.data.confidence ?? null,
        susScore: parsed.data.susScore ?? null,
      })
        .then((ok) => (ok ? res.status(204).end() : res.status(404).json({ error: 'not_found' })))
        .catch(() => res.status(500).json({ error: 'finish_failed' }));
    });

    app.post('/api/meetings/:id/consume', requireRole('member'), (req, res) => {
      if (!deps.onConsume) {
        res.status(501).json({ error: 'consumer_not_available' });
        return;
      }
      const onConsume = deps.onConsume;
      const id = req.params.id;
      void (async () => {
        if (!UUID.test(id) || !visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        onConsume(id);
        res.status(202).json({ consuming: id });
      })().catch(() => res.status(500).json({ error: 'consume_failed' }));
    });

    app.post('/api/meetings/:id/close', requireRole('member'), (req, res) => {
      const id = req.params.id;
      void (async () => {
        const existing = await getMeeting(pool, id);
        if (!visible(req, existing)) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const closed = await closeAndNotify(pool, existing, 'user');
        if (closed === null) {
          res.status(409).json({ error: 'already_closed' });
          return;
        }
        res.json({ id, state: 'RESOLVED', mttrSeconds: closed.mttrSeconds });
      })().catch(() => res.status(500).json({ error: 'close_failed' }));
    });
  }

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  return app;
}
