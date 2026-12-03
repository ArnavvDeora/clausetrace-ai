import type { Pool } from 'pg';
import { getMeeting } from '../db/meetings.js';
import type { Principal } from './roles.js';
import type { Authenticator } from './session.js';

export interface SocketAuth {
  /** The handshake: the same check the HTTP middleware runs. */
  authenticate(token: string | null): Promise<Principal | null>;
  /** Per meeting: only the meeting's own team may join its room. */
  authorise(meetingId: string, token: string | null): Promise<boolean>;
}

export function createSocketAuth(pool: Pool, authenticator: Authenticator): SocketAuth {
  const authenticate = async (token: string | null): Promise<Principal | null> => {
    if (token === null) return null;
    const result = await authenticator.authenticate(token);
    return result.ok ? result.principal : null;
  };
  return {
    authenticate,
    async authorise(meetingId, token) {
      const principal = await authenticate(token);
      if (principal === null) return false;
      const meeting = await getMeeting(pool, meetingId);
      return meeting !== null && meeting.orgId === principal.orgId;
    },
  };
}
