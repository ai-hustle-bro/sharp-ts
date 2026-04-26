/**
 * @sharp/episodes — agent harness library.
 *
 * Wraps the Sharp server's episode endpoints behind a small ergonomic
 * surface harnesses can drop into a fan-out/judge/select loop.
 *
 * Usage:
 *   const sharp = new EpisodeApi({ url, token, repo });
 *   const ep = await sharp.openEpisode({ ... });
 *   await ep.appendArtifact('prompt', { role: 'system', content: '...' });
 *   await ep.appendArtifact('intermediate_patch', somePatchBuffer);
 *   await ep.finish({ status: 'completed', promotedCommit: '<hex>' });
 */

export type ArtifactKind =
  | 'prompt'
  | 'context'
  | 'tool_call'
  | 'tool_result'
  | 'intermediate_patch'
  | 'validation'
  | 'judge';

export type EpisodeStatus = 'completed' | 'failed' | 'abandoned';

export type LinkRelation = 'sibling' | 'retry_of' | 'replay_of' | 'superseded_by';

export interface EpisodeApiOptions {
  url: string;
  token: string;
  repo: string;
}

export interface OpenEpisodeOptions {
  parentCommit: string; // hex
  agentIdentity: string;
  modelId: string;
  harnessVersion: string;
  toolVersions?: Record<string, unknown>;
  decodingParams?: Record<string, unknown>;
}

export interface FinishEpisodeOptions {
  status: EpisodeStatus;
  promotedCommit?: string; // hex
}

/** Inline-vs-CAS routing: anything larger than this goes to the CAS. */
const INLINE_LIMIT = 32 * 1024;

export class SharpEpisodeError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'SharpEpisodeError';
  }
}

async function checkResponse(res: Response): Promise<void> {
  if (res.ok) return;
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = res.statusText;
  }
  throw new SharpEpisodeError(res.status, JSON.stringify(body));
}

export class EpisodeApi {
  constructor(private readonly opts: EpisodeApiOptions) {}

  private headers(extra: Record<string, string> = {}): HeadersInit {
    return {
      authorization: `Bearer ${this.opts.token}`,
      ...extra,
    };
  }

  /**
   * Push a payload to the server's CAS (as a blob) and return the hex id.
   * Used by `appendArtifact` for the "too big to inline" path.
   */
  private async putBlob(payload: Uint8Array): Promise<string> {
    const { hashObject, idHex } = await import('@sharp/git-canonical');
    const id = idHex(hashObject('blob', payload, 'sha1'));
    const res = await fetch(
      `${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/objects/${id}?kind=blob&algo=sha1`,
      {
        method: 'PUT',
        headers: this.headers({ 'content-type': 'application/octet-stream' }),
        body: payload as unknown as BodyInit,
      },
    );
    await checkResponse(res);
    return id;
  }

  async openEpisode(opts: OpenEpisodeOptions): Promise<EpisodeHandle> {
    const res = await fetch(
      `${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/episodes`,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          parent_commit: opts.parentCommit,
          agent_identity: opts.agentIdentity,
          model_id: opts.modelId,
          harness_version: opts.harnessVersion,
          tool_versions: opts.toolVersions ?? {},
          decoding_params: opts.decodingParams ?? {},
        }),
      },
    );
    await checkResponse(res);
    const { id } = (await res.json()) as { id: string };
    return new EpisodeHandle(this, id);
  }

  async listEpisodes(
    query: {
      modelId?: string;
      status?: EpisodeStatus | 'started';
      parentCommit?: string;
      promotedCommit?: string;
      limit?: number;
    } = {},
  ): Promise<unknown[]> {
    const u = new URL(`${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/episodes`);
    if (query.modelId) u.searchParams.set('model_id', query.modelId);
    if (query.status) u.searchParams.set('status', query.status);
    if (query.parentCommit) u.searchParams.set('parent_commit', query.parentCommit);
    if (query.promotedCommit) u.searchParams.set('promoted_commit', query.promotedCommit);
    if (query.limit) u.searchParams.set('limit', String(query.limit));
    const res = await fetch(u, { headers: this.headers() });
    await checkResponse(res);
    return ((await res.json()) as { episodes: unknown[] }).episodes;
  }

  // Used by EpisodeHandle.

  async _appendArtifact(
    episodeId: string,
    kind: ArtifactKind,
    payload: unknown | Uint8Array,
  ): Promise<{ seq: number }> {
    let body: { kind: ArtifactKind; content_ref?: string; inline?: unknown };
    if (payload instanceof Uint8Array) {
      const id = await this.putBlob(payload);
      body = { kind, content_ref: id };
    } else {
      const json = JSON.stringify(payload);
      if (json.length >= INLINE_LIMIT) {
        // Auto-route oversized inline payloads through the CAS to keep
        // episode_artifacts rows small.
        const id = await this.putBlob(new Uint8Array(Buffer.from(json, 'utf8')));
        body = { kind, content_ref: id };
      } else {
        body = { kind, inline: payload };
      }
    }
    const res = await fetch(
      `${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/episodes/${episodeId}/artifacts`,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      },
    );
    await checkResponse(res);
    return (await res.json()) as { seq: number };
  }

  async _finish(episodeId: string, opts: FinishEpisodeOptions): Promise<void> {
    const res = await fetch(
      `${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/episodes/${episodeId}/finish`,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          status: opts.status,
          promoted_commit: opts.promotedCommit,
        }),
      },
    );
    await checkResponse(res);
  }

  async _link(from: string, to: string, relation: LinkRelation): Promise<void> {
    const res = await fetch(
      `${this.opts.url}/repos/${encodeURIComponent(this.opts.repo)}/episodes/${from}/links`,
      {
        method: 'POST',
        headers: this.headers({ 'content-type': 'application/json' }),
        body: JSON.stringify({ to_episode: to, relation }),
      },
    );
    await checkResponse(res);
  }
}

export class EpisodeHandle {
  constructor(
    private readonly api: EpisodeApi,
    public readonly id: string,
  ) {}

  appendArtifact(kind: ArtifactKind, payload: unknown | Uint8Array): Promise<{ seq: number }> {
    return this.api._appendArtifact(this.id, kind, payload);
  }

  finish(opts: FinishEpisodeOptions): Promise<void> {
    return this.api._finish(this.id, opts);
  }

  linkSibling(otherId: string): Promise<void> {
    return this.api._link(this.id, otherId, 'sibling');
  }

  markSuperseded(losers: string[]): Promise<void> {
    return Promise.all(losers.map((l) => this.api._link(l, this.id, 'superseded_by'))).then(
      () => undefined,
    );
  }

  linkReplayOf(originalId: string): Promise<void> {
    return this.api._link(this.id, originalId, 'replay_of');
  }
}
